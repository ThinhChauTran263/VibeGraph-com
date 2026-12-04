# Polyglot Showcase — 13-Language CPG & Stacktrace Benchmark Corpus

Deterministic integration test & accuracy/memory benchmark suite for `VibeGraph` (`vg-lang`, `vg-graph`, `vg-mcp`, `vg-server`).

## Coverage Matrix (All 13 `vg_core::LanguageId` Variants)

| `LanguageId` | Directory | Files | Interface / Trait / Vtable | Cross-File Import | HTTP Route Handler | Closure / Lambda Call (Legacy Blind Spot) |
|---|---|---|---|---|---|---|
| `java` | `java/` | `PaymentGateway.java`, `StripeGateway.java`, `OrderController.java` | `PaymentGateway` ← `StripeGateway` | `import showcase.java.PaymentGateway.*` | `@PostMapping("/api/java/orders/checkout")` | `.stream().map(item -> gateway.charge(item))` |
| `typescript` | `ts/` | `gateway.ts`, `order_controller.ts` | `BillingClient` ← `StripeBillingClient` | `import { ... } from './gateway'` | `app.post('/api/ts/checkout', ...)` | `items.map((item) => this.client.authorize(item))` |
| `javascript` | `js/` | `inventory.js`, `cart_routes.js` | `InventoryStore` ← `MemoryInventoryStore` | `import { ... } from './inventory.js'` | `router.post('/api/js/cart/reserve', ...)` | `lines.map((line) => store.reserveSku(line))` |
| `python` | `py/` | `ledger.py`, `order_service.py` | `LedgerPort(ABC)` ← `SqliteLedger` | `from .ledger import ...` | `@router.post("/api/py/orders/settle")` | `map(lambda entry: self.ledger.record_entry(entry), batch)` |
| `rust` | `rs/` | `storage.rs`, `checkout.rs` | `trait VaultStore` ← `LocalVaultStore` | `use crate::storage::{...}` | `router.route("/api/rs/checkout", ...)` | `items.iter().map(\|item\| self.store.seal_token(item))` |
| `go` | `go/` | `notifier.go`, `checkout_handler.go` | `EventSink` ← `WebhookSink` | Same-package multi-file (`package checkout`) | `mux.HandleFunc("/api/go/dispatch", ...)` | `deliver := func(ev OrderEvent) { return d.sink.Publish(ev) }` |
| `c` | `c/` | `codec.h`, `codec.c`, `http_endpoint.c` | `CodecOps` function-pointer struct | `#include "codec.h"` | `mount("POST", "/api/c/frames/encode", ...)` | Function-pointer callback `apply_batch(..., encode_tlv_frame)` |
| `cpp` | `cpp/` | `pricing_engine.hpp`, `pricing_handler.cpp` | `PricingStrategy` ← `TieredPricing` | `#include "pricing_engine.hpp"` | `server.Post("/api/cpp/quotes", ...)` | `std::transform(..., [this](const QuoteRequest& req) { return strategy_.computeQuote(req); })` |
| `csharp` | `cs/` | `ITaxCalculator.cs`, `CheckoutController.cs` | `ITaxCalculator` ← `VatTaxCalculator` | Shared namespace `Showcase.CSharp` | `[Route("api/cs/tax")] [HttpPost("calculate")]` | `lines.Select(line => _calculator.ComputeTax(line))` |
| `php` | `php/` | `FraudScanner.php`, `CheckoutController.php` | `FraudScannerInterface` ← `RuleFraudScanner` | `require_once __DIR__ . '/FraudScanner.php'` | `#[Route('/api/php/fraud/verify', methods: ['POST'])]` | `array_map(fn(array $tx): float => $this->scanner->inspectPayload($tx), $batch)` |
| `ruby` | `rb/` | `shipping_adapter.rb`, `orders_app.rb` | `ShippingAdapter` ← `ExpressShippingAdapter` | `require_relative 'shipping_adapter'` | `dsl.post('/api/rb/shipments')` | `packages.map { \|pkg\| @adapter.book_shipment(pkg) }` |
| `kotlin` | `kt/` | `RiskEvaluator.kt`, `PaymentRoutes.kt` | `RiskEvaluator` ← `DefaultRiskEvaluator` | Shared package `showcase.kt` | `@RequestMapping("/api/kt/risk") @PostMapping("/assess")` | `requests.map { req -> evaluator.scoreTransaction(req) }` |
| `swift` | `swift/` | `ReceiptSigner.swift`, `CheckoutRoutes.swift` | `protocol ReceiptSigner` ← `Ed25519ReceiptSigner` | Module-wide type visibility | `app.post("/api/swift/receipts")` | `lines.map { line in try self.signer.signDigest(line) }` |

## Automated Verification Usage (`vg-lang` / `vg-graph` / `vg-mcp`)

1. **Index & Language Breakdown**: Run `WorkspaceIndexer::index_directory("polyglot-showcase", Path::new("fixtures/polyglot-showcase"), &HashMap::new())` and assert `CodeGraph::language_breakdown()` matches `expected_manifest.json -> language_breakdown_expected` (`28` source files across all `13` languages; `stacktraces/*.txt` and `expected_manifest.json` ignored as non-code).
2. **Lambda / Closure Regression Gate**: Verify every edge in `expected_manifest.json -> languages[*].expected_edges` with `"inside_closure": true` resolves as a `RelationKind::Calls` edge in `CodeGraph` (fixing legacy `MethodVisitor.isNestedExecutableBody`).
3. **Polymorphic Flow Continuity**: Verify `CodeGraph::processes()` traces from route entrypoints (`processCheckout`, `checkoutBatch`, `post_settlement`, `handle_checkout`, etc.) across interface/trait implementations (`StripeGateway.charge` -> `computeFee`, `LocalVaultStore::seal_token` -> `compute_digest`).
4. **Multi-Language Stacktrace Triage**: Feed each `stacktraces/*.txt` from `stacktrace_cases` into `CodeGraph::explain_failure_path` / `POST /api/v1/explain-failure` and assert `root_cause_candidates[0]` matches `expected_root_cause_symbol`.
