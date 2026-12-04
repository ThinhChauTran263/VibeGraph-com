package showcase.java;

import java.math.BigDecimal;
import java.util.UUID;

/**
 * Concrete implementation of PaymentGateway.
 * Legacy VibeGraph FlowAnalyzer stopped at PaymentGateway.charge and failed to traverse
 * into StripeGateway.charge + computeFee during STEP_IN_FLOW tracing.
 */
public class StripeGateway implements PaymentGateway {

    @Override
    public Receipt charge(LineItem item) {
        if (item == null || item.quantity() <= 0) {
            throw new IllegalArgumentException("LineItem quantity must be positive");
        }
        BigDecimal gross = item.unitPrice().multiply(BigDecimal.valueOf(item.quantity()));
        BigDecimal settled = gross.add(computeFee(gross));
        return new Receipt("tx_" + UUID.randomUUID(), settled, true);
    }

    @Override
    public boolean refund(String transactionId) {
        return transactionId != null && transactionId.startsWith("tx_");
    }

    private BigDecimal computeFee(BigDecimal amount) {
        return amount.multiply(new BigDecimal("0.029"));
    }
}
