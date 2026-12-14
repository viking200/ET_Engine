"""Statement settlement per billing cycle: a deterministic, ordered walk in integer paise.

Per cycle (as of the run's as-of date):
  billed_paise  = non-EMI purchases + fees + posted EMI installments of the cycle
  refunds_paise = refunds posted in the cycle (booked in the refund's own cycle, never retro-fitted)
A cycle whose refunds exceed its charges leaves a *surplus credit* (refunds - billed).

Settlement events are the card's payments and those surplus credits. They are walked strictly in
``(effective_date ASC, event_rank ASC, event_id ASC)`` order, so a backdated entry lands in its exact
chronological position on every rebuild. Each event settles the oldest cycle that still has a positive due
(``max(0, billed - refunds)`` minus what earlier events already applied); a remainder flows on to younger cycles,
including cycles billed after the event (credit rollover). What no cycle can absorb is the card's unapplied credit.

  net_due_paise = billed - refunds - credit_applied - payments_applied     (negative = credit left by the cycle)
  PAID            net_due <= 0
  PARTIALLY_PAID  payments_applied > 0 and net_due > 0
  UNPAID          payments_applied == 0 and net_due > 0   (carried credit may have reduced it; it is not a payment)

Nothing here knows about any card: every amount comes from silver rows.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from typing import Iterable, Literal

PaymentStatus = Literal["UNPAID", "PARTIALLY_PAID", "PAID"]
CycleStatus = Literal["OPEN", "BILLED", "PARTIAL", "CLEARED"]

# Tie-break inside one day: charges, then refund credits, then payments.
EVENT_RANK = {"CHARGE": 0, "REFUND_CREDIT": 1, "PAYMENT": 2}


@dataclass(frozen=True)
class CycleTotals:
    card_id: str
    billing_cycle: str
    billed_paise: int
    refunds_paise: int
    last_refund_date: date | None = None  # effective date of the cycle's surplus credit (if any)


@dataclass(frozen=True)
class PaymentEvent:
    card_id: str
    event_id: str
    effective_date: date
    amount_paise: int


@dataclass(frozen=True)
class _Event:
    effective_date: date
    rank: int
    event_id: str
    card_id: str
    kind: str
    amount: int


@dataclass
class CycleSettlement:
    card_id: str
    billing_cycle: str
    billed_paise: int
    refunds_paise: int
    payments_applied_paise: int = 0
    credit_applied_paise: int = 0

    @property
    def statement_due_paise(self) -> int:
        return max(0, self.billed_paise - self.refunds_paise)

    @property
    def surplus_credit_paise(self) -> int:
        return max(0, self.refunds_paise - self.billed_paise)

    @property
    def applied_paise(self) -> int:
        return self.payments_applied_paise + self.credit_applied_paise

    @property
    def net_due_paise(self) -> int:
        return self.billed_paise - self.refunds_paise - self.credit_applied_paise - self.payments_applied_paise

    @property
    def outstanding_paise(self) -> int:
        return max(0, self.net_due_paise)

    @property
    def payment_status(self) -> PaymentStatus:
        return payment_status(self.net_due_paise, self.payments_applied_paise)


def _check_int(name: str, v: object) -> int:
    if not isinstance(v, int) or isinstance(v, bool) or v < 0:
        raise ValueError(f"{name} must be a non-negative integer number of paise, got {v!r}")
    return v


def settle(cycles: Iterable[CycleTotals], payments: Iterable[PaymentEvent]
           ) -> tuple[dict[tuple[str, str], CycleSettlement], dict[str, int]]:
    """Allocate payments and surplus refund credit to cycles. Returns (settlement per (card, cycle),
    unapplied credit per card)."""
    out: dict[tuple[str, str], CycleSettlement] = {}
    by_card: dict[str, list[CycleSettlement]] = defaultdict(list)
    events: list[_Event] = []
    for c in cycles:
        s = CycleSettlement(c.card_id, c.billing_cycle, _check_int("billed_paise", c.billed_paise),
                            _check_int("refunds_paise", c.refunds_paise))
        key = (c.card_id, c.billing_cycle)
        if key in out:
            raise ValueError(f"duplicate cycle {key}")
        out[key] = s
        by_card[c.card_id].append(s)
        if s.surplus_credit_paise:
            if c.last_refund_date is None:
                raise ValueError(f"cycle {key} has surplus refund credit but no refund date")
            events.append(_Event(c.last_refund_date, EVENT_RANK["REFUND_CREDIT"], f"CREDIT:{c.billing_cycle}",
                                 c.card_id, "CREDIT", s.surplus_credit_paise))
    for p in payments:
        events.append(_Event(p.effective_date, EVENT_RANK["PAYMENT"], p.event_id, p.card_id, "PAYMENT",
                             _check_int("amount_paise", p.amount_paise)))
    for lst in by_card.values():
        lst.sort(key=lambda s: s.billing_cycle)  # ISO YYYY-MM sorts chronologically

    unapplied: dict[str, int] = defaultdict(int)
    for ev in sorted(events, key=lambda e: (e.effective_date, e.rank, e.event_id)):
        left = ev.amount
        for s in by_card.get(ev.card_id, []):
            if not left:
                break
            room = s.statement_due_paise - s.applied_paise
            if room <= 0:
                continue
            take = min(room, left)
            if ev.kind == "PAYMENT":
                s.payments_applied_paise += take
            else:
                s.credit_applied_paise += take
            left -= take
        unapplied[ev.card_id] += left
    return out, dict(unapplied)


def payment_status(net_due_paise: int, payments_applied_paise: int) -> PaymentStatus:
    """PAID when nothing is left to pay (net_due <= 0, incl. a credit); else PARTIALLY_PAID if a payment was applied,
    UNPAID otherwise. Mirrors ``PAYMENT_STATUS_SQL``."""
    if payments_applied_paise < 0:
        raise ValueError(f"payments_applied_paise must be >= 0, got {payments_applied_paise}")
    if net_due_paise <= 0:
        return "PAID"
    return "PARTIALLY_PAID" if payments_applied_paise > 0 else "UNPAID"


# Same rule over columns named net_due / payments_applied.
PAYMENT_STATUS_SQL = ("CASE WHEN net_due <= 0 THEN 'PAID' WHEN payments_applied > 0 THEN 'PARTIALLY_PAID'"
                      " ELSE 'UNPAID' END")


def cycle_status(s: CycleSettlement, as_of: date, cycle_end_date: date) -> CycleStatus:
    """Statement lifecycle: OPEN until the cycle ends, then CLEARED / PARTIAL / BILLED by the payment status."""
    if as_of <= cycle_end_date:
        return "OPEN"
    return {"PAID": "CLEARED", "PARTIALLY_PAID": "PARTIAL", "UNPAID": "BILLED"}[s.payment_status]


def available_credit(credit_limit_paise: int | None, total_outstanding_paise: int) -> int | None:
    """Headroom on the sanctioned limit: min(limit, limit - max(0, outstanding)). A credit balance (negative
    outstanding) never raises it above the limit; it goes negative when the card is over its limit."""
    if credit_limit_paise is None:
        return None
    return min(credit_limit_paise, credit_limit_paise - max(0, total_outstanding_paise))


def amount_due(closing_balance_paise: int, billed_outstanding_paise: int) -> int:
    """Card amount due: a credit balance (negative closing) is reported as is, so it shows how much the next bill is
    lowered; otherwise what generated statements still owe (the open cycle is not due yet). Mirrors gold SQL."""
    if billed_outstanding_paise < 0:
        raise ValueError("billed_outstanding_paise must be >= 0")
    return closing_balance_paise if closing_balance_paise < 0 else billed_outstanding_paise


# SQL mirror over columns credit_limit / total_outstanding.
AVAILABLE_CREDIT_SQL = ("CASE WHEN credit_limit IS NULL THEN NULL"
                        " ELSE LEAST(credit_limit, credit_limit - GREATEST(0, total_outstanding)) END")
