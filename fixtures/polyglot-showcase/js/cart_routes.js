import { MemoryInventoryStore } from './inventory.js';

export function createCartHandler(store = new MemoryInventoryStore()) {
  function reserveCartLines(lines) {
    normalizeLines(lines);
    return lines.map((line) => store.reserveSku(line));
  }

  function cancelReservation(reservationId) {
    return store.releaseSku(reservationId);
  }

  return { reserveCartLines, cancelReservation };
}

export function normalizeLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new TypeError('Cart lines must be a non-empty array');
  }
}

export function mountCartRoutes(router, store) {
  const handler = createCartHandler(store);
  router.post('/api/js/cart/reserve', (req, res) => {
    const result = handler.reserveCartLines(req.body.lines);
    res.json({ reservations: result });
  });
  router.post('/api/js/cart/release', (req, res) => {
    res.json({ ok: handler.cancelReservation(req.body.reservationId) });
  });
}
