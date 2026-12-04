export class InventoryStore {
  reserveSku(_line) {
    throw new Error('InventoryStore.reserveSku must be implemented by subclass');
  }

  releaseSku(_reservationId) {
    return false;
  }
}

export class MemoryInventoryStore extends InventoryStore {
  constructor() {
    super();
    this.stock = new Map([['SKU-100', 12], ['SKU-200', 5]]);
  }

  reserveSku(line) {
    const available = this.checkStock(line.sku);
    if (available < line.qty) {
      throw new RangeError(`Insufficient stock for ${line.sku}`);
    }
    this.stock.set(line.sku, available - line.qty);
    return { reservationId: `res_${line.sku}`, reserved: line.qty };
  }

  releaseSku(reservationId) {
    return typeof reservationId === 'string' && reservationId.startsWith('res_');
  }

  checkStock(sku) {
    return this.stock.get(sku) ?? 0;
  }
}
