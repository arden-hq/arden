import ArdenKit
import Combine
import Foundation
import HealthKit
import UIKit

nonisolated struct HealthWorkoutPayload: Codable, Sendable, Equatable {
    let activity_type: String
    let duration_min: Double
    let energy_kcal: Double?
    let distance_km: Double?
    let start_at: String
    let end_at: String
}

nonisolated struct HealthDailySummaryPayload: Codable, Sendable, Equatable {
    let day: String
    let timezone: String
    let steps: Int?
    let active_energy_kcal: Double?
    let exercise_minutes: Double?
    let distance_km: Double?
    let flights_climbed: Int?
    let sleep_asleep_minutes: Double?
    let sleep_deep_minutes: Double?
    let sleep_rem_minutes: Double?
    let sleep_core_minutes: Double?
    let sleep_awake_minutes: Double?
    let sleep_in_bed_minutes: Double?
    let sleep_start_at: String?
    let sleep_end_at: String?
    let resting_heart_rate_bpm: Double?
    let hrv_sdnn_ms: Double?
    let heart_rate_min_bpm: Double?
    let heart_rate_avg_bpm: Double?
    let heart_rate_max_bpm: Double?
    let oxygen_saturation_pct: Double?
    let respiratory_rate_bpm: Double?
    let body_mass_kg: Double?
    let workouts: [HealthWorkoutPayload]?
    let source_updated_at: String

    var hasAnyMetric: Bool {
        steps != nil
            || active_energy_kcal != nil
            || exercise_minutes != nil
            || distance_km != nil
            || flights_climbed != nil
            || sleep_asleep_minutes != nil
            || sleep_deep_minutes != nil
            || sleep_rem_minutes != nil
            || sleep_core_minutes != nil
            || sleep_awake_minutes != nil
            || sleep_in_bed_minutes != nil
            || sleep_start_at != nil
            || sleep_end_at != nil
            || resting_heart_rate_bpm != nil
            || hrv_sdnn_ms != nil
            || heart_rate_min_bpm != nil
            || heart_rate_avg_bpm != nil
            || heart_rate_max_bpm != nil
            || oxygen_saturation_pct != nil
            || respiratory_rate_bpm != nil
            || body_mass_kg != nil
            || workouts?.isEmpty == false
    }
}

nonisolated struct HealthSyncWirePayload: Codable, Sendable, Equatable {
    let version: Int
    let enabled: Bool
    let days: [HealthDailySummaryPayload]
    let synced_at: String
}

@MainActor
final class HealthSyncController: ObservableObject {
    static let shared = HealthSyncController()

    static let enabledKey = "settings.appleHealth.enabled"
    private static let lastSyncedKey = "settings.appleHealth.lastSyncedAt"
    private static let needsSyncKey = "settings.appleHealth.needsSync"
    private static let scopeKey = "settings.appleHealth.scope"
    private static let anchorPrefix = "settings.appleHealth.anchor."
    private static let backfillDays = 30
    private static let refreshDays = 7
    private static let maxDays = 90
    private static let maxWorkoutsPerDay = 20
    private static let throttleInterval: TimeInterval = 15 * 60

    enum Status: Equatable {
        case unavailable
        case disabled
        case requesting
        case syncing
        case synced(Date)
        case pendingSync
        case locked
        case permissionRequested
        case failed(String)
    }

    @Published private(set) var isEnabled: Bool
    @Published private(set) var lastSyncedAt: Date?
    @Published private(set) var isSyncing = false
    @Published private(set) var status: Status

    private let store = HKHealthStore()
    private let defaults = UserDefaults.standard
    private let pendingStore = PendingHealthStore()
    private var observerQueries: [HKObserverQuery] = []
    private var observersRegistered = false
    private var stagedAnchors: [String: Data] = [:]
    private var pairingScope: PairingScope?
    private var generation: UInt64 = 0
    private var lastAttemptAt: Date?
    private var protectedDataObserver: NSObjectProtocol?
    private var syncTask: Task<Void, Never>?
    private var flushTask: Task<Void, Never>?
    private var pendingFlushForce: Bool?

    private var canSend: () -> Bool = { false }
    private var sendPayload: ((HealthSyncWirePayload) async throws -> Void)?

    var isAvailable: Bool {
        HKHealthStore.isHealthDataAvailable()
    }

