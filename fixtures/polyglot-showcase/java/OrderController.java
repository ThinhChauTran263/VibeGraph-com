package showcase.java;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import showcase.java.PaymentGateway.LineItem;
import showcase.java.PaymentGateway.Receipt;

/**
 * HTTP entrypoint exercising:
 * 1. @RestController + @RequestMapping + @PostMapping/@GetMapping route extraction
 * 2. Constructor-injected interface dispatch (PaymentGateway -> StripeGateway)
 * 3. Calls inside Java lambda (.stream().map(item -> gateway.charge(item))) which
 *    legacy MethodVisitor.isNestedExecutableBody silently dropped!
 */
@RestController
@RequestMapping("/api/java/orders")
public class OrderController {

    private final PaymentGateway gateway;

    public OrderController(PaymentGateway gateway) {
        this.gateway = gateway;
    }

    @PostMapping("/checkout")
    public List<Receipt> processCheckout(@RequestBody List<LineItem> items) {
        validateBatch(items);
        return items.stream()
                .map(item -> gateway.charge(item))
                .toList();
    }

    @GetMapping("/refund/{txId}")
    public boolean cancelOrder(@PathVariable String txId) {
        return gateway.refund(txId);
    }

    private void validateBatch(List<LineItem> items) {
        if (items == null || items.isEmpty()) {
            throw new IllegalStateException("Order batch cannot be empty");
        }
    }
}
