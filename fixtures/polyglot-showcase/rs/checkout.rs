use crate::storage::{LocalVaultStore, SealedReceipt, TokenItem, VaultStore};

pub struct CheckoutEngine<S: VaultStore> {
    store: S,
}

impl<S: VaultStore> CheckoutEngine<S> {
    pub fn new(store: S) -> Self {
        Self { store }
    }

    pub fn execute_batch(&self, items: &[TokenItem]) -> Vec<SealedReceipt> {
        self.assert_batch_non_empty(items);
        items
            .iter()
            .map(|item| self.store.seal_token(item))
            .collect()
    }

    pub fn check_receipt(&self, seal_id: &str) -> bool {
        self.store.verify_seal(seal_id)
    }

    fn assert_batch_non_empty(&self, items: &[TokenItem]) {
        assert!(!items.is_empty(), "checkout batch must not be empty");
    }
}

pub fn handle_checkout(items: Vec<TokenItem>) -> Vec<SealedReceipt> {
    let engine = CheckoutEngine::new(LocalVaultStore::new(42));
    engine.execute_batch(&items)
}

pub fn register_axum_routes<R>(router: R) -> R
where
    R: RouteRegistrar,
{
    router
        .route("/api/rs/checkout", "POST", "handle_checkout")
        .route("/api/rs/verify", "GET", "check_receipt")
}

pub trait RouteRegistrar {
    fn route(self, path: &str, method: &str, handler_name: &str) -> Self;
}