    private init() {
        let enabled = defaults.bool(forKey: Self.enabledKey)
        let synced = defaults.object(forKey: Self.lastSyncedKey) as? Date
        isEnabled = enabled
        lastSyncedAt = synced
        pairingScope = Self.parseScopeKey(defaults.string(forKey: Self.scopeKey))
            ?? PairingKeychain.load().map { PairingScope(macId: $0.macId, deviceId: $0.device.deviceId) }
        if !HKHealthStore.isHealthDataAvailable() {
            status = .unavailable
        } else if !enabled {
            status = .disabled
        } else if let synced {
            status = .synced(synced)
        } else {
            status = .permissionRequested
        }
        protectedDataObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.protectedDataDidBecomeAvailableNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleProtectedDataAvailable()
            }
        }
    }

    func setPairingScope(macId: String?, deviceId: String?) {
        let nextScope: PairingScope? = if let macId, let deviceId {
            PairingScope(macId: macId, deviceId: deviceId)
        } else {
            nil
        }
        let storedScope = Self.parseScopeKey(defaults.string(forKey: Self.scopeKey))
        if let nextScope {
            if let existing = storedScope ?? pairingScope, existing != nextScope {
                clearForUnpair()
            } else if pendingStore.hasMismatchedScope(for: nextScope) {
                clearForUnpair()
            }
            pairingScope = nextScope
            defaults.set(nextScope.storageKey, forKey: Self.scopeKey)
        } else {
            generation &+= 1
            syncTask?.cancel()
            syncTask = nil
            flushTask?.cancel()
            flushTask = nil
            pendingFlushForce = nil
            stagedAnchors = [:]
            pairingScope = nil
        }
    }

    func attach(
        canSend: @escaping () -> Bool,
        send: @escaping (HealthSyncWirePayload) async throws -> Void
    ) {
        self.canSend = canSend
        self.sendPayload = send
        if canSend() {
            flushPending(force: false)
        }
    }

    func detach() {
        canSend = { false }
        sendPayload = nil
    }

    func registerObserversOnLaunch() {
        guard isAvailable, isEnabled else { return }
        registerObservers()
    }

    func setEnabled(_ enabled: Bool) async {
        guard isAvailable else {
            status = .unavailable
            return
        }
        generation &+= 1
        let gen = generation
        if enabled {
            isEnabled = true
            defaults.set(true, forKey: Self.enabledKey)
            status = .requesting
            do {
                try await requestReadAuthorization()
                guard gen == generation, isEnabled else { return }
                status = .permissionRequested
                registerObservers()
                await syncRecentDays(count: Self.backfillDays, force: true)
            } catch {
                guard gen == generation else { return }
                if Self.isDatabaseInaccessible(error) {
                    markNeedsSyncDueToLock()
                } else {
                    isEnabled = false
                    defaults.set(false, forKey: Self.enabledKey)
                    status = .failed(error.localizedDescription)
                }
            }
        } else {
            isEnabled = false
            isSyncing = false
            defaults.set(false, forKey: Self.enabledKey)
            defaults.set(false, forKey: Self.needsSyncKey)
            stopObservers()
            stagedAnchors = [:]
            syncTask?.cancel()
            syncTask = nil
            status = .disabled
            if let scope = pairingScope {
                pendingStore.save(
                    PendingHealthState(
                        macId: scope.macId,
                        deviceId: scope.deviceId,
                        enabled: false,
                        pendingDisabledSync: true,
                        days: [:]
                    )
                )
                await flushNow(force: true)
            } else {
                pendingStore.clear()
            }
        }
    }

    func syncNow() async {
        guard isAvailable else {
            status = .unavailable
            return
        }
        guard isEnabled else {
            status = .disabled
            return
        }
        let days = lastSyncedAt == nil ? Self.backfillDays : Self.refreshDays
        await syncRecentDays(count: days, force: true)
    }

    func handleForeground() {
        guard isAvailable else { return }
        if isEnabled {
            registerObservers()
            if defaults.bool(forKey: Self.needsSyncKey) {
                syncTask?.cancel()
                syncTask = Task { [weak self] in
                    await self?.syncRecentDays(count: Self.refreshDays, force: false)
                }
                return
            }
        }
        flushPending(force: false)
    }

    func handleBackendReady() {
        guard isAvailable else { return }
        flushPending(force: false)
    }

    func clearForUnpair() {
        generation &+= 1
        syncTask?.cancel()
        syncTask = nil
        flushTask?.cancel()
        flushTask = nil
        pendingFlushForce = nil
        stopObservers()
        stagedAnchors = [:]
        pendingStore.clear()
        pairingScope = nil
        defaults.set(false, forKey: Self.enabledKey)
        defaults.set(false, forKey: Self.needsSyncKey)
        defaults.removeObject(forKey: Self.lastSyncedKey)
        defaults.removeObject(forKey: Self.scopeKey)
        for sampleType in Self.observerTypes {
            defaults.removeObject(forKey: Self.anchorKey(for: sampleType))
        }
        isEnabled = false
        isSyncing = false
        lastSyncedAt = nil
        lastAttemptAt = nil
        status = isAvailable ? .disabled : .unavailable
    }

    private func handleProtectedDataAvailable() {
        guard isAvailable, isEnabled, defaults.bool(forKey: Self.needsSyncKey) else { return }
        syncTask?.cancel()
        syncTask = Task { [weak self] in
            await self?.syncRecentDays(count: Self.refreshDays, force: false)
        }
    }

    private func requestReadAuthorization() async throws {
        let store = self.store
        let types = Self.readTypes
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            store.requestAuthorization(toShare: [], read: types) { success, error in
                if let error {
                    continuation.resume(throwing: error)
                } else if success {
                    continuation.resume(returning: ())
                } else {
                    continuation.resume(throwing: HealthSyncError.authorizationUnavailable)
                }
            }
        }
    }

    private func registerObservers() {
        guard !observersRegistered else { return }
        observersRegistered = true
        for sampleType in Self.observerTypes {
            let query = HKObserverQuery(sampleType: sampleType, predicate: nil) { [weak self] _, completionHandler, error in
                let completion = ObserverCompletion(finish: completionHandler)
                Task { @MainActor [weak self] in
                    defer { completion.finish() }
                    await self?.handleObserverUpdate(sampleType: sampleType, error: error)
                }
            }
            observerQueries.append(query)
            store.execute(query)
            store.enableBackgroundDelivery(for: sampleType, frequency: .hourly) { _, _ in }
        }
    }

    private func stopObservers() {
        for query in observerQueries {
            store.stop(query)
        }
        observerQueries = []
        observersRegistered = false
        for sampleType in Self.observerTypes {
            store.disableBackgroundDelivery(for: sampleType) { _, _ in }
        }
    }

    private func handleObserverUpdate(
        sampleType: HKSampleType,
        error: Error?
    ) async {
        guard isEnabled, let scope = pairingScope else { return }
        let gen = generation
        if let error {
            if Self.isDatabaseInaccessible(error) {
                markNeedsSyncDueToLock()
            }
            return
        }
        let anchor = loadAnchor(for: sampleType)
        do {
            let delta = try await HealthKitQueryRunner.anchoredDelta(
                store: store,
                sampleType: sampleType,
                anchor: anchor
            )
            guard gen == generation, isEnabled, pairingScope == scope else { return }
            let affected = Self.affectedDays(from: delta.dates, hadDeletions: delta.deletedCount > 0)
            guard !affected.isEmpty else {
                if let anchorData = delta.anchorData,
                   stagedAnchors[sampleType.identifier] == nil,
                   canSend(),
                   pendingStore.load(for: scope).days.isEmpty {
                    defaults.set(anchorData, forKey: Self.anchorKey(for: sampleType))
                }
                return
            }
            let summaries = try await HealthKitQueryRunner.buildSummaries(
                store: store,
                days: affected,
                maxWorkoutsPerDay: Self.maxWorkoutsPerDay
            )
            guard gen == generation, isEnabled, pairingScope == scope else { return }
            guard !summaries.isEmpty else { return }
            mergePending(summaries: summaries, enabled: true, scope: scope)
            if let anchorData = delta.anchorData {
                stagedAnchors[sampleType.identifier] = anchorData
            }
            await flushNow(force: false)
        } catch {
            guard gen == generation, isEnabled else { return }
            if Self.isDatabaseInaccessible(error) {
                markNeedsSyncDueToLock()
            }
        }
    }

    private func syncRecentDays(count: Int, force: Bool) async {
        guard isAvailable, isEnabled, let scope = pairingScope else { return }
        guard !isSyncing else { return }
        let gen = generation
        isSyncing = true
        status = .syncing
        defer {
            if gen == generation {
                isSyncing = false
            }
        }

        let calendar = HealthKitQueryRunner.gregorianLocalCalendar()
        let today = calendar.startOfDay(for: Date.now)
        let days: [Date] = (0..<min(count, Self.maxDays)).compactMap { step in
            calendar.date(byAdding: .day, value: -step, to: today)
        }.reversed()

        do {
            let summaries = try await HealthKitQueryRunner.buildSummaries(
                store: store,
                days: days,
                maxWorkoutsPerDay: Self.maxWorkoutsPerDay
            )
            guard gen == generation, !Task.isCancelled, isEnabled, pairingScope == scope else { return }
            defaults.set(false, forKey: Self.needsSyncKey)
            if !summaries.isEmpty {
                mergePending(summaries: summaries, enabled: true, scope: scope)
            }
            await flushNow(force: force)
        } catch {
            guard gen == generation else { return }
            if Self.isDatabaseInaccessible(error) {
                markNeedsSyncDueToLock()
            } else {
                status = .failed(error.localizedDescription)
            }
        }
    }

    private func mergePending(
        summaries: [HealthDailySummaryPayload],
        enabled: Bool,
        scope: PairingScope
    ) {
        var state = pendingStore.load(for: scope)
        state.macId = scope.macId
        state.deviceId = scope.deviceId
        state.enabled = enabled
        state.pendingDisabledSync = !enabled
        for summary in summaries {
            state.days[summary.day] = summary
        }
        if state.days.count > Self.maxDays {
            let keep = Set(state.days.keys.sorted().suffix(Self.maxDays))
            state.days = state.days.filter { keep.contains($0.key) }
        }
        pendingStore.save(state)
    }

    private func flushPending(force: Bool) {
        if flushTask != nil {
            pendingFlushForce = (pendingFlushForce ?? false) || force
            return
        }
        flushTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.runFlushLoop(initialForce: force)
        }
    }

    private func flushNow(force: Bool) async {
        if let existing = flushTask {
            pendingFlushForce = (pendingFlushForce ?? false) || force
            await existing.value
            return
        }
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.runFlushLoop(initialForce: force)
        }
        flushTask = task
        await task.value
    }

    private func runFlushLoop(initialForce: Bool) async {
        defer {
            flushTask = nil
            pendingFlushForce = nil
        }
        var nextForce: Bool? = initialForce
        while let force = nextForce, !Task.isCancelled {
            pendingFlushForce = nil
            await performSingleFlush(force: force)
            nextForce = pendingFlushForce
        }
    }

    private func performSingleFlush(force: Bool) async {
        guard let scope = pairingScope else {
            refreshIdleStatus()
            return
        }
        let state = pendingStore.load(for: scope)
        let hasWork = !state.days.isEmpty || state.pendingDisabledSync
        guard hasWork else {
            refreshIdleStatus()
            return
        }
        if state.enabled && !isEnabled {
            refreshIdleStatus()
            return
        }
        if !force, let lastAttemptAt, Date.now.timeIntervalSince(lastAttemptAt) < Self.throttleInterval {
            refreshIdleStatus()
            return
        }
        guard canSend(), let sendPayload else {
            if isEnabled { status = .pendingSync }
            return
        }
        let sendGen = generation
        let anchorsToCommit = state.enabled ? stagedAnchors : [:]
        lastAttemptAt = Date.now
        let sortedDays = state.days.keys.sorted().suffix(Self.maxDays).compactMap { state.days[$0] }
        let sentByDay = Dictionary(uniqueKeysWithValues: sortedDays.map { ($0.day, $0.source_updated_at) })
        let payload = HealthSyncWirePayload(
            version: 1,
            enabled: state.enabled,
            days: state.enabled ? sortedDays : [],
            synced_at: HealthKitQueryRunner.isoString(Date.now)
        )
        do {
            try await sendPayload(payload)
            guard sendGen == generation, pairingScope == scope else { return }
            var current = pendingStore.load(for: scope)
            for (day, updatedAt) in sentByDay {
                if current.days[day]?.source_updated_at == updatedAt {
                    current.days.removeValue(forKey: day)
                }
            }
            if !payload.enabled && !current.enabled {
                current.pendingDisabledSync = false
                current.days = [:]
            }
            pendingStore.save(current)
            if payload.enabled && current.days.isEmpty {
                commitStagedAnchors(anchorsToCommit)
            }
            defaults.set(false, forKey: Self.needsSyncKey)
            if payload.enabled {
                let now = Date.now
                lastSyncedAt = now
                defaults.set(now, forKey: Self.lastSyncedKey)
                status = .synced(now)
            } else {
                status = .disabled
            }
        } catch {
            guard sendGen == generation else { return }
            if isEnabled {
                status = canSend() ? .failed(error.localizedDescription) : .pendingSync
            }
        }
    }

    private func refreshIdleStatus() {
        if !isAvailable {
            status = .unavailable
        } else if !isEnabled {
            status = .disabled
        } else if defaults.bool(forKey: Self.needsSyncKey) {
            status = .locked
        } else if let scope = pairingScope, !pendingStore.load(for: scope).days.isEmpty {
            status = .pendingSync
        } else if let lastSyncedAt {
            status = .synced(lastSyncedAt)
        } else {
            status = .permissionRequested
        }
    }

    private func markNeedsSyncDueToLock() {
        defaults.set(true, forKey: Self.needsSyncKey)
        if isEnabled { status = .locked }
    }

    private func loadAnchor(for sampleType: HKSampleType) -> HKQueryAnchor? {
        guard let data = defaults.data(forKey: Self.anchorKey(for: sampleType)) else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }

    private func commitStagedAnchors(_ snapshot: [String: Data]) {
        for (identifier, data) in snapshot {
            defaults.set(data, forKey: Self.anchorPrefix + identifier)
            if stagedAnchors[identifier] == data {
                stagedAnchors.removeValue(forKey: identifier)
            }
        }
    }

    private static func parseScopeKey(_ raw: String?) -> PairingScope? {
        guard let raw else { return nil }
        let parts = raw.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return PairingScope(macId: String(parts[0]), deviceId: String(parts[1]))
    }

    private static func anchorKey(for sampleType: HKSampleType) -> String {
        anchorPrefix + sampleType.identifier
    }

    private static func isDatabaseInaccessible(_ error: Error) -> Bool {
        if let hkError = error as? HKError, hkError.code == .errorDatabaseInaccessible {
            return true
        }
        let nsError = error as NSError
        return nsError.domain == HKErrorDomain && nsError.code == HKError.errorDatabaseInaccessible.rawValue
    }

    private static func affectedDays(from dates: [Date], hadDeletions: Bool) -> [Date] {
        let calendar = HealthKitQueryRunner.gregorianLocalCalendar()
        let today = calendar.startOfDay(for: Date.now)
        let earliest = calendar.date(byAdding: .day, value: -(maxDays - 1), to: today) ?? today
        var unique = Set<Date>()
        for date in dates {
            let day = calendar.startOfDay(for: date)
            if day >= earliest && day <= today {
                unique.insert(day)
            }
        }
        if hadDeletions {
            unique.insert(today)
            if let yesterday = calendar.date(byAdding: .day, value: -1, to: today) {
                unique.insert(yesterday)
            }
        }
        return unique.sorted()
    }

    private static var observerTypes: [HKSampleType] {
        [
            HKQuantityType(.stepCount),
            HKCategoryType(.sleepAnalysis),
            HKObjectType.workoutType(),
            HKQuantityType(.restingHeartRate),
            HKQuantityType(.bodyMass),
        ]
    }

    private static var readTypes: Set<HKObjectType> {
        [
            HKQuantityType(.stepCount),
            HKQuantityType(.activeEnergyBurned),
            HKQuantityType(.appleExerciseTime),
            HKQuantityType(.distanceWalkingRunning),
            HKQuantityType(.flightsClimbed),
            HKCategoryType(.sleepAnalysis),
            HKQuantityType(.restingHeartRate),
            HKQuantityType(.heartRateVariabilitySDNN),
            HKQuantityType(.heartRate),
            HKQuantityType(.oxygenSaturation),
            HKQuantityType(.respiratoryRate),
            HKQuantityType(.bodyMass),
            HKObjectType.workoutType(),
        ]
    }
}

