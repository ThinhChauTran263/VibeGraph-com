# frozen_string_literal: true

module Showcase
  class ShippingAdapter
    def book_shipment(_pkg)
      raise NotImplementedError, 'Subclasses must implement #book_shipment'
    end

    def cancel_label(_tracking_no)
      false
    end
  end

  class ExpressShippingAdapter < ShippingAdapter
    def book_shipment(pkg)
      weight = compute_billable_weight(pkg)
      raise ArgumentError, 'Package weight must be positive' if weight <= 0

      "trk_#{pkg[:order_id]}_#{weight}"
    end

    def cancel_label(tracking_no)
      tracking_no.to_s.start_with?('trk_')
    end

    private

    def compute_billable_weight(pkg)
      (pkg[:grams] || 0).to_i
    end
  end
end
