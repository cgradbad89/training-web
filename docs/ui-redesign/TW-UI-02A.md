# TW-UI-02A ordinary Apple/manual week

Owner authority is TW-03A-HANDOFF-01 rev 1 and the local-only UI-02A instruction. This increment uses the frozen prototype and acceptance register, the product handoff, the production plan’s UI-02A entry and the UI-01 evidence. Its direct base is independently reviewed UI-01 commit `e855adcb15515169e7b7e3c846dab10681d40a78`.

## Entry points and fixtures

- The Dashboard weekly activity cards link to Runs and Workouts for the same Monday-to-Sunday period. They share the existing effective activity selection. The calendar retains the current plan matcher and keeps an adjacent-week match in the recording’s own activity week.
- The same calendar events drive the Dashboard’s next day and exceptions. The fixture exercises two Sunday prescriptions, a missed Wednesday run, a no-plan week and the exact Workout Session route.
- The corrected Apple run opens by its canonical ID from both the Dashboard and its planned calendar preview. Its detail exercises the effective 5.00 miles, the recorded 4.75 miles and the explicit no-shoe assignment. It uses the existing plan-match result for the training contribution. A manual run appears once and remains navigable through a week-filtered Runs list. The weekly export uses the visible membership and selected period.
- The completed strength session opens the same recorded detail from the calendar and weekly Workouts list. The fixture verifies actual duration, the unavailable exercise log and modal Escape/close focus restoration. Withdrawn, excluded and out-of-week activities stay out of weekly results.
- Back restores the selected week. The fixture also checks the Runs filter, nested scroll position and the originating control or activity row. All fixtures use synthetic records and mocked service boundaries under inherited outbound network denial.

## Independent review remediation

The review of `495eaa3522fd336b2ff625d9b68cc2876136e4e8` identified premature Week Score display and lost focus when Dashboard plan controls loaded after Back navigation.

- Week Score distinguishes pending, failed, future and ready states. The score and its breakdown require successful workout, plan, override and settings reads and at least one calendar day in the week to have started. The same current-week and past-week score inputs still produce 73 and 44 in the fixtures. The original future fixture with a positive rolling baseline still computes 100 in the preserved scorer, and the Dashboard withholds the score.
- Returning from the Workout Session route restores the saved scroll position and originating control after plans load. When plan loading fails and the control is unavailable, focus returns to the week heading. The integration fixture renders both routes with synthetic service boundaries and exercises browser history.

## Local verification

- Passed the production and fixture TypeScript checks, repository lint with 96 existing warnings, strict lint for all changed code, and 251 focused checks across 25 files.
- Passed the offline webpack production build with local Geist responses, followed by 5,475 application tests with 96 existing gated skips and all 74 worker tests. The build and test workers inherited outbound network denial.
- Default Turbopack failed during Next.js font processing because its helper could not bind a local port in isolation. Rev 1 requires GitHub **Quality Gate / Validate production build** on the exact candidate when that delivery path is authorized.

## Release boundaries

Garmin remains closed. The increment uses the existing routes, matching, score, data providers and browser history. Durable exercise history, later UI packages, device-browser acceptance, exact GitHub Quality Gate and safe hosted acceptance remain outside this local handoff. The UI-01 delivery checkout remains separate.

To remove the full increment from a combined branch, revert the remediation commit and then the original UI-02A commit. The rollback consists of Git changes only.
