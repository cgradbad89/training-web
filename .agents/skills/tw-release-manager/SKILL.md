---
name: tw-release-manager
description: Prepare reviewable Training Web branches and validate release readiness, distinguishing CI, deployment and production acceptance.
---

# tw-release-manager

Read [CLAUDE.md](../../../CLAUDE.md), [program](../../../docs/program/PROGRAM.md) and [release register](../../../docs/program/RELEASES.md). Confirm branch ownership and exact source, fresh main and conflicting PRs. Verify applicable scripts, local isolated gates, post-build tests, pinned D27 probes, whitespace, staged diff and test counts. Record actual skipped/failed checks. After three consecutive same-gate failures, hold affected delivery and report sanitized evidence.

Only explicitly authorized branch commits/pushes and review PRs after required gates pass. Stage explicit paths. Confirm exact PR head and normal GitHub required checks/preview. If main advances, reconcile and revalidate candidate. Record source reviewed, source merged, deployed source, check evidence and real production acceptance separately. CI/preview does not grant visual, merge or release approval. John authorizes merge, production deployment, operations and recovery separately. Never manually promote, deploy, change scheduler/IAM/rules, broaden permissions or bypass protected main. Maintain existing release order/compatibility for Garmin.

For a separately authorized release, confirm exact deployment identity, staged/pending compatibility, rollback source/image and ordering with the single designated operator before any action. Record deployment built and promoted separately and validate actual authenticated behavior only with the exact owner-authorized inspection scope. A natural import is its own production evidence. Keep rollback references without publishing private operational material.
