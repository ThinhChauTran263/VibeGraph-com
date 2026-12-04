from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class LedgerEntry:
    account_id: str
    amount_cents: int
    currency: str = "USD"


class LedgerPort(ABC):
    @abstractmethod
    def record_entry(self, entry: LedgerEntry) -> str:
        raise NotImplementedError

    @abstractmethod
    def balance_for(self, account_id: str) -> int:
        raise NotImplementedError


class SqliteLedger(LedgerPort):
    def __init__(self) -> None:
        self._balances: dict[str, int] = {}

    def record_entry(self, entry: LedgerEntry) -> str:
        self._validate_currency(entry.currency)
        if entry.amount_cents == 0:
            raise ValueError("Zero-amount ledger entry is prohibited")
        self._balances[entry.account_id] = self._balances.get(entry.account_id, 0) + entry.amount_cents
        return f"ldg_{entry.account_id}_{abs(entry.amount_cents)}"

    def balance_for(self, account_id: str) -> int:
        return self._balances.get(account_id, 0)

    def _validate_currency(self, currency: str) -> None:
        if len(currency) != 3:
            raise ValueError(f"Invalid ISO currency: {currency}")
