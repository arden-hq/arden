import CryptoKit
import Foundation

public struct PairingOffer: Equatable, Sendable {
    public let relay: URL
    public let macId: String
    public let macName: String
    public let macAgreementKey: Data
    public let macSigningKey: Data
    public let token: Data

    public init(relay: URL, macId: String, macName: String, macAgreementKey: Data, macSigningKey: Data, token: Data) {
        self.relay = relay
        self.macId = macId
        self.macName = macName
        self.macAgreementKey = macAgreementKey
        self.macSigningKey = macSigningKey
        self.token = token
    }

    public init?(link: String) {
        guard let components = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              components.scheme?.lowercased() == "arden", components.host?.lowercased() == "pair" else { return nil }
        let decode = { (raw: String) in raw.replacingOccurrences(of: "+", with: "%20").removingPercentEncoding ?? raw }
        let items = Dictionary((components.percentEncodedQueryItems ?? []).map { ($0.name, decode($0.value ?? "")) }, uniquingKeysWith: { a, _ in a })
        guard items["v"] == "1",
              let relayString = items["relay"], let relay = URL(string: relayString),
              let macId = items["mac"], !macId.isEmpty,
              let ek = items["ek"].flatMap(Base64URL.decode), ek.count == 32,
              let sk = items["sk"].flatMap(Base64URL.decode), sk.count == 32,
              let token = items["t"].flatMap(Base64URL.decode), token.count >= 16
        else { return nil }
        let name = items["name"] ?? "Mac"
        self.init(relay: relay, macId: macId, macName: name, macAgreementKey: ek, macSigningKey: sk, token: token)
    }

    public var link: String {
        var components = URLComponents()
        components.scheme = "arden"
        components.host = "pair"
        components.queryItems = [
            .init(name: "v", value: "1"),
            .init(name: "relay", value: relay.absoluteString),
            .init(name: "mac", value: macId),
            .init(name: "name", value: macName),
            .init(name: "ek", value: Base64URL.encode(macAgreementKey)),
            .init(name: "sk", value: Base64URL.encode(macSigningKey)),
            .init(name: "t", value: Base64URL.encode(token)),
        ]
        return components.string ?? ""
    }
}

public enum PairingCode {
    public static func digits(token: Data, phoneSigningKey: Data, phoneAgreementKey: Data) -> String {
        let digest = SHA256.hash(data: Data("arden-pair-code/1".utf8) + token + phoneSigningKey + phoneAgreementKey)
        let value = digest.prefix(4).reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
        let code = String(format: "%06u", value % 1_000_000)
        return "\(code.prefix(3)) \(code.suffix(3))"
    }

    public static func tokenHash(_ token: Data) -> String {
        Base64URL.encode(Data(SHA256.hash(data: token)))
    }
}

public struct DeviceIdentity: Codable, Equatable, Sendable {
    public let deviceId: String
    public let signingKey: Data
    public let agreementKey: Data

    public static func generate() -> DeviceIdentity {
        let signing = Curve25519.Signing.PrivateKey()
        let agreement = Curve25519.KeyAgreement.PrivateKey()
        return DeviceIdentity(
            deviceId: deviceId(forSigningKey: signing.publicKey.rawRepresentation),
            signingKey: signing.rawRepresentation,
            agreementKey: agreement.rawRepresentation
        )
    }

    public static func deviceId(forSigningKey key: Data) -> String {
        String(Base64URL.encode(Data(SHA256.hash(data: key))).prefix(22))
    }

    public var signing: Curve25519.Signing.PrivateKey { try! .init(rawRepresentation: signingKey) }
    public var agreement: Curve25519.KeyAgreement.PrivateKey { try! .init(rawRepresentation: agreementKey) }
}

public struct PairedMac: Codable, Equatable, Sendable {
    public let relay: URL
    public let macId: String
    public let macName: String
    public let macAgreementKey: Data
    public let macSigningKey: Data
    public let device: DeviceIdentity

    public init(offer: PairingOffer, device: DeviceIdentity) {
        relay = offer.relay
        macId = offer.macId
        macName = offer.macName
        macAgreementKey = offer.macAgreementKey
        macSigningKey = offer.macSigningKey
        self.device = device
    }
}

public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        var base = string.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base += String(repeating: "=", count: (4 - base.count % 4) % 4)
        return Data(base64Encoded: base)
    }
}
