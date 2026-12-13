import Foundation

@main
enum NativeWorkoutReadTests {
    static func main() throws {
        let id = "E220ECE0-A00B-40CE-8F01-270B0D3090BE"
        let uuid = UUID(uuidString: id)!
        let other = UUID(uuidString: "A10ECE00-A00B-40CE-8F01-270B0D3090BE")!
        let start = Date(timeIntervalSince1970: 1_768_000_000)
        let end = start.addingTimeInterval(2400)
        let now = end.addingTimeInterval(1)
        func sample(
            request: String = id, observed: UUID = uuid, source: String = "com.garmin.connect.mobile",
            version: String = "1.0", running: Bool = true, indoor: Bool = false, manual: Bool = false,
            finish: Date = end, measured: Double? = 8000.375
        ) -> NativeWorkoutObservation? {
            NativeWorkoutObservation.exact(
                requested: request, observed: observed, sourceBundle: source, sourceVersion: version, isRunning: running,
                explicitlyIndoor: indoor, explicitlyUserEntered: manual, start: start, end: finish, distanceM: measured, at: now
            )
        }
        guard let valid = sample() else { fatalError("Ordinary exact fixture was rejected") }
        assert(valid.healthKitId == id && valid.distanceM == 8000.375)
        assert(valid.startMs == 1_768_000_000_000 && valid.endMs == 1_768_002_400_000)
        assert(valid.revision.count == 64 && valid.revision == sample()?.revision)
        assert(valid.revision != sample(version: "2.0")?.revision)
        assert(valid.revision != sample(measured: 8000.4)?.revision)
        assert(sample(request: "invalid") == nil && sample(observed: other) == nil)
        assert(sample(source: "com.apple.Health") == nil && sample(version: "") == nil)
        assert(sample(running: false) == nil && sample(indoor: true) == nil && sample(manual: true) == nil)
        assert(sample(finish: start) == nil && sample(finish: now.addingTimeInterval(1)) == nil)
        assert(sample(measured: nil) == nil && sample(measured: .infinity) == nil && sample(measured: -1) == nil)
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(valid)) as? [String: Any]
        assert(Set(json?.keys.map { $0 } ?? []) ==
            Set(["healthKitId", "source", "sourceBundle", "sport", "startMs", "endMs", "distanceM", "revision"]))
        print("PASS: exact minimal evidence, stable revision, absence and negative fixtures")
    }
}
