import CryptoKit
import Foundation

public enum E2E {
    public enum Failure: Error, Equatable {
        case zeroSharedSecret
        case badKey
        case badCounter(expected: UInt64, got: UInt64)
        case badEnvelope
        case open
    }

    static let handshakeTag = Data("arden-e2e/1".utf8)
    static let keysInfo = Data("arden-e2e/1 keys".utf8)
    static let sealTag = Data("arden-seal/1".utf8)
    static let sealInfo = Data("seal".utf8)
    static let authTag = Data("arden-relay-auth/1".utf8)
    static let addDeviceTag = Data("arden-add-device/1".utf8)
    static let leaveDeviceTag = Data("arden-leave-device/1".utf8)

    public struct SessionKeys: Equatable, Sendable {
        public let phoneToMac: SymmetricKey
        public let macToPhone: SymmetricKey

        public static func == (lhs: SessionKeys, rhs: SessionKeys) -> Bool {
            lhs.phoneToMac.bytes == rhs.phoneToMac.bytes && lhs.macToPhone.bytes == rhs.macToPhone.bytes
        }
    }

    public static func phoneKeys(
        phoneStatic: Curve25519.KeyAgreement.PrivateKey,
        phoneEphemeral: Curve25519.KeyAgreement.PrivateKey,
        macStatic: Curve25519.KeyAgreement.PublicKey,
        macEphemeral: Curve25519.KeyAgreement.PublicKey
    ) throws -> SessionKeys {
        let ikm = try dh(phoneEphemeral, macEphemeral) + dh(phoneEphemeral, macStatic) + dh(phoneStatic, macEphemeral)
        return derive(
            ikm: ikm,
            phoneStatic: phoneStatic.publicKey.rawRepresentation,
            macStatic: macStatic.rawRepresentation,
            phoneEphemeral: phoneEphemeral.publicKey.rawRepresentation,
            macEphemeral: macEphemeral.rawRepresentation
        )
    }

    public static func macKeys(
        macStatic: Curve25519.KeyAgreement.PrivateKey,
        macEphemeral: Curve25519.KeyAgreement.PrivateKey,
        phoneStatic: Curve25519.KeyAgreement.PublicKey,
        phoneEphemeral: Curve25519.KeyAgreement.PublicKey
    ) throws -> SessionKeys {
        let ikm = try dh(macEphemeral, phoneEphemeral) + dh(macStatic, phoneEphemeral) + dh(macEphemeral, phoneStatic)
        return derive(
            ikm: ikm,
            phoneStatic: phoneStatic.rawRepresentation,
            macStatic: macStatic.publicKey.rawRepresentation,
            phoneEphemeral: phoneEphemeral.rawRepresentation,
            macEphemeral: macEphemeral.publicKey.rawRepresentation
        )
    }

