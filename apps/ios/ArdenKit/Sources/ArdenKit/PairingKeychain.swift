import Foundation
import Security

/// The paired Mac and this phone's keys, in a keychain group the app and the
/// notification extension share, readable after first unlock so a push can
/// be decrypted on a locked phone.
public enum PairingKeychain {
    private static let service = "com.arden.ios.pairing"
    private static let account = "paired-mac"

    /// `ArdenKeychainGroup` in Info.plist: `$(AppIdentifierPrefix)com.arden.ios.shared`.
    /// Unsigned simulator builds have no group; the item then lives in the
    /// app's own keychain.
    private static var group: String? {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "ArdenKeychainGroup") as? String,
              !value.hasPrefix("$(") else { return nil }
        return value
    }

    public static func load() -> PairedMac? {
        for group in [group, nil] {
            var query = base(group)
            query[kSecReturnData as String] = true
            var result: CFTypeRef?
            if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data {
                return try? JSONDecoder().decode(PairedMac.self, from: data)
            }
        }
        return nil
    }

    public static func save(_ paired: PairedMac) throws {
        let data = try JSONEncoder().encode(paired)
        clear()
        var status = add(data, group: group)
        if status == errSecMissingEntitlement { status = add(data, group: nil) }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    public static func clear() {
        SecItemDelete(base(group) as CFDictionary)
        SecItemDelete(base(nil) as CFDictionary)
    }

    private static func add(_ data: Data, group: String?) -> OSStatus {
        var item = base(group)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = data
        return SecItemAdd(item as CFDictionary, nil)
    }

    private static func base(_ group: String?) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }
}

public struct PushContent: Codable, Equatable, Sendable {
    public let kind: String
    public let title: String
    public let body: String
    public let session_id: String
    public let ask_id: String?
    public let run_id: String?
    public let asked_at: String?

    public var category: String {
        switch kind {
        case "approval" where PushedAsking(toolId: ask_id, runId: run_id, askedAt: asked_at) != nil: PushCategory.approval
        case "question": PushCategory.question
        default: ""
        }
    }

    public static func open(_ sealed: String, paired: PairedMac) throws -> PushContent {
        guard let body = Base64URL.decode(sealed) else { throw E2E.Failure.badEnvelope }
        let plaintext = try E2E.openSealed(
            body,
            aad: E2E.aad(from: paired.macId, to: paired.device.deviceId),
            macStatic: paired.device.agreement,
            phoneStatic: .init(rawRepresentation: paired.macAgreementKey)
        )
        return try JSONDecoder().decode(PushContent.self, from: plaintext)
    }
}

public enum PushCategory {
    public static let approval = "arden.approval.asking"
    public static let olderApproval = "arden.approval"
    public static let question = "arden.question"
}

public struct PushedAsking: Equatable, Sendable {
    public let toolId: String
    public let runId: String
    public let askedAt: String

    public init?(toolId: String?, runId: String?, askedAt: String?) {
        guard let toolId, let runId, let askedAt else { return nil }
        self.toolId = toolId
        self.runId = runId
        self.askedAt = askedAt
    }

    public init?(userInfo: [AnyHashable: Any]) {
        self.init(toolId: userInfo["ask_id"] as? String, runId: userInfo["run_id"] as? String, askedAt: userInfo["asked_at"] as? String)
    }
}
