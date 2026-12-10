# GAR-LIVE-01 local validation

**PARTIAL** on December 10, 2026. The single bounded live invocation passed acquisition, FIT integrity and normalization, immutable private in-memory staging, canonical projection and exact-revision detail reads. The initial offline replay assertion in the live process incorrectly counted the claim's required alias as a duplicate. After correcting the verifier, network-denied reconstitution using the previously validated owner-held export and retained reference proved replay within the reconstructed admission. The live admission's memory was already cleared. The same live admission's replay cannot be independently certified from that run.

| Check | Redacted result |
| --- | --- |
| Acquisition and account continuity | Credential fingerprint matched prior enrollment before acquisition. The token account marker matched before the first resource call. Discovered identity and start matched the independently identified A1 reference before the original download. |
| Live ledger | 6 attempts, each HTTP 200. One token exchange, two discovery pages including the terminal empty page, one detail lookup, one associated-workout lookup and one original download. Zero retry debits. Limits were 10 attempts, 1 retry debit, 4 pages, 20 entries/page, 4 MiB/response, 8 MiB total and a 30 s lease. |
| Decoder | Node 24, pinned Garmin FIT SDK 21.222.0. The FIT digest matched the prior verified A1 original. Integrity, classification and v1 normalization passed. |
| Private projection and read | One canonical projection, one manifest and six immutable local parts. Exact revision returned complete detail, and the wrong revision returned stale. All local rows were within the private prefix. The Firestore and GCS transports were local in-memory adapters. |
| Garmin Connect comparison | Classification, rounded distance, timer duration, elapsed time and average HR passed. GPS and HR coverage matched the prior independent FIT decode. Device-lap count, displayed distance and average HR passed. One device lap's timer differed from the transcription at 0.5 s tolerance. The first Web GPS-derived mile pace was within the provisional 5 s/mi display check. |
| Derived fields | Pause evidence was resolved. Per-mile HR and calories were unavailable in the delivered projection. In the offline reconstitution, the separate disabled per-mile HR candidate returned unavailable and the disabled HR drift candidate produced a result. These candidates remain outside the published projection. |
| Offline idempotency | The reconstructed admission replayed the same stage receipt, publication journal and completed command. It confirmed one stable claim plus alias, unchanged revision and generation, zero added objects and zero Garmin requests. |
| Cleanup | Both invocations cleared their in-memory state and exited. No new ZIP or FIT file, normalized artifact, activity identifier or workout value was saved by this task. The owner-held comparison materials used for offline replay predated this task. The observation harness ledger was read only for retained identity proofs and was not used for attempt accounting. |

## Open validation items

| Item | Disposition |
| --- | --- |
| Exact live admission replay | PARTIAL. Its memory was cleared after the verifier rejected the required alias. The repaired synthetic assertion and offline reconstitution are separate evidence. Repeat the same completed command ID during the approved hosted A1 run. |
| Device lap timer | One lap fell outside 0.5 s. Preserve device timer and elapsed time independently. Compare again at display precision and record any discrepancy. |
| Calories | Unavailable in the private projection. Preserve null. |
| Per-mile heart rate | Withheld. Keep the candidate disabled and preserve missing coverage. |

The local runner's source and enrollment remain outside source control. The source audit found machine-specific evidence layouts and a report that can include execution metadata. It relies on pre-existing private files for the credential, account proof, original and display evidence. The repository retains only the sanitized results and the synthetic replay regression.
