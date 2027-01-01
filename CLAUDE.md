# CLAUDE.md — Training Web Dashboard

## Workflow Rules

- **Branch / delivery**: `main` is protected. Start each implementation task from an up-to-date `origin/main` and create a short-lived task branch before making changes. Never push directly to `main`, force-push to `main`, or attempt to bypass branch protection or required checks. Task prompts that say "work directly on main" or "push to main" do not override this: `main` accepts changes only through a PR with its 2 required status checks, and a direct push is rejected (`GH006`). After local validation passes, stage only the explicit intended files, commit and push the task branch, open a PR targeting `main`, wait for all required GitHub checks, and merge only after they pass. If a required check fails because of the task, fix it on the same branch, rerun the applicable local validation, push the correction, and wait for checks again; never merge a knowingly broken PR. After a successful merge, synchronize local `main` with `origin/main`, verify remote `main` contains the intended implementation, and verify no tracked or staged task changes remain. Preserve unrelated local and untracked files throughout.
- **Build**: Run `npm run build` after all changes. On failure, fix and retry. Stop after 3 consecutive failures — output the full error log and make no further changes. If a typecheck reports duplicate identifiers from numbered `.next/types/* 2.ts`-style copies, remove only the numbered copies (or clear `.next`) and prevent the Desktop cloud-sync client from syncing `.next`; these are external file-conflict artifacts, never source files. If dev or build fails with `Cannot find module '@tailwindcss/postcss'`, that is the local `.next` symlink pointing outside the repository; rerun with `NODE_PATH=<repo>/node_modules` (CI is unaffected).
- **One-time owner recovery exception (2026-11-08, `codex/hybrid-confidence-parity` only)**: After three environment-only `EPERM` local build failures, the owner explicitly prohibits another local production build or localhost probe and authorizes commit/push after focused/full tests, typecheck and `lint:ci` pass. GitHub Actions **Validate production build**, Vercel and all required checks must actually execute and pass before merge. A skipped local build is not a successful build. This does not change the standing build/commit rules for other tasks. Details: `docs/hybrid-performance-model-v1.1.md` §9.
- **One-time owner recovery exception (2026-11-11, `codex/prediction-timestamp-parity` only)**: Following two local Turbopack port-binding `EPERM` failures, the owner prohibits another local build or localhost probe and authorizes commit/push after focused/full tests, project typecheck and `lint:ci` pass. GitHub Actions **Validate production build**, Vercel and all required checks must execute and pass before merge. A skipped local build is not a passed build. This exception does not apply to other tasks.
- **One-time owner recovery exception (2026-12-10, `codex/garmin-p08b` only)**: The previous local default Turbopack builds hit environment-only port-binding EPERM. Skip another default local attempt and run `npm run build -- --webpack`, the isolated Node 22 full and focused suites, applicable Node 24 decoder tests, typecheck, lint and diff checks. Require the normal default production build in GitHub CI and the required Vercel check before protected-main merge.
- **One-time D25A build exception (2026-12-21, PR #152 only)**: John authorizes commit and push after all other local gates pass if the standard local production build fails solely because the isolated environment cannot fetch Geist and Geist Mono from Google Fonts. The standard GitHub Actions and Vercel Preview builds must run and pass on the corrected candidate before merge.
- **Test**: Run `npm test` after a passing build (`vitest run`, 8,563 tests across 557 files — 8,379 passed, 184 skipped, 0 failed in the isolated TW-PRODUCTION-SUCCESSOR-ACCEPTANCE-FIXES-01 Node 24 run with four workers. Opt-in Firestore emulator suites run separately under endpoint isolation). The suite is fully timezone-clean at US-Eastern. `bestEffortExtraction.test.ts` fails at other offsets and `paceTrends`/`personalRecords` fail at UTC-11. Trust a fresh `vitest run` over these counts and update this line when they drift. Check `git worktree list` for stray `.claude/worktrees/*` checkouts that can inflate the count.
- **Commit**: Stage files by explicit path (`git add PRD.md src/...`). Never use `git add -A` or `git add .`. Commit and push the task branch only after build + tests pass.
- **No broken commits**: Do not commit if `npm run build` or `npm test` fail.

## Garmin fixture verification

P06a summaries and P06b detailed readers use invented data. Run application tests, including baseline and post-build suites, with synthetic Firebase configuration and OS-level outbound-network isolation inherited by test workers. Existing integration tests can initialize a Firestore listener. The P06b normalized reader has only an injected fixture loader and no ordinary production caller. December 1, 2026 delivery authorization covers protected-main delivery and associated deployments of the disabled foundations; live Garmin integration and production data operations remain unauthorized. Keep the direct-Garmin summary guard until a separately authorized package establishes safe publication and compatibility. [Reader contract](docs/garmin/GARMIN_DATA_CONTRACTS.md#p06b-fixture-reader). P08a adds a disabled Node-only acquisition client and synthetic discovery/receipt adapters. Use the same fixture verification boundary for P08a. [Acquisition contract](docs/garmin/GARMIN_DATA_CONTRACTS.md#p08a-private-acquisition-contracts). P08b SDK installation is an explicit local-only step using the pinned standalone package. The default application and hosted checks neither install nor run it. [Local decoder verification](docs/garmin/GARMIN_VALIDATION_PLAN.md#p08b-synthetic-verification)

### D27 hosted runtime imports

After `npm ci`, run `node tools/garmin-hosted/check-d27-runtime.mjs` from the repository root with Docker running and linux/amd64 support. For the local Garmin Colima profile, prefix the command with `DOCKER_CONTEXT=colima-garmin-qual-local`. Quality Gate runs the same command after `npm run validate` in **Validate production build** on pull requests to main and pushes to main.

The host uses the repository’s TypeScript parser to collect tracked sources. Preparing the disposable image requires access to the pinned Node base and npm registry or a populated build cache. Only the hosted production lock is installed. The publisher and worker checks run separately as `node` with networking disabled and a read-only filesystem. Each checks the entrypoint’s syntax, verifies the Firebase client cannot resolve, and imports shared detail and role-specific modules through the shipped bootstrap. These two checks are separate from Vitest. They do not start services, install the standalone FIT SDK, decode data or verify live behavior.

## Firestore Security Rules — Console Is Authoritative

Firebase Console is the production source of truth for Firestore security rules. The repository `firestore.rules` file is a non-authoritative historical/reference snapshot and may be stale; it must never be used to infer deployed production permissions.

Only the product owner changes production Firestore rules, manually in Firebase Console. Agents must never run `firebase deploy`, `firebase deploy --only firestore:rules`, or any other command that changes Firebase rules or indexes.

If a code change needs a rule update, inspect the current owner-supplied Console rules, report the exact required Console snippet, explain where it belongs and why, and do not apply or deploy it.

**NOT APPLIED — PRODUCT OWNER MUST MAKE THIS CHANGE MANUALLY IN FIREBASE CONSOLE.**

## Local Development

- Local development uses the Firebase Local Emulator Suite. Remove hosting markers before starting Next dev.
- Run `npm run dev:emulators` in one terminal, and `npm run dev` in another.
- Next development always connects Auth and Firestore to the emulators. `NEXT_PUBLIC_USE_PROD_FIRESTORE` no longer enables live access. For local Admin, select a matching demo project, synthetic account and loopback emulator hosts. See [development compatibility](docs/preview-isolation.md#development-compatibility).
- TW-INFRA-02 requires matching production build and runtime identity for hosted services. Preview and unclassified builds deny service access. See [Preview isolation](docs/preview-isolation.md).
- To refresh emulator data from production: `npm run snapshot:export` (reads prod, ~few seconds), then with emulators running, `npm run snapshot:import` (writes to emulator only, safe).

## PRD Maintenance

After every session, update `PRD.md` if any of the following changed:

- New route or page added → Section 2 (Page Inventory)
- New or modified Firestore collection or subcollection → Section 3 (Data Model)
- Domain invariant or calculation changed → Section 4 or 5
- Backlog item completed or discovered → Section 7 (Feature Backlog)
- New sharp edge or gotcha found → Section 6 (Known Sharp Edges)
- New external service or env var added → Section 8

Do **not** update PRD.md for bug fixes or UI-only changes unless they affect architecture.
Commit PRD.md in the same commit as the feature work.

## Required Output Report

End every session with this exact format:

```
Files modified:   [path — one-line reason each]
Files created:    [path — one-line reason each]
Tests:            [new count] new / [total] total
Build:            PASSED or FAILED (paste error if failed)
PR:               [#number / not created]
GitHub checks:    [passed / failed / pending — details]
Delivery:         merged to main — yes / no
Final main SHA:   [SHA / unavailable]
PRD.md updated:   yes — [sections changed] / no — [reason]
Unverifiable:     [items that can't be confirmed from code alone, or "none"]
Deferred:         [anything not completed, or "none"]
```

## Key Constraints

| Item | Value |
|---|---|
| Training Web authorization | Single owner only: normalized `folstromjohn@gmail.com` with verified Firebase email; authentication alone is insufficient |
| Firebase project | malignant-metro |
| Vercel project ID | prj_4SL79DFdWu56fzRrLSzxCQeA8fRd |
| Vercel team ID | team_tsBCiUJBISkxn8eXQuT6EXkx |
| Production URL | https://training-web-rho.vercel.app |
| Local repo | /Users/johnfolstrom/Desktop/Apps/training-web |
| iOS sync repo | cgradbad89/MEA.git — do not modify from this repo |
| Firestore rules | Firebase Console is authoritative; only the product owner may change production rules manually. Agents may inspect/report Console rules but never edit or deploy them. |
| AI Coach credentials | Deployments use Vercel OIDC for AI Gateway; `AI_GATEWAY_API_KEY` is the optional server-only static-key alternative for local/CI use. |

## Architecture Quick Reference

```
src/
  app/
    (app)/          # Auth-guarded routes (dashboard, runs, plans, health, etc.)
    api/coach/      # Server-side Vercel AI SDK / AI Gateway route
    login/          # Public login page
  components/       # Shared UI components + layout/
  hooks/            # useAuth, useActivities, useUnsavedChanges
  lib/              # firebase.ts, auth.ts, firestore.ts, firebaseAdmin.ts, seedData.ts
  services/         # All Firestore read/write (one file per collection)
  types/            # TypeScript interfaces mirroring Firestore documents
  utils/            # Domain logic: metrics, pace, dates, trainingLoad, riegelFit, etc.
    __tests__/      # Vitest tests (historical 2026-11-28 suite: 4,626 tests across 320 files)
```

**See also**: `PRD.md` — full domain reference (data model, invariants, calculations, backlog, services).
