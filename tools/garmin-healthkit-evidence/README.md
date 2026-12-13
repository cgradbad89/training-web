# One-workout Apple Health observation
A reusable read-only helper for the existing owner-authorized iOS workout flow. Pass one exact selected HealthKit UUID. The helper only asks for workout read permission, examines that one workout, and produces no result for a missing, ambiguous, unsupported or inaccessible workout. The minimized result has the original UUID, source/sport, recorded start/end/distance and a local revision hash. It does not contain route points, samples, private credentials, or account/profile data.

This observation is unsigned and not Apple/device attestation. Never treat browser data, a row from the owner-writable Firestore mirror, a screenshot, or this JSON alone as authority. The separately verified evidence issuer must acquire this exact observation through an approved controlled capture path and bind it to the same verified UID, Garmin account, activity, namespace and command consumed by the server-side verifier and link session. Until that capture/authority path is approved and shown on the real device, production association stays disabled. This helper alone does not transfer data, issue keys, modify HealthKit, or change the native writer.

Local tests, with generated values only:

```sh
swiftc -swift-version 6 NativeWorkoutRead.swift NativeWorkoutReadTests.swift -o /tmp/native-workout-evidence-tests
/tmp/native-workout-evidence-tests
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
swiftc -swift-version 6 -sdk "$sdk" -target arm64-apple-ios17.0-simulator -typecheck NativeWorkoutRead.swift
```

The simulator typecheck verifies build compatibility, not real Garmin Connect provenance, device entitlements or permission behavior.
