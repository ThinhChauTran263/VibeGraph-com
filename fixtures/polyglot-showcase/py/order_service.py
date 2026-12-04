from typing import Iterable
from .ledger import LedgerEntry, LedgerPort, SqliteLedger


class APIRouterStub:
    def post(self, _path: str):
        def decorator(fn):
            return fn
        return decorator

    def get(self, _path: str):
        def decorator(fn):
            return fn
        return decorator


router = APIRouterStub()


class OrderSettlementService:
    def __init__(self, ledger: LedgerPort | None = None) -> None:
        self.ledger: LedgerPort = ledger or SqliteLedger()

    def settle_entries(self, entries: Iterable[LedgerEntry]) -> list[str]:
        batch = list(entries)
        self._verify_batch(batch)
        return list(map(lambda entry: self.ledger.record_entry(entry), batch))

    def query_account_balance(self, account_id: str) -> int:
        return self.ledger.balance_for(account_id)

    def _verify_batch(self, batch: list[LedgerEntry]) -> None:
        if not batch:
            raise RuntimeError("Empty settlement batch")


_default_service = OrderSettlementService()


@router.post("/api/py/orders/settle")
def post_settlement(entries: list[LedgerEntry]) -> list[str]:
    return _default_service.settle_entries(entries)


@router.get("/api/py/orders/balance")
def get_account_balance(account_id: str) -> int:
    return _default_service.query_account_balance(account_id)