private nonisolated struct ObserverCompletion: @unchecked Sendable {
    let finish: HKObserverQueryCompletionHandler
}

private enum HealthSyncError: LocalizedError {
    case authorizationUnavailable

    var errorDescription: String? {
        switch self {
        case .authorizationUnavailable:
            "Apple Health permission could not be requested."
        }
    }
}

private nonisolated struct PairingScope: Codable, Sendable, Equatable {
    let macId: String
    let deviceId: String

    var storageKey: String { "\(macId):\(deviceId)" }
}

private nonisolated struct PendingHealthState: Codable, Sendable {
    var macId: String?
    var deviceId: String?
    var enabled: Bool
    var pendingDisabledSync: Bool
    var days: [String: HealthDailySummaryPayload]
}

@MainActor
private final class PendingHealthStore {
    private let folder: URL
    private let file: CacheFile

    init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        folder = base.appending(path: "health")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        Self.excludeFromBackup(folder)
        file = CacheFile(url: folder.appending(path: "pending.json"))
    }

    func hasMismatchedScope(for scope: PairingScope) -> Bool {
        guard let state = file.read(PendingHealthState.self) else { return false }
        guard state.macId != nil || state.deviceId != nil else { return false }
        return state.macId != scope.macId || state.deviceId != scope.deviceId
    }

    func load(for scope: PairingScope) -> PendingHealthState {
        guard let state = file.read(PendingHealthState.self) else {
            return PendingHealthState(
                macId: scope.macId,
                deviceId: scope.deviceId,
                enabled: false,
                pendingDisabledSync: false,
                days: [:]
            )
        }
        if (state.macId != nil || state.deviceId != nil)
            && (state.macId != scope.macId || state.deviceId != scope.deviceId) {
            clear()
            return PendingHealthState(
                macId: scope.macId,
                deviceId: scope.deviceId,
                enabled: false,
                pendingDisabledSync: false,
                days: [:]
            )
        }
        return state
    }

    func save(_ state: PendingHealthState) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        Self.excludeFromBackup(folder)
        guard let data = try? JSONEncoder().encode(state) else { return }
        try? file.write(data)
    }

    func clear() {
        try? FileManager.default.removeItem(at: file.url)
    }

    private static func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }
}

