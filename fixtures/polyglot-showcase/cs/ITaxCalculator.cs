using System;

namespace Showcase.CSharp
{
    public record TaxableLine(string Sku, decimal NetAmount, string RegionCode);

    public interface ITaxCalculator
    {
        decimal ComputeTax(TaxableLine line);
        bool SupportsRegion(string regionCode);
    }

    public sealed class VatTaxCalculator : ITaxCalculator
    {
        public decimal ComputeTax(TaxableLine line)
        {
            if (line.NetAmount < 0m)
            {
                throw new ArgumentOutOfRangeException(nameof(line), "NetAmount cannot be negative");
            }
            var rate = ResolveVatRate(line.RegionCode);
            return Math.Round(line.NetAmount * rate, 2);
        }

        public bool SupportsRegion(string regionCode) => !string.IsNullOrWhiteSpace(regionCode);

        private decimal ResolveVatRate(string regionCode) =>
            regionCode == "EU" ? 0.20m : 0.10m;
    }
}
