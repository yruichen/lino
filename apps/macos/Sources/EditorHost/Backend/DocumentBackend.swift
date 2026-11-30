import Foundation

struct BackendFailure: LocalizedError, Sendable {
    let code: String
    let message: String
    let retryable: Bool
    var errorDescription: String? { message }
}

// UniFFI owns the ABI and Sendable conformance. Each call uses the shared Rust
// runtime; filesystem work runs off the main thread and never serializes edits
// behind a Swift actor waiting for save I/O.
final class DocumentBackend: Sendable {
    // All fixture windows sharing a backend also share one isolated recovery store.
    let verificationRecoveryDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(
        "lino-recovery-verify-\(UUID().uuidString)", isDirectory: true)
    private let service = DocumentService()
    func perform<T: Sendable>(_ action: @escaping @Sendable (DocumentService) throws -> T) async throws -> T {
        let service = self.service
        do {
            return try await Task.detached(priority: .userInitiated) { try action(service) }.value
        } catch BridgeError.Failed(let message) {
            throw NSError(domain: "Lino", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
        } catch BridgeError.Wire(let code, let message, let retryable) {
            throw BackendFailure(code: code, message: message, retryable: retryable)
        }
    }
}
