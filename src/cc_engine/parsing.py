"""Strict, float-free parsers shared by bronze (validation / row_hash) and silver (typing).

One definition of "what a valid raw value is" means a row bronze accepts is always a row silver can type.
Nothing here is card-, merchant- or category-specific.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date

TXN_TYPES = ("PURCHASE", "REFUND", "PAYMENT", "FEE")

_AMOUNT_RE = re.compile(r"^(\d+)(?:\.(\d{1,2}))?$")
# Thousands separators: western 1,234,567.00 or Indian 12,34,567.00. Anything else (e.g. '12,34') is rejected.
_GROUPED_RE = re.compile(r"^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$")
_ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")
_DMY_DATE_RE = re.compile(r"^(\d{2})[-/](\d{2})[-/](\d{4})$")
_INT_RE = re.compile(r"^\d+$")
_MCC_RE = re.compile(r"[0-9]{4}")
_WS_RE = re.compile(r"\s+")
_TRUE = {"TRUE", "T", "Y", "YES", "1"}
_FALSE = {"FALSE", "F", "N", "NO", "0", ""}
INT32_MAX = 2**31 - 1
MAX_AMOUNT_PAISE = 10**12  # 1,000 crore rupees per row: far above any real one, and sums stay well inside INT64
MIN_DATE, MAX_DATE = date(1970, 1, 1), date(2099, 12, 31)  # cycle arithmetic on accepted dates cannot overflow


class ParseError(ValueError):
    """A raw value that cannot be typed. ``code`` is a stable machine-readable reason."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def clean(value: str | None) -> str:
    """Trim; ``None`` becomes ''."""
    return "" if value is None else value.strip()


def normalize_text(value: str | None) -> str:
    """Trim, collapse internal whitespace, upper-case. Used for merchant matching and hashing."""
    return _WS_RE.sub(" ", clean(value)).upper()


def match_key(value: str | None) -> str:
    """What two names are compared by when a mapping or a reward rule is matched: ``normalize_text``, with an accent typed
    after its letter taken for the same accent typed with it (Unicode NFC).

    Only ever compared. A name is stored, shown and hashed as ``normalize_text`` has it: with this in ``row_hash``, rows
    imported before would come in a second time."""
    return unicodedata.normalize("NFC", normalize_text(value))


def check_text(value: str | None, field: str = "text") -> None:
    """Refuse a NUL byte (never part of a real value; it truncates or breaks text in other tools)."""
    if value is not None and "\x00" in value:
        raise ParseError("BAD_TEXT", f"{field} contains a NUL byte")


def _bounded_int(digits: str, limit: int) -> int | None:
    """int(digits), or None when it is above ``limit``. The length is checked first: int() is slow on very long
    digit strings and refuses the longest with a plain ValueError. Leading zeros do not count."""
    digits = digits.lstrip("0") or "0"
    if len(digits) > len(str(limit)):
        return None
    n = int(digits)
    return n if n <= limit else None


def parse_amount_paise(value: str | None, field: str = "amount") -> int:
    """'1,299.50' -> 129950. Positive magnitude only, at most 2 decimals, never via float."""
    s = clean(value)
    for prefix in ("₹", "INR", "RS.", "RS"):
        if s.upper().startswith(prefix):
            s = s[len(prefix):].strip()
            break
    if "," in s:
        if not _GROUPED_RE.match(s):
            raise ParseError("BAD_AMOUNT", f"{field} {value!r} has misplaced thousands separators")
        s = s.replace(",", "")
    m = _AMOUNT_RE.match(s)
    if not m:
        raise ParseError("BAD_AMOUNT", f"{field} {value!r} is not a positive amount with at most 2 decimals")
    rupees, frac = m.group(1), (m.group(2) or "").ljust(2, "0")
    whole = _bounded_int(rupees, MAX_AMOUNT_PAISE // 100)
    paise = None if whole is None else whole * 100 + int(frac)
    if paise is None or paise > MAX_AMOUNT_PAISE:
        raise ParseError("BAD_AMOUNT", f"{field} is above the limit of {MAX_AMOUNT_PAISE} paise per transaction")
    if paise <= 0:
        raise ParseError("BAD_AMOUNT", f"{field} {value!r} must be greater than zero")
    return paise


def parse_signed_amount_paise(value: str | None, field: str = "amount") -> int:
    """Like ``parse_amount_paise`` but a single leading '-' yields a negative result ('-1,299.00' -> -129900).

    Bank exports often show refunds/reversals as negative amounts; bronze decides what a sign means.
    """
    s = clean(value)
    if s.startswith("-"):
        return -parse_amount_paise(s[1:], field)
    return parse_amount_paise(s, field)


def parse_date(value: str | None, field: str = "date") -> date:
    """ISO 'YYYY-MM-DD', or day-first 'DD-MM-YYYY' / 'DD/MM/YYYY'. Month-first is never guessed.
    Only MIN_DATE..MAX_DATE is accepted."""
    s = clean(value)
    m = _ISO_DATE_RE.match(s)
    if m:
        y, mo, d = (int(g) for g in m.groups())
    else:
        m = _DMY_DATE_RE.match(s)
        if not m:
            raise ParseError("BAD_DATE", f"{field} {value!r} is not YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY")
        d, mo, y = (int(g) for g in m.groups())
    try:
        parsed = date(y, mo, d)
    except ValueError as exc:
        raise ParseError("BAD_DATE", f"{field} {value!r} is not a real calendar date") from exc
    if not MIN_DATE <= parsed <= MAX_DATE:
        raise ParseError("BAD_DATE", f"{field} {value!r} is outside {MIN_DATE}..{MAX_DATE}")
    return parsed


def parse_optional_date(value: str | None, field: str = "date") -> date | None:
    return None if clean(value) == "" else parse_date(value, field)


def parse_bool(value: str | None, field: str = "flag", code: str = "BAD_EMI") -> bool:
    """Blank -> False. Accepts TRUE/FALSE, Y/N, YES/NO, 1/0 (case-insensitive). ``code`` = quarantine reason."""
    s = clean(value).upper()
    if s in _TRUE:
        return True
    if s in _FALSE:
        return False
    raise ParseError(code, f"{field} {value!r} is not a boolean (TRUE/FALSE, Y/N, 1/0)")


def parse_optional_positive_int(value: str | None, field: str = "value") -> int | None:
    s = clean(value)
    if s == "":
        return None
    n = _bounded_int(s, INT32_MAX) if _INT_RE.match(s) else 0
    if n is None:
        raise ParseError("BAD_EMI", f"{field} is above {INT32_MAX}")
    if n <= 0:
        raise ParseError("BAD_EMI", f"{field} {value!r} is not a positive whole number")
    return n


def parse_optional_mcc(value: str | None) -> str | None:
    """Merchant category code: blank -> None, else exactly 4 digits."""
    s = clean(value)
    if s == "":
        return None
    if not _MCC_RE.fullmatch(s):
        raise ParseError("BAD_MCC", f"mcc_code {value!r} is not a 4-digit code")
    return s


def parse_txn_type(value: str | None) -> str:
    s = clean(value).upper()
    if s not in TXN_TYPES:
        raise ParseError("BAD_TXN_TYPE", f"txn_type {value!r} is not one of {', '.join(TXN_TYPES)}")
    return s
