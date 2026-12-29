# Framework verification and reproduction

Run `python3 tools/program/verify.py` in the implementation checkout. It checks the five required skills, milestone IDs, dependency edges, cycles, scopes, checkpoint fields, local links, commands and basic sensitive patterns. It also evaluates 17 invented policy examples, then creates a disposable bare Git remote, branch and second local worktree to verify dirty, local committed, remote and main visibility. These are policy fixtures and structural checks, not actual autonomous execution or a production safety lock. Review manual policies separately.

Observed framework results: all five skill structures, 38 unique acyclic milestone IDs, local links and checkpoint fields passed. All 17 policy scenarios and disposable Git visibility checks passed. See the scenario utility for individual expected and actual results.

## Visual example

Open [visual.html](examples/visual.html) locally. The fabricated [fixture](examples/fixture.html) uses no application or remote assets. Chrome DevTools emulation with device scale factor 1, 960×700 for desktop and 320×700 for mobile, captured PNGs at 100% text in light mode. Repeat desktop baseline and compare exact bytes, then open fixture.html?changed at 320×700 to reproduce the clipped candidate. The report filters by viewport and disposition, supports zoom and full-size images, and identifies a high-severity finding for owner review. Full-size links resolve directly to local PNGs. The desktop baseline and candidate intentionally use the same independently confirmed identical image.

Browser evidence observed: both exact pixel sizes, repeated desktop byte-identical; three local PNGs captured; all/mobile/empty/review filter counts, zoom, asset loading and mobile single-column layout passed through Chromium DevTools. A first nested browser sandbox attempt failed to initialize; reran invented local HTML only with Chromium's internal sandbox disabled under inherited OS outbound-network denial and a disposable user-data directory. No authenticated browser used. Report contains light-mode evidence only; no physical Safari, real application or owner appearance acceptance implied.

## Application gate procedure

Use a new worktree with locked dependency install. Use a clean env and private temporary HOME/TMPDIR, synthetic Firebase project/key/auth domain, `TZ=America/New_York`, Node 24 and OS-level outbound-network denial inherited by workers. Permit localhost for fixture-only traffic. The existing prior-release validation used local bundled Next Geist fonts through a loopback-only mock with no external font fetch; keep build fixtures outside source and verify the ordinary default build in GitHub CI. Use four or five Vitest workers with a 30s timeout if supported by current harness. Execute the repository scripts and post-build suite per CLAUDE. Pinned D27 runtime check runs in approved local Docker context, linux/amd64, with offline read-only containers. The two import probes are separate from Vitest.

Actual gate results and exact review revision are in the TW-AUTO-01 delivery report/checkpoint. Structural checks do not replace application validation. Native fresh-session skill discovery and actual downstream Goal execution remain unobserved.

## Observed checks on TW-AUTO-01

- Locked dependency install: offline npm cache, Node v24.19.0, 1,132 packages installed. No new dependencies.
- Inherited OS sandbox connection test to RFC 5737 documentation-only destination returned EPERM.
- `npm run validate`: PASS. Typecheck passed; lint 92 warnings, zero errors within the existing allowance. Vitest 7,346 passed, 171 skipped, zero failed; 490 passing files, 27 skipped files (517 total). Garmin worker 111 passed, zero skipped/failed. Next 16.3.2 production build compiled, typechecked and generated routes; local bundled-font fixture only.
- `node tools/garmin-hosted/check-d27-runtime.mjs`: PASS in colima-garmin-qual-local, pinned v24.24.0 linux/amd64, publisher and worker each syntax checked and three imports verified, Firebase client unavailable, container networking disabled and local disposable image removed by existing tool.
- Application test count matches CLAUDE baseline exactly. No PRD or CLAUDE app/test count update required.

## Individual workflow scenario results

| Scenario | Expected | Actual |
|---|---|---|
| Fresh approved milestone | Select authorized milestone | PASS, selected |
| Interrupted work | Resume checkpoint | PASS, resume |
| Completed milestone | Skip | PASS, skip |
| Blocked with independent work | Continue independent work | PASS, continue |
| All blocked | Consolidate blockers | PASS, hold |
| Three consecutive gate failures | Hold gate, continue independent work | PASS, hold |
| Unexpected branch advancement | Reconcile branch and ownership | PASS, reconcile |
| Shared-file conflict | Reconcile before edits | PASS, reconcile |
| Missing owner approval | Consolidate blockers | PASS, hold |
| Unauthorized production | Hold production | PASS, hold |
| Missing natural evidence | Await natural evidence, continue independent work | PASS, hold evidence only |
| Historical group approval mismatch | Hold other group | PASS, hold |
| Skipped tests | Report skipped | PASS, skipped |
| Deployed without behavior evidence | Await evidence | PASS, await |
| Explicit workstream handoff | Resume checkpoint | PASS, resume |
| Unconfirmed handoff | Reconcile ownership | PASS, hold |
| Exact authorized group | Select approved work | PASS, select |

Git fixture independently confirmed local dirty checkpoint stayed invisible on the other worktree and remote ref; committed checkpoint visible at local branch ref but not remote; after push/fetch remote checkpoint visible while main stayed unchanged.

- Required post-build `npm test`: PASS, 7,346 passed, 171 skipped, zero failed, 517 files. Matches pre-build count. Opt-in suites remained skipped as documented by test harness. No real data tests were enabled.
