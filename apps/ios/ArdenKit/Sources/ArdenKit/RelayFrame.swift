import Foundation

public struct RelayFrame: Equatable, Sendable {
    public static let version: UInt8 = 1
    public static let maxBytes = 256 * 1024

    public var header: Data
    public var body: Data

    public init(header: Data, body: Data) {
        self.header = header
        self.body = body
    }

    public enum DecodeError: Error, Equatable {
        case tooShort
        case badVersion(UInt8)
        case headerOverrun
        case tooLarge
    }

    public func encoded() throws -> Data {
        guard header.count <= Int(UInt16.max) else { throw DecodeError.headerOverrun }
        var out = Data([Self.version, UInt8(header.count >> 8), UInt8(header.count & 0xff)])
        out.append(header)
        out.append(body)
        guard out.count <= Self.maxBytes else { throw DecodeError.tooLarge }
        return out
    }

    public static func decode(_ data: Data) throws -> RelayFrame {
        let bytes = [UInt8](data)
        guard bytes.count >= 3 else { throw DecodeError.tooShort }
        guard bytes.count <= maxBytes else { throw DecodeError.tooLarge }
        guard bytes[0] == version else { throw DecodeError.badVersion(bytes[0]) }
        let length = Int(bytes[1]) << 8 | Int(bytes[2])
        guard 3 + length <= bytes.count else { throw DecodeError.headerOverrun }
        return RelayFrame(header: Data(bytes[3..<(3 + length)]), body: Data(bytes[(3 + length)...]))
    }
}