private nonisolated struct AnchoredDelta: Sendable {
    let dates: [Date]
    let deletedCount: Int
    let anchorData: Data?
}

private nonisolated enum HealthKitQueryRunner {
    static func anchoredDelta(
        store: HKHealthStore,
        sampleType: HKSampleType,
        anchor: HKQueryAnchor?
    ) async throws -> AnchoredDelta {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(
                type: sampleType,
                predicate: nil,
                anchor: anchor,
                limit: HKObjectQueryNoLimit
            ) { _, samples, deleted, newAnchor, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                var dates: [Date] = []
                for sample in samples ?? [] {
                    dates.append(sample.startDate)
                    dates.append(sample.endDate)
                }
                let anchorData = newAnchor.flatMap {
                    try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true)
                }
                continuation.resume(
                    returning: AnchoredDelta(
                        dates: dates,
                        deletedCount: deleted?.count ?? 0,
                        anchorData: anchorData
                    )
                )
            }
            store.execute(query)
        }
    }

    static func buildSummaries(
        store: HKHealthStore,
        days: [Date],
        maxWorkoutsPerDay: Int
    ) async throws -> [HealthDailySummaryPayload] {
        guard let firstDay = days.first, let lastDay = days.last else { return [] }
        let calendar = gregorianLocalCalendar()
        let windowStart = calendar.startOfDay(for: firstDay)
        guard let windowEnd = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: lastDay)) else {
            return []
        }
        let sleepStart = calendar.date(byAdding: .day, value: -1, to: windowStart) ?? windowStart
        let sleepEnd = calendar.date(byAdding: .day, value: 1, to: windowEnd) ?? windowEnd

        async let stepsMap = cumulativeCollection(store: store, identifier: .stepCount, unit: .count(), start: windowStart, end: windowEnd)
        async let energyMap = cumulativeCollection(store: store, identifier: .activeEnergyBurned, unit: .kilocalorie(), start: windowStart, end: windowEnd)
        async let exerciseMap = cumulativeCollection(store: store, identifier: .appleExerciseTime, unit: .minute(), start: windowStart, end: windowEnd)
        async let distanceMap = cumulativeCollection(store: store, identifier: .distanceWalkingRunning, unit: .meterUnit(with: .kilo), start: windowStart, end: windowEnd)
        async let flightsMap = cumulativeCollection(store: store, identifier: .flightsClimbed, unit: .count(), start: windowStart, end: windowEnd)
        async let restingHRMap = discreteAverageCollection(store: store, identifier: .restingHeartRate, unit: bpmUnit, start: windowStart, end: windowEnd)
        async let hrvMap = discreteAverageCollection(store: store, identifier: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), start: windowStart, end: windowEnd)
        async let hrStatsMap = heartRateCollection(store: store, start: windowStart, end: windowEnd)
        async let spo2Map = discreteAverageCollection(store: store, identifier: .oxygenSaturation, unit: .percent(), start: windowStart, end: windowEnd)
        async let respMap = discreteAverageCollection(store: store, identifier: .respiratoryRate, unit: bpmUnit, start: windowStart, end: windowEnd)
        async let massMap = mostRecentCollection(store: store, identifier: .bodyMass, unit: .gramUnit(with: .kilo), start: windowStart, end: windowEnd)
        async let sleepMap = sleepByWakeDay(store: store, start: sleepStart, end: sleepEnd, days: days)
        async let workoutsMap = workoutsByDay(store: store, start: windowStart, end: windowEnd, maxPerDay: maxWorkoutsPerDay)

        let steps = try await stepsMap
        let energy = try await energyMap
        let exercise = try await exerciseMap
        let distance = try await distanceMap
        let flights = try await flightsMap
        let restingHR = try await restingHRMap
        let hrv = try await hrvMap
        let hrStats = try await hrStatsMap
        let spo2 = try await spo2Map
        let resp = try await respMap
        let mass = try await massMap
        let sleep = try await sleepMap
        let workouts = try await workoutsMap

        let timezone = TimeZone.current.identifier
        let updatedAt = isoString(Date.now)

        return days.compactMap { dayDate in
            let key = dayKey(dayDate, calendar: calendar)
            let daySleep = sleep[key]
            let dayHR = hrStats[key]
            let dayWorkouts = workouts[key]
            let spo2Pct = spo2[key].flatMap { bounded($0 * 100, min: 0, max: 100) }.map { round1($0) }
            let summary = HealthDailySummaryPayload(
                day: key,
                timezone: timezone,
                steps: steps[key].map { max(0, Int($0.rounded())) },
                active_energy_kcal: energy[key].flatMap { nonNeg($0) }.map { round1($0) },
                exercise_minutes: exercise[key].flatMap { nonNeg($0) }.map { round1($0) },
                distance_km: distance[key].flatMap { nonNeg($0) }.map { round2($0) },
                flights_climbed: flights[key].map { max(0, Int($0.rounded())) },
                sleep_asleep_minutes: daySleep?.asleepMinutes,
                sleep_deep_minutes: daySleep?.deepMinutes,
                sleep_rem_minutes: daySleep?.remMinutes,
                sleep_core_minutes: daySleep?.coreMinutes,
                sleep_awake_minutes: daySleep?.awakeMinutes,
                sleep_in_bed_minutes: daySleep?.inBedMinutes,
                sleep_start_at: daySleep?.startAt,
                sleep_end_at: daySleep?.endAt,
                resting_heart_rate_bpm: restingHR[key].flatMap { bounded($0, min: 20, max: 250) }.map { round1($0) },
                hrv_sdnn_ms: hrv[key].flatMap { bounded($0, min: 0, max: 1000) }.map { round1($0) },
                heart_rate_min_bpm: dayHR?.min.flatMap { bounded($0, min: 20, max: 250) }.map { round1($0) },
                heart_rate_avg_bpm: dayHR?.avg.flatMap { bounded($0, min: 20, max: 250) }.map { round1($0) },
                heart_rate_max_bpm: dayHR?.max.flatMap { bounded($0, min: 20, max: 250) }.map { round1($0) },
                oxygen_saturation_pct: spo2Pct,
                respiratory_rate_bpm: resp[key].flatMap { bounded($0, min: 1, max: 120) }.map { round1($0) },
                body_mass_kg: mass[key].flatMap { bounded($0, min: 1, max: 500) }.map { round2($0) },
                workouts: dayWorkouts?.isEmpty == false ? dayWorkouts : nil,
                source_updated_at: updatedAt
            )
            return summary.hasAnyMetric ? summary : nil
        }
    }

    private static var bpmUnit: HKUnit {
        HKUnit.count().unitDivided(by: .minute())
    }

    private static func cumulativeCollection(
        store: HKHealthStore,
        identifier: HKQuantityTypeIdentifier,
        unit: HKUnit,
        start: Date,
        end: Date
    ) async throws -> [String: Double] {
        try await statisticsCollection(
            store: store,
            identifier: identifier,
            options: .cumulativeSum,
            start: start,
            end: end
        ) { $0.sumQuantity()?.doubleValue(for: unit) }
    }

    private static func discreteAverageCollection(
        store: HKHealthStore,
        identifier: HKQuantityTypeIdentifier,
        unit: HKUnit,
        start: Date,
        end: Date
    ) async throws -> [String: Double] {
        try await statisticsCollection(
            store: store,
            identifier: identifier,
            options: .discreteAverage,
            start: start,
            end: end
        ) { $0.averageQuantity()?.doubleValue(for: unit) }
    }

    private static func mostRecentCollection(
        store: HKHealthStore,
        identifier: HKQuantityTypeIdentifier,
        unit: HKUnit,
        start: Date,
        end: Date
    ) async throws -> [String: Double] {
        try await statisticsCollection(
            store: store,
            identifier: identifier,
            options: .mostRecent,
            start: start,
            end: end
        ) { $0.mostRecentQuantity()?.doubleValue(for: unit) }
    }

    private struct HeartRateStats: Sendable {
        let min: Double?
        let avg: Double?
        let max: Double?
    }

    private static func heartRateCollection(
        store: HKHealthStore,
        start: Date,
        end: Date
    ) async throws -> [String: HeartRateStats] {
        let unit = bpmUnit
        return try await statisticsCollection(
            store: store,
            identifier: .heartRate,
            options: [.discreteMin, .discreteAverage, .discreteMax],
            start: start,
            end: end
        ) { stats in
            let minVal = stats.minimumQuantity()?.doubleValue(for: unit)
            let avgVal = stats.averageQuantity()?.doubleValue(for: unit)
            let maxVal = stats.maximumQuantity()?.doubleValue(for: unit)
            guard minVal != nil || avgVal != nil || maxVal != nil else { return nil }
            return HeartRateStats(min: minVal, avg: avgVal, max: maxVal)
        }
    }

    private static func statisticsCollection<Value: Sendable>(
        store: HKHealthStore,
        identifier: HKQuantityTypeIdentifier,
        options: HKStatisticsOptions,
        start: Date,
        end: Date,
        extract: @escaping @Sendable (HKStatistics) -> Value?
    ) async throws -> [String: Value] {
        let quantityType = HKQuantityType(identifier)
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let interval = DateComponents(day: 1)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsCollectionQuery(
                quantityType: quantityType,
                quantitySamplePredicate: predicate,
                options: options,
                anchorDate: start,
                intervalComponents: interval
            )
            query.initialResultsHandler = { _, results, error in
                if let error {
                    if isNoDataError(error) {
                        continuation.resume(returning: [:])
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                guard let results else {
                    continuation.resume(returning: [:])
                    return
                }
                let calendar = gregorianLocalCalendar()
                var output: [String: Value] = [:]
                results.enumerateStatistics(from: start, to: end.addingTimeInterval(-1)) { stats, _ in
                    if let value = extract(stats) {
                        output[dayKey(stats.startDate, calendar: calendar)] = value
                    }
                }
                continuation.resume(returning: output)
            }
            store.execute(query)
        }
    }

    private struct SleepSummary: Sendable {
        let asleepMinutes: Double?
        let deepMinutes: Double?
        let remMinutes: Double?
        let coreMinutes: Double?
        let awakeMinutes: Double?
        let inBedMinutes: Double?
        let startAt: String?
        let endAt: String?
    }

    private static func sleepByWakeDay(
        store: HKHealthStore,
        start: Date,
        end: Date,
        days: [Date]
    ) async throws -> [String: SleepSummary] {
        let sleepType = HKCategoryType(.sleepAnalysis)
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: true)
        let samples: [HKCategorySample] = try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: sleepType,
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [sort]
            ) { _, results, error in
                if let error {
                    if isNoDataError(error) {
                        continuation.resume(returning: [])
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                continuation.resume(returning: (results as? [HKCategorySample]) ?? [])
            }
            store.execute(query)
        }

        let sortedSamples = samples
            .filter { $0.endDate > $0.startDate && HKCategoryValueSleepAnalysis(rawValue: $0.value) != nil }
            .sorted { lhs, rhs in
                if lhs.startDate != rhs.startDate { return lhs.startDate < rhs.startDate }
                return lhs.endDate < rhs.endDate
            }

        let maxSessionGap: TimeInterval = 2 * 60 * 60
        var sessions: [[HKCategorySample]] = []
        var currentSession: [HKCategorySample] = []
        var currentSessionEnd: Date?

        for sample in sortedSamples {
            if let sessionEnd = currentSessionEnd, sample.startDate.timeIntervalSince(sessionEnd) > maxSessionGap {
                sessions.append(currentSession)
                currentSession = [sample]
                currentSessionEnd = sample.endDate
            } else {
                currentSession.append(sample)
                currentSessionEnd = currentSessionEnd.map { max($0, sample.endDate) } ?? sample.endDate
            }
        }
        if !currentSession.isEmpty {
            sessions.append(currentSession)
        }

        let calendar = gregorianLocalCalendar()
        let allowedKeys = Set(days.map { dayKey($0, calendar: calendar) })
        var grouped: [String: [HKCategorySample]] = [:]
        for session in sessions {
            let preferred = filterByPreferredSource(session)
            guard let sessionWakeDate = preferred.map(\.endDate).max() else { continue }
            let wakeKey = dayKey(sessionWakeDate, calendar: calendar)
            guard allowedKeys.contains(wakeKey) else { continue }
            grouped[wakeKey, default: []].append(contentsOf: preferred)
        }

        var result: [String: SleepSummary] = [:]
        for (key, daySamples) in grouped {
            var asleepIntervals: [(Date, Date)] = []
            var deepIntervals: [(Date, Date)] = []
            var remIntervals: [(Date, Date)] = []
            var coreIntervals: [(Date, Date)] = []
            var awakeIntervals: [(Date, Date)] = []
            var inBedIntervals: [(Date, Date)] = []
            var earliest: Date?
            var latest: Date?

            for sample in daySamples {
                guard let stage = HKCategoryValueSleepAnalysis(rawValue: sample.value) else { continue }
                let span = (sample.startDate, sample.endDate)
                switch stage {
                case .inBed:
                    inBedIntervals.append(span)
                case .awake:
                    awakeIntervals.append(span)
                case .asleepUnspecified:
                    asleepIntervals.append(span)
                case .asleepCore:
                    coreIntervals.append(span)
                    asleepIntervals.append(span)
                case .asleepDeep:
                    deepIntervals.append(span)
                    asleepIntervals.append(span)
                case .asleepREM:
                    remIntervals.append(span)
                    asleepIntervals.append(span)
                @unknown default:
                    continue
                }
                earliest = earliest.map { min($0, sample.startDate) } ?? sample.startDate
                latest = latest.map { max($0, sample.endDate) } ?? sample.endDate
            }

            let asleep = mergedMinutes(asleepIntervals)
            let deep = mergedMinutes(deepIntervals)
            let rem = mergedMinutes(remIntervals)
            let core = mergedMinutes(coreIntervals)
            let awake = mergedMinutes(awakeIntervals)
            let inBed = mergedMinutes(inBedIntervals)
            if asleep != nil || inBed != nil || awake != nil {
                result[key] = SleepSummary(
                    asleepMinutes: asleep,
                    deepMinutes: deep,
                    remMinutes: rem,
                    coreMinutes: core,
                    awakeMinutes: awake,
                    inBedMinutes: inBed,
                    startAt: earliest.map(isoString),
                    endAt: latest.map(isoString)
                )
            }
        }
        return result
    }

    private static func filterByPreferredSource(_ samples: [HKCategorySample]) -> [HKCategorySample] {
        let watchSamples = samples.filter { sample in
            sample.sourceRevision.productType?.hasPrefix("Watch") == true
        }
        return watchSamples.isEmpty ? samples : watchSamples
    }

    private static func mergedMinutes(_ intervals: [(Date, Date)]) -> Double? {
        guard !intervals.isEmpty else { return nil }
        let sorted = intervals.sorted { $0.0 < $1.0 }
        var merged: [(Date, Date)] = []
        for (start, end) in sorted {
            if let last = merged.last, start <= last.1 {
                merged[merged.count - 1] = (last.0, max(last.1, end))
            } else {
                merged.append((start, end))
            }
        }
        let seconds = merged.reduce(0.0) { $0 + max(0, $1.1.timeIntervalSince($1.0)) }
        let minutes = min(1440.0, seconds / 60.0)
        return round1(minutes)
    }

    private static func workoutsByDay(
        store: HKHealthStore,
        start: Date,
        end: Date,
        maxPerDay: Int
    ) async throws -> [String: [HealthWorkoutPayload]] {
        let workoutType = HKObjectType.workoutType()
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let sort = NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)
        let workouts: [HKWorkout] = try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: workoutType,
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [sort]
            ) { _, results, error in
                if let error {
                    if isNoDataError(error) {
                        continuation.resume(returning: [])
                    } else {
                        continuation.resume(throwing: error)
                    }
                    return
                }
                continuation.resume(returning: (results as? [HKWorkout]) ?? [])
            }
            store.execute(query)
        }

        let calendar = gregorianLocalCalendar()
        let energyType = HKQuantityType(.activeEnergyBurned)
        var byDay: [String: [HealthWorkoutPayload]] = [:]
        for workout in workouts {
            let key = dayKey(workout.startDate, calendar: calendar)
            if (byDay[key]?.count ?? 0) >= maxPerDay { continue }
            let durationMin = round1(min(1440.0, max(0.0, workout.duration / 60.0)))
            let energy = workout.statistics(for: energyType)?.sumQuantity()?.doubleValue(for: .kilocalorie())
            let distance = workout.totalDistance?.doubleValue(for: .meterUnit(with: .kilo))
            let item = HealthWorkoutPayload(
                activity_type: workoutActivityName(workout.workoutActivityType),
                duration_min: durationMin,
                energy_kcal: energy.flatMap { nonNeg($0) }.map { round1($0) },
                distance_km: distance.flatMap { nonNeg($0) }.map { round2($0) },
                start_at: isoString(workout.startDate),
                end_at: isoString(workout.endDate)
            )
            byDay[key, default: []].append(item)
        }
        return byDay
    }

    private static func workoutActivityName(_ type: HKWorkoutActivityType) -> String {
        switch type {
        case .running: "running"
        case .walking: "walking"
        case .cycling: "cycling"
        case .swimming: "swimming"
        case .hiking: "hiking"
        case .yoga: "yoga"
        case .functionalStrengthTraining: "functional_strength_training"
        case .traditionalStrengthTraining: "traditional_strength_training"
        case .highIntensityIntervalTraining: "hiit"
        case .coreTraining: "core_training"
        case .rowing: "rowing"
        case .elliptical: "elliptical"
        case .stairClimbing: "stair_climbing"
        case .pilates: "pilates"
        case .tennis: "tennis"
        case .basketball: "basketball"
        case .soccer: "soccer"
        case .golf: "golf"
        case .boxing: "boxing"
        case .climbing: "climbing"
        case .crossTraining: "cross_training"
        case .mixedCardio: "mixed_cardio"
        case .mindAndBody: "mind_and_body"
        case .cooldown: "cooldown"
        case .dance, .cardioDance, .socialDance: "dance"
        case .downhillSkiing: "downhill_skiing"
        case .snowboarding: "snowboarding"
        case .surfingSports: "surfing"
        case .pickleball: "pickleball"
        case .skatingSports: "skating"
        default: "workout_\(type.rawValue)"
        }
    }

    private static func isNoDataError(_ error: Error) -> Bool {
        if let hkError = error as? HKError, hkError.code == .errorNoData { return true }
        let nsError = error as NSError
        return nsError.domain == HKErrorDomain && nsError.code == HKError.errorNoData.rawValue
    }

    static func gregorianLocalCalendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone.current
        return calendar
    }

    private static func dayKey(_ date: Date, calendar: Calendar) -> String {
        let comps = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
    }

    static func isoString(_ date: Date) -> String {
        date.ISO8601Format()
    }

    private static func nonNeg(_ value: Double) -> Double? {
        guard value.isFinite, value >= 0 else { return nil }
        return value
    }

    private static func bounded(_ value: Double, min lower: Double, max upper: Double) -> Double? {
        guard value.isFinite, value >= lower, value <= upper else { return nil }
        return value
    }

    private static func round1(_ value: Double) -> Double {
        (value * 10).rounded() / 10
    }

    private static func round2(_ value: Double) -> Double {
        (value * 100).rounded() / 100
    }
}
