package showcase.kt

annotation class RestController
annotation class RequestMapping(val value: String)
annotation class PostMapping(val value: String)

@RestController
@RequestMapping("/api/kt/risk")
class PaymentRiskController(
    private val evaluator: RiskEvaluator = DefaultRiskEvaluator()
) {
    @PostMapping("/assess")
    fun assessBatch(requests: List<PaymentCandidate>): List<Double> {
        ensureNonEmpty(requests)
        return requests.map { req -> evaluator.scoreTransaction(req) }
    }

    private fun ensureNonEmpty(requests: List<PaymentCandidate>) {
        check(requests.isNotEmpty()) { "PaymentCandidate batch must not be empty" }
    }
}
