<?php
declare(strict_types=1);

namespace Showcase\Php;

use RuntimeException;

require_once __DIR__ . '/FraudScanner.php';

#[Attribute]
final class Route
{
    public function __construct(
        public readonly string $path,
        public readonly array $methods = ['GET']
    ) {}
}

final class FraudCheckoutController
{
    public function __construct(
        private readonly FraudScannerInterface $scanner = new RuleFraudScanner()
    ) {}

    #[Route('/api/php/fraud/verify', methods: ['POST'])]
    public function verifyBatch(array $batch): array
    {
        $this->assertBatchPresent($batch);
        return array_map(
            fn(array $tx): float => $this->scanner->inspectPayload($tx),
            $batch
        );
    }

    private function assertBatchPresent(array $batch): void
    {
        if (count($batch) === 0) {
            throw new RuntimeException('Fraud batch cannot be empty');
        }
    }
}
