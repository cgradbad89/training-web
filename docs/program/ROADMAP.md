# Reconciled program roadmap

Writer: program coordinator. Reconcile before launch against fresh refs and evidence. Detailed milestones and completion criteria are owned by their goal specs, using IDs below; no duplicate backlog. Authorization applies only after John launches the designated goal.

| Priority | Item / outcome | Engineering | Operations / acceptance | Remaining action and dependency | Owner / authority |
|---|---|---|---|---|---|
| 1 | UI-01–12, approved UI finalization | Annual #192, Quality #190 and Health #187 merged; Plan redesign implemented | Web deployed per records; visual/device gaps | consume UI audit if found; check 320px enlarged text, Safari navigation, edits, accessible charts, freshness and all pages; see [UI goal](goals/TW-UI-FINAL.md) | TW-UI-FINAL routine fixes; John material visual decisions |
| 1 | HIS-01–04, safeguard and pilot readiness | GAR-HISTORY-02 #193 in review, head 610c435 | Awaiting owner decision | verify current #193, independent backup/automatic shoe safeguards, reconcile Dec 22 coverage, prepare December 12 | GAR-HISTORY-FINAL offline; John merge/live preparation |
| 2 | GAR-01–12, metric and integration review | #186–191 merged; core energy/load/drift implemented | rollout reported; later acceptance unresolved | measured coverage by kind, compatibility and regression; see [Garmin goal](goals/GAR-INTEGRATION-FINAL.md) | GAR-INTEGRATION-FINAL synthetic only |
| 2 | GAR-13 / GAR-METRICS-05C natural first automatic outdoor-run active kcal | #188/#189 merged, allowlist enabled per records | Awaiting natural evidence | separately authorized scoped read, confirm actual automatic v4 import; repaired record cannot qualify | Garmin + John exact read approval |
| 2 | GAR-14 / GAR-DRIFT-03 natural qualifying drift | #191 merged, publisher serving per GAR-DRIFT-02 report | Awaiting natural evidence | separately authorized read, qualified HR drift published and displayed | Garmin + John exact read approval |
| 2 | HIS-05–06, first historical trial | Proposed after safeguard review | Awaiting owner decision | separate exact live preparation/proof, destructive approval, result verification | History + John |
| 2 | HIS-07–12, remaining historical groups/continuity | Reconciliation evidence exists | Awaiting owner decision for live operations | six missing candidates, eight run groups including first, preserve non-run/exclusions; synthetic readiness and cross-app consistency; see [History goal](goals/GAR-HISTORY-FINAL.md) | History offline, later per-group authority |
| 3 | GAR-09 new measurements / GAR-05 additional activation | Proposed | Deferred | coverage/eligibility/cost evaluation only, John product decision before activation/feature | Garmin discovery, John |
| 3 | Physical-device and visual acceptance | Tested on selected synthetic cases per prior reports | Awaiting owner decision | actual iPhone Safari plus owner material visual acceptance when ready | John with UI workstream |

Evidence: [releases](RELEASES.md), [ownership](ENVIRONMENT.md), management handoff December 29 and historical/operational reports from task brief. PRD Section 2 marks Annual Insights as a local candidate, now superseded by #182/#185/#192 and the combined Web release evidence. PRD Section 7 describes GAR-DRIFT-01 as implemented for review and TW-QUALITY-03 as implemented. Merged PR evidence supersedes the stale engineering status; live behavior remains a separate field. TW-HEALTH-02's freshness/coverage limitation remains valid. Do not reopen completed changes or silently remove product requirements. No separate later completion report found in scoped locations; refresh before launch.

Use [UI](status/UI.md), [Garmin](status/GARMIN.md), [History](status/HISTORY.md) for branch-owned checkpoint records.
