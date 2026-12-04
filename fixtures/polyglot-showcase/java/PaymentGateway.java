package showcase.java;

import java.math.BigDecimal;

/**
 * Polymorphic payment port used to verify interface dispatch (RESOLVES_TO / Implements)
 * and cross-file call resolution in vg-lang and vg-graph.
 */
public interface PaymentGateway {
    Receipt charge(LineItem item);
    boolean refund(String transactionId);

    record LineItem(String sku, int quantity, BigDecimal unitPrice) {}
    record Receipt(String transactionId, BigDecimal settledAmount, boolean approved) {}
}
