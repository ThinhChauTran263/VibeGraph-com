#include "pricing_engine.hpp"
#include <algorithm>
#include <stdexcept>

namespace showcase::cpp {

class QuoteController {
public:
    explicit QuoteController(const PricingStrategy& strategy) : strategy_(strategy) {}

    std::vector<double> evaluateQuotes(const std::vector<QuoteRequest>& items) const {
        ensureValidBatch(items);
        std::vector<double> totals;
        totals.reserve(items.size());
        std::transform(items.begin(), items.end(), std::back_inserter(totals),
            [this](const QuoteRequest& req) {
                return strategy_.computeQuote(req);
            });
        return totals;
    }

private:
    void ensureValidBatch(const std::vector<QuoteRequest>& items) const {
        if (items.empty()) {
            throw std::invalid_argument("QuoteRequest vector must not be empty");
        }
    }

    const PricingStrategy& strategy_;
};

template <typename HttpServer>
void registerQuoteRoutes(HttpServer& server, const QuoteController& controller) {
    server.Post("/api/cpp/quotes", [&controller](const std::vector<QuoteRequest>& body) {
        return controller.evaluateQuotes(body);
    });
}

} // namespace showcase::cpp
