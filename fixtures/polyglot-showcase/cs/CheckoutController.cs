using System;
using System.Collections.Generic;
using System.Linq;

namespace Showcase.CSharp
{
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class ApiControllerAttribute : Attribute {}

    [AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
    public sealed class RouteAttribute : Attribute
    {
        public RouteAttribute(string template) => Template = template;
        public string Template { get; }
    }

    [AttributeUsage(AttributeTargets.Method)]
    public sealed class HttpPostAttribute : Attribute
    {
        public HttpPostAttribute(string template) => Template = template;
        public string Template { get; }
    }

    [ApiController]
    [Route("api/cs/tax")]
    public sealed class TaxCheckoutController
    {
        private readonly ITaxCalculator _calculator;

        public TaxCheckoutController(ITaxCalculator calculator)
        {
            _calculator = calculator;
        }

        [HttpPost("calculate")]
        public IReadOnlyList<decimal> CalculateBatch(IReadOnlyList<TaxableLine> lines)
        {
            EnsureLinesPresent(lines);
            return lines
                .Where(line => _calculator.SupportsRegion(line.RegionCode))
                .Select(line => _calculator.ComputeTax(line))
                .ToList();
        }

        private static void EnsureLinesPresent(IReadOnlyList<TaxableLine> lines)
        {
            if (lines == null || lines.Count == 0)
            {
                throw new InvalidOperationException("Taxable lines cannot be empty");
            }
        }
    }
}
