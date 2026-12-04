package showcase.kt

data class PaymentCandidate(val orderId: String, val amountCents: Long, val country: String)

interface RiskEvaluator {
    fun scoreTransaction(candidate: PaymentCandidate): Double
    fun isBlockedCountry(country: String): Boolean
}

class DefaultRiskEvaluator : RiskEvaluator {
    override fun scoreTransaction(candidate: PaymentCandidate): Double {
        require(candidate.amountCents > 0) { "Amount must be positive for ${candidate.orderId}" }
        val base = computeAmountBand(candidate.amountCents)
        return if (isBlockedCountry(candidate.country)) 1.0 else base
    }

    override fun isBlockedCountry(country: String): Boolean = country == "XX"

    private fun computeAmountBand(amountCents: Long): Double =
        if (amountCents >= 500_000L) 0.65 else 0.10
}
