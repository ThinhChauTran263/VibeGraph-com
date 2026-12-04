# frozen_string_literal: true

require_relative 'shipping_adapter'

module Showcase
  class OrdersApp
    def initialize(adapter = ExpressShippingAdapter.new)
      @adapter = adapter
    end

    def ship_batch(packages)
      ensure_packages!(packages)
      packages.map { |pkg| @adapter.book_shipment(pkg) }
    end

    def void_shipment(tracking_no)
      @adapter.cancel_label(tracking_no)
    end

    def self.register_routes(dsl, app = OrdersApp.new)
      dsl.post('/api/rb/shipments') { |req| app.ship_batch(req[:packages]) }
      dsl.delete('/api/rb/shipments/:id') { |req| app.void_shipment(req[:id]) }
    end

    private

    def ensure_packages!(packages)
      raise RuntimeError, 'Packages cannot be empty' if packages.nil? || packages.empty?
    end
  end
end
