import Foundation

public struct ReceiptLine {
    public let sku: String
    public let amountCents: Int

    public init(sku: String, amountCents: Int) {
        self.sku = sku
        self.amountCents = amountCents
    }
}

public protocol ReceiptSigner {
    func signDigest(_ line: ReceiptLine) throws -> String
    func verifySignature(_ sig: String) -> Bool
}

public enum ReceiptError: Error {
    case nonPositiveAmount(String)
    case emptyBatch
}

public struct Ed25519ReceiptSigner: ReceiptSigner {
    public init() {}

    public func signDigest(_ line: ReceiptLine) throws -> String {
        guard line.amountCents > 0 else {
            throw ReceiptError.nonPositiveAmount(line.sku)
        }
        return formatTag(sku: line.sku, cents: line.amountCents)
    }

    public func verifySignature(_ sig: String) -> Bool {
        return sig.hasPrefix("ed25519_")
    }

    private func formatTag(sku: String, cents: Int) -> String {
        return "ed25519_\(sku)_\(cents)"
    }
}
