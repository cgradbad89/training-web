# Proposed P06a fixture-only implementation prompt

**Draft for separate owner authorization.** Begin only after the owner explicitly authorizes P06a and the local fixture-only environment. Phase 3B-1 design approval is recorded in the [decision log](GARMIN_DECISION_LOG.md#phase-3b-1-owner-approval). It leaves applicable evidence, security, licensing and activation gates in place.

## Recommended execution

| Setting | Recommendation or boundary |
| --- | --- |
| Execution environment | Codex in a clean, isolated local Training Web checkout based on verified GitHub `main`. Use synthetic fixtures and existing local tooling. Preserve the owner's working branch and local files. |
| Model and reasoning | GPT-6.2 Sol at high reasoning effort, or the available Codex coding model with comparable reasoning if it is unavailable. |
| Session | New session. Bring the reconciled documentation, the owner's explicit P06a authorization and any applicable delivery constraints. |
| Work classification | Implementation and validation limited to P06a. Update related documentation only if repository policy requires it. |
| Production access | No production reads or writes, production credentials, remote app endpoints or external processing of Garmin data. |
| Execution and delivery limitations | Use synthetic records and mocked or local-only test boundaries. No runtime/provider network calls, deployment or CI configuration changes. Branch push, PR creation and merge require separate delivery authorization where they trigger preview or production deployments. |

## Objective and references

Implement additive provider-neutral workout types and compatible summary projections through the existing summary entry points. Read applicable `AGENTS.md`, `CLAUDE.md`, `PROMPT_RULES.md`, the Garmin initiative in `PRD.md` and the approved Garmin documents. Verify the current branch, paths and repository commands before changing code. Review existing workout types, the current converters and their consumers in `src/types/healthWorkout.ts`, `src/utils/workoutModelSummary.ts` and `src/services/healthWorkouts.ts`.

Use the [P06a entry criteria](GARMIN_IMPLEMENTATION_PLAN.md#p06a-entry-criteria), [workout dictionary](GARMIN_DATA_CONTRACTS.md#workout-dictionary) and [validation plan](GARMIN_VALIDATION_PLAN.md#contract-to-test-traceability). Keep implementation within R02 and apply the relevant identity, legacy compatibility and provenance invariants from the approved design.

## Implementation boundary

- Preserve existing native and manual IDs, provenance, edit permissions and compatibility defaults. Represent untagged legacy provenance as established by the existing contract. Preserve explicit null associations, notes, exclusions and overrides.
- Add optional provider-neutral summary fields only where needed. Represent provenance and measurement availability explicitly. Distinguish measured zero, unavailable values and unsupported channels. Keep missing Garmin fields from falling through to fabricated Apple source labels, zero measurements or invented native timestamps.
- Exercise the provisional clock and distance rules with invented inputs. Use validated timer seconds for compatibility duration, explicit start plus elapsed for end and recorded device meters for distance. Convert miles using 1,609.344 m/mi. Suppress dependent values when the required inputs are missing or invalid. Preserve existing analytical formulas and deferred energy semantics.
- Keep detail readers in P06b. Exclude Garmin API calls or credentials, FIT archive processing, live storage adapters, shared workout publication or writes, broad cache integration, MEA and other native changes, production access, new analytical methods, daily ring activation, new UI, infrastructure, historical migration, scheduling and Garmin-derived Coach processing.

## Acceptance and handoff

1. Add synthetic compatibility fixtures through the affected normal summary readers for untagged legacy Apple, manual, explicitly sourced records, missing versus measured zero, timer versus elapsed, recorded distance versus unavailable distance, and unchanged IDs and associations. Cover ineligible input and disabled/default legacy behavior. Apply the summary-only portions of T01 and T05.
2. Run focused tests and the relevant type-check, lint and repository-required validation commands in an authorized local-only environment. Verify the diff contains only P06a scope. If a required command cannot be run safely within the authorized environment, record the exact blocker and the unrun check.
3. Report the verified reference SHA, files changed, commands and outcomes, backward-compatible behavior, remaining assumptions and deferred follow-up. Fixture results leave applicable real-data, device, runtime and release gates open. Obtain separate authorization before P06b or any delivery that triggers a deployment.
