# TW-UI-03A Plans, Calendar, Goals, Workout Session and Races

Local candidate stacked on independently reviewed UI-02C `a45313cdfb0fb4a9753146d6faea64bb98ee5cb3`. The controlling sources are TW-03A-HANDOFF-01 rev 1, the 03A product and production handoffs, and the immutable acceptance register. Frozen HTML SHA-256 `72ad9cc98ef0f3032c8b021337333ece78afc24b71b3949b7de3c150c5468121`. Register SHA-256 `b67e50ec9f58cd06346a04e20312ae0d4b20ec73e19c282c5c65ea7efc574c43`.

## Local review evidence

| Scope | Behavior and synthetic evidence |
|---|---|
| Plans, PN01–PN09 | Running and workout plans retain their selector and active, draft and completed groups. Tiles show type, start date and selected state. The calendar opens the exact plan and its running-plan week, then returns to the originating day and focused control. Existing draft guard, lifecycle, editing, copy/export and writer paths remain in place. |
| Calendar, CL01–CL04 and FIN07 | Week, month and day detail use a single display projection of existing effective workouts, planned slots and recorded race dates. Filters apply to all three. Planned-run matching, recorded workout associations and their original dates use existing logic. An associated recording stays with its planned row. An ambiguous additional workout link is withheld. A same-date Apple recording, manual activity, multiple sessions and a race exercise the projection. Tests cover full, partial, missed, pending, upcoming and additional rows and the no-plan calendar. |
| Calendar navigation, FA02 and FIN07 | Calendar links use canonical run and race IDs. Workout links carry the existing route indices and exact entry ID. A linked entry stays exact after reordering within the day. A removed entry produces the unavailable view. Older positional links keep their existing behavior. Browser-like Back restores the calendar tab, week or month, category, selected day, inner scroll and focused originating row, including a delayed input case. A filtered-out or missing row falls back to the day close control or calendar heading. |
| Goals, GL01–GL06 | Existing running goals use the same effective run selection and calculation. The synthetic Plans test verifies correction, exclusion and cross-training separation at the Goals entry point. New goal types, archive coverage policy and race-goal methods require separate work. |
| Workout Session, PN06/PN07 and FA05 | Existing exercise order, prescriptions and session completion remain in place. Follow-along labels session-only set fields and reports a failed save while leaving the entries on screen. Sets, reps, weights and notes beyond existing records have no durable execution history. A verification test preserves the existing manual completion write and runs against a synthetic plan. |
| Races, RC01–RC08 | The calendar projects existing race dates onto their local civil dates. Race markers open and focus the exact existing race card after data loads. Existing date, goal, result, linking and confirmation paths remain in the Races surface. |

## Verification

- Production and synthetic fixture TypeScript passed. Repository lint reported 95 existing warnings and zero errors. Strict lint passed for the touched calendar components and helpers.
- All 163 focused checks passed. The full application run passed 5,507 tests with 96 existing gated skips, and all 74 synthetic worker tests passed.
- The exact credential-free webpack production build passed using offline Geist assets. The build and test workers inherited outbound network denial. Local Turbopack could not bind its font helper port under that isolation. The standard Turbopack build remains required through the GitHub Quality Gate.

## Review boundaries and rollback

This increment covers dependency-ready presentation and leaves durable execution, new association storage, new goal/race formulas, contested historical counting, provider capabilities and Garmin activation gated. The earlier worktrees were preserved. Hosted GitHub and preview verification, visual comparison with production on device, and release acceptance are pending. Revert this single UI-03A commit to return to the reviewed UI-02C state.