    static func derive(ikm: Data, phoneStatic: Data, macStatic: Data, phoneEphemeral: Data, macEphemeral: Data) -> SessionKeys {
        let salt = Data(SHA256.hash(data: handshakeTag + phoneStatic + macStatic + phoneEphemeral + macEphemeral))
        let okm = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: ikm),
            salt: salt,
            info: keysInfo,
            outputByteCount: 64
        ).bytes
        return SessionKeys(
            phoneToMac: SymmetricKey(data: okm.prefix(32)),
            macToPhone: SymmetricKey(data: okm.suffix(32))
        )
    }

    static func dh(_ priv: Curve25519.KeyAgreement.PrivateKey, _ pub: Curve25519.KeyAgreement.PublicKey) throws -> Data {
        let shared = try priv.sharedSecretFromKeyAgreement(with: pub)
        let bytes = shared.withUnsafeBytes { Data($0) }
        guard bytes.contains(where: { $0 != 0 }) else { throw Failure.zeroSharedSecret }
        return bytes
    }

    static func nonce(_ counter: UInt64) -> ChaChaPoly.Nonce {
        var bytes = Data(count: 4)
        withUnsafeBytes(of: counter.bigEndian) { bytes.append(contentsOf: $0) }
        return try! ChaChaPoly.Nonce(data: bytes)
    }

    public static func aad(from sender: String, to receiver: String) -> Data {
        Data("arden-e2e/1 aad".utf8) + Data([0]) + Data(sender.utf8) + Data([0]) + Data(receiver.utf8)
    }

    public static func authMessage(mac: String, device: String, nonce: Data) -> Data {
        authTag + Data(mac.utf8) + Data(device.utf8) + nonce
    }

    public static func leaveDeviceMessage(mac: String, device: String) -> Data {
        leaveDeviceTag + Data(mac.utf8) + Data(device.utf8)
    }

    public static func addDeviceMessage(device: String, signingKey: Data) -> Data {
        addDeviceTag + Data(device.utf8) + signingKey
    }


    public static func seal(
        _ plaintext: Data,
        aad: Data,
        phoneStatic: Curve25519.KeyAgreement.PrivateKey,
        macStatic: Curve25519.KeyAgreement.PublicKey,
        ephemeral: Curve25519.KeyAgreement.PrivateKey = .init()
    ) throws -> Data {
        let key = try sealKey(
            ikm: dh(ephemeral, macStatic) + dh(phoneStatic, macStatic),
            ephemeral: ephemeral.publicKey.rawRepresentation,
            phone: phoneStatic.publicKey.rawRepresentation,
            mac: macStatic.rawRepresentation
        )
        let box = try ChaChaPoly.seal(plaintext, using: key, nonce: try ChaChaPoly.Nonce(data: Data(count: 12)), authenticating: aad)
        return Data([0x02]) + ephemeral.publicKey.rawRepresentation + box.ciphertext + box.tag
    }

    public static func openSealed(
        _ body: Data,
        aad: Data,
        macStatic: Curve25519.KeyAgreement.PrivateKey,
        phoneStatic: Curve25519.KeyAgreement.PublicKey
    ) throws -> Data {
        let bytes = [UInt8](body)
        guard bytes.count >= 1 + 32 + 16, bytes[0] == 0x02 else { throw Failure.badEnvelope }
        let ephemeralBytes = Data(bytes[1..<33])
        guard let ephemeral = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephemeralBytes) else { throw Failure.badKey }
        let key = try sealKey(
            ikm: dh(macStatic, ephemeral) + dh(macStatic, phoneStatic),
            ephemeral: ephemeralBytes,
            phone: phoneStatic.rawRepresentation,
            mac: macStatic.publicKey.rawRepresentation
        )
        let sealed = Data(bytes[33...])
        let box = try ChaChaPoly.SealedBox(
            nonce: try ChaChaPoly.Nonce(data: Data(count: 12)),
            ciphertext: sealed.prefix(sealed.count - 16),
            tag: sealed.suffix(16)
        )
        do { return try ChaChaPoly.open(box, using: key, authenticating: aad) } catch { throw Failure.open }
    }

    static func sealKey(ikm: Data, ephemeral: Data, phone: Data, mac: Data) -> SymmetricKey {
        let salt = Data(SHA256.hash(data: sealTag + ephemeral + phone + mac))
        return HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: sealInfo, outputByteCount: 32)
    }
}

public struct E2EChannel: Sendable {
    private let sendKey: SymmetricKey
    private let receiveKey: SymmetricKey
    public private(set) var sent: UInt64 = 0
    public private(set) var received: UInt64 = 0

    public init(keys: E2E.SessionKeys, isPhone: Bool) {
        sendKey = isPhone ? keys.phoneToMac : keys.macToPhone
        receiveKey = isPhone ? keys.macToPhone : keys.phoneToMac
    }

    public mutating func seal(_ plaintext: Data, aad: Data) throws -> Data {
        let box = try ChaChaPoly.seal(plaintext, using: sendKey, nonce: E2E.nonce(sent), authenticating: aad)
        sent += 1
        return Data([0x01]) + box.ciphertext + box.tag
    }

    public mutating func open(_ body: Data, aad: Data) throws -> Data {
        guard body.count >= 17, body.first == 0x01 else { throw E2E.Failure.badEnvelope }
        let sealed = body.dropFirst()
        let box = try ChaChaPoly.SealedBox(
            nonce: E2E.nonce(received),
            ciphertext: sealed.prefix(sealed.count - 16),
            tag: sealed.suffix(16)
        )
        let plaintext: Data
        do { plaintext = try ChaChaPoly.open(box, using: receiveKey, authenticating: aad) } catch { throw E2E.Failure.open }
        received += 1
        return plaintext
    }
}

extension SymmetricKey {
    var bytes: Data { withUnsafeBytes { Data($0) } }
}
