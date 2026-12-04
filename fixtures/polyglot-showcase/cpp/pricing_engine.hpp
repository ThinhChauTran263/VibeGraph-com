#pragma once
#include <string>
#include <vector>

namespace showcase::cpp {

struct QuoteRequest {
    std::string sku;
    int units;
    double base_price;
};

class PricingStrategy {
public:
    virtual ~PricingStrategy() = default;
    virtual double computeQuote(const QuoteRequest& req) const = 0;
};

class TieredPricing final : public PricingStrategy {
public:
    double computeQuote(const QuoteRequest& req) const override {
        double discount = resolveDiscountRate(req.units);
        return req.units * req.base_price * (1.0 - discount);
    }

private:
    double resolveDiscountRate(int units) const {
        return units >= 10 ? 0.15 : 0.0;
    }
};

} // namespace showcase::cpp
