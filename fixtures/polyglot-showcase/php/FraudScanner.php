<?php
declare(strict_types=1);

namespace Showcase\Php;

use InvalidArgumentException;

interface FraudScannerInterface
{
    public function inspectPayload(array $tx): float;
    public function isAllowlisted(string $merchantId): bool;
}

final class RuleFraudScanner implements FraudScannerInterface
{
    public function inspectPayload(array $tx): float
    {
        if (!isset($tx['amount']) || $tx['amount'] <= 0) {
            throw new InvalidArgumentException('Transaction amount must be positive');
        }
        return $this->baseRiskScore((float) $tx['amount']);
    }

    public function isAllowlisted(string $merchantId): bool
    {
        return str_starts_with($merchantId, 'merch_trusted_');
    }

    private function baseRiskScore(float $amount): float
    {
        return $amount > 10000.0 ? 0.85 : 0.12;
    }
}
