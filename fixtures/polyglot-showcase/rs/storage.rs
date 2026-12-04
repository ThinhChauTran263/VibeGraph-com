#[derive(Debug, Clone)]
pub struct TokenItem {
    pub order_id: String,
    pub amount_cents: u64,
}

#[derive(Debug, Clone)]
pub struct SealedReceipt {
    pub seal_id: String,
    pub checksum: u64,
}

pub trait VaultStore: Send + Sync {
    fn seal_token(&self, item: &TokenItem) -> SealedReceipt;
    fn verify_seal(&self, seal_id: &str) -> bool;
}

pub struct LocalVaultStore {
    pub salt: u64,
}

impl LocalVaultStore {
    pub fn new(salt: u64) -> Self {
        Self { salt }
    }

    fn compute_digest(&self, item: &TokenItem) -> u64 {
        if item.amount_cents == 0 {
            panic!("zero amount token cannot be sealed for {}", item.order_id);
        }
        item.amount_cents.wrapping_mul(31).wrapping_add(self.salt)
    }
}

impl VaultStore for LocalVaultStore {
    fn seal_token(&self, item: &TokenItem) -> SealedReceipt {
        let checksum = self.compute_digest(item);
        SealedReceipt {
            seal_id: format!("seal_{}", item.order_id),
            checksum,
        }
    }

    fn verify_seal(&self, seal_id: &str) -> bool {
        seal_id.starts_with("seal_")
    }
}
