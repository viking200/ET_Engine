"""Strict, float-free parsers shared by bronze (validation / row_hash) and silver (typing).

One definition of "what a valid raw value is" means a row bronze accepts is always a row silver can type.
Nothing here is card-, merchant- or category-specific.
"""

from __future__ import annotations

import re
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
INT64_MAX = 2**63 - 1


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
    paise = int(rupees) * 100 + int(frac)
    if paise <= 0:
        raise ParseError("BAD_AMOUNT", f"{field} {value!r} must be greater than zero")
    if paise > INT64_MAX:
        raise ParseError("BAD_AMOUNT", f"{field} {value!r} overflows INT64 paise")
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
    """ISO 'YYYY-MM-DD', or day-first 'DD-MM-YYYY' / 'DD/MM/YYYY'. Month-first is never guessed."""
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
        return date(y, mo, d)
    except ValueError as exc:
        raise ParseError("BAD_DATE", f"{field} {value!r} is not a real calendar date") from exc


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
    if not _INT_RE.match(s) or not 0 < int(s) <= INT32_MAX:
        raise ParseError("BAD_EMI", f"{field} {value!r} is not a positive whole number")
    return int(s)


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
