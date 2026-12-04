import Foundation

public protocol VaporRoutesBuilder {
    func post(_ path: String, use handler: @escaping ([ReceiptLine]) throws -> [String])
}

public final class CheckoutReceiptService {
    private let signer: ReceiptSigner

    public init(signer: ReceiptSigner = Ed25519ReceiptSigner()) {
        self.signer = signer
    }

    public func signBatch(_ lines: [ReceiptLine]) throws -> [String] {
        try validateNonEmpty(lines)
        return try lines.map { line in
            try self.signer.signDigest(line)
        }
    }

    private func validateNonEmpty(_ lines: [ReceiptLine]) throws {
        if lines.isEmpty {
            throw ReceiptError.emptyBatch
        }
    }
}

public func registerSwiftCheckoutRoutes(app: VaporRoutesBuilder, service: CheckoutReceiptService) {
    app.post("/api/swift/receipts") { lines in
        try service.signBatch(lines)
    }
}
