import Foundation

enum SpaceLookStore {
    private static let key = "spaces.looks"

    static func load() -> [String: SpaceLook] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [:] }
        return (try? JSONDecoder().decode([String: SpaceLook].self, from: data)) ?? [:]
    }

    static func save(_ looks: [String: SpaceLook]) {
        guard let data = try? JSONEncoder().encode(looks) else { return }
        UserDefaults.standard.set(data, forKey: key)
    }
}
