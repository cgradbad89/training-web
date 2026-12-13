import Foundation
import CryptoKit

/// A minimized local observation for independent review. This struct is not signed evidence
/// and must never be accepted by the server merely because these fields are present.
struct NativeWorkoutObservation: Encodable, Equatable, Sendable {
    static let garminBundle = "com.garmin.connect.mobile"

    let healthKitId: String
    let source = "healthkit"
    let sourceBundle = garminBundle
    let sport = "running"
    let startMs: Int64
    let endMs: Int64
    let distanceM: Double
    let revision: String

    static func exact(
        requested: String,
        observed: UUID,
        sourceBundle: String,
        sourceVersion: String,
        isRunning: Bool,
        explicitlyIndoor: Bool,
        explicitlyUserEntered: Bool,
        start: Date,
        end: Date,
        distanceM: Double?,
        at now: Date
    ) -> Self? {
        guard let id = UUID(uuidString: requested),
              id == observed, requested.count == 36,
              sourceBundle == garminBundle, isRunning, !explicitlyIndoor, !explicitlyUserEntered,
              !sourceVersion.isEmpty, sourceVersion.utf8.count <= 128,
              let startMs = millis(start), let endMs = millis(end), let nowMs = millis(now),
              startMs < endMs, endMs <= nowMs,
              let distanceM, distanceM.isFinite, distanceM > 0 else { return nil }
        // Keep the exact reviewed UUID spelling; the native app writes Foundation's UUID string.
        // Hash the source version; do not send it as a separate fingerprinting field.
        let revisionFields: [Any] = [
            "training-web/native-workout-observation/v1", observed.uuidString, sourceBundle,
            sourceVersion, "running", startMs, endMs, distanceM
        ]
        guard let bytes = try? JSONSerialization.data(withJSONObject: revisionFields) else { return nil }
        let revision = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        return Self(healthKitId: requested, startMs: startMs, endMs: endMs, distanceM: distanceM, revision: revision)
    }

    private static func millis(_ date: Date) -> Int64? {
        let value = (date.timeIntervalSince1970 * 1000).rounded(.toNearestOrAwayFromZero)
        guard value.isFinite, value > 0, value < 4_102_444_800_000 else { return nil }
        return Int64(value)
    }
}

#if os(iOS)
import HealthKit

/// Owns a single exact read. The callback, timeout and caller cancellation converge on one resume.
@MainActor
private final class ExactWorkoutRead {
    private let store: HKHealthStore
    private var query: HKSampleQuery?
    private var continuation: CheckedContinuation<NativeWorkoutObservation?, Never>?
    private var timeout: Task<Void, Never>?
    private var finished = false

    init(store: HKHealthStore) { self.store = store }

    func start(uuid: UUID, exactUUID: String, at now: Date, continuation: CheckedContinuation<NativeWorkoutObservation?, Never>) {
        guard !finished else { continuation.resume(returning: nil); return }
        self.continuation = continuation
        let query = HKSampleQuery(sampleType: HKObjectType.workoutType(), predicate: HKQuery.predicateForObject(with: uuid),
                                  limit: 2, sortDescriptors: nil) { [weak self] _, samples, error in
            let sample = error == nil && samples?.count == 1 ? samples?.first as? HKWorkout : nil
            let observation = sample.flatMap { workout in
                let source = workout.sourceRevision
                return NativeWorkoutObservation.exact(
                    requested: exactUUID, observed: workout.uuid, sourceBundle: source.source.bundleIdentifier,
                    sourceVersion: source.version ?? "not-reported", isRunning: workout.workoutActivityType == .running,
                    explicitlyIndoor: workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool == true,
                    explicitlyUserEntered: workout.metadata?[HKMetadataKeyWasUserEntered] as? Bool == true,
                    start: workout.startDate, end: workout.endDate,
                    distanceM: workout.totalDistance?.doubleValue(for: .meter()), at: now
                )
            }
            Task { @MainActor [weak self] in self?.finish(observation, stop: false) }
        }
        self.query = query
        timeout = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            self?.finish(nil, stop: true)
        }
        store.execute(query)
    }

    func finish(_ observation: NativeWorkoutObservation?, stop: Bool) {
        guard !finished else { return }
        finished = true
        timeout?.cancel()
        timeout = nil
        if stop, let query { store.stop(query) }
        query = nil
        let continuation = self.continuation
        self.continuation = nil
        continuation?.resume(returning: observation)
    }
}

/// One explicitly selected UUID and read-only permission. No save, background query,
/// broad history, export, network client, storage, or signing-key access.
@MainActor
enum NativeWorkoutHealthKitRead {
    static func observe(exactUUID: String, store: HKHealthStore, at now: Date = Date()) async -> NativeWorkoutObservation? {
        guard HKHealthStore.isHealthDataAvailable(), exactUUID.count == 36,
              let uuid = UUID(uuidString: exactUUID), !Task.isCancelled else { return nil }
        do {
            try await store.requestAuthorization(toShare: [], read: [HKObjectType.workoutType()])
            try Task.checkCancellation()
            let read = ExactWorkoutRead(store: store)
            let observation: NativeWorkoutObservation? = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                    read.start(uuid: uuid, exactUUID: exactUUID, at: now, continuation: continuation)
                }
            } onCancel: {
                Task { @MainActor in read.finish(nil, stop: true) }
            }
            return Task.isCancelled ? nil : observation
        } catch { return nil }
    }
}
#endif
