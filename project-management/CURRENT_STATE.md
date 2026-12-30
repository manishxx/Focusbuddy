# Current state

| Field | Value |
|---|---|
| Current development day | **15 complete** (gentle alerts: the policy engine, the notification, and the first interruption this product has ever delivered) |
| Current session | Day 15 complete, merged and pushed. Next: Day 16 Session A |
| Current task | None. Day 16 next: the Strict in-page overlay (content script, escape, countdown, fallback), plus B-014 — the hourly cap and the user's mute surviving `session.start`, which needs a persisted cross-session field and so an architect's data-model sign-off |
| Last completed task | D15-C3: the two notification faults found by clicking the buttons in a browser — the inert second button removed (D-078) and a check-in that stopped being answerable after a worker restart (D-079) |
| Verified completed features | F-000 PRD: `DONE`. F-026 architecture: `DONE`. F-029 UX: `DONE`. F-030 scaffold/CI: `DONE`. F-031 storage: `REVIEWED`. F-001 session lifecycle: `REVIEWED`. F-002 task parser: `REVIEWED` (AC-01 passes in unit tests and real Chrome; UI pending Day 13). F-002 task parser: `REVIEWED`. F-003 activity monitor: `REVIEWED` (classifier Day 11, attention Day 10, AC-21 'on' half needs M23). F-005 exclusions: `REVIEWED` for the Day 09 part. F-021 Android: desk note done, gate Day 22 |
| Pending tasks | Day 16 list in [TASK_BOARD.md](TASK_BOARD.md). Carried: B-014 (D-081), the pause half of the mute bug, the deliberate removal of the dead `currentCheckIn()` machinery (D-083), `min-height` parsing (D-057), `session.start`'s `replace` option (D-056) |
| Known blockers | None for Day 15. Owner items: Chrome for Testing 120 approval (M22, still withheld — ~150 MB from Google, and "you are in charge" is not approval for a download); M20/M21/**M23**, M25 and **M26**; **new Day 15 owner checks: the `Alt+Shift+M` shortcut, a real notification-button click, and a real OS Focus/DND suppression**; Android device (OQ-5) |
| Last test results | Day 15, all run by the architect: `npm run ci` **exit 0** (77 files, **2,290 tests**, 98.95 % lines, both secret scans, both manifest checks). `e2e:alerts` **81/81, 0 failures, 4 named skips, exit 0, twice** — including a real worker kill inside the persist-to-deliver window and the first clicks these notification buttons have had in a browser. `e2e:study` 64/64; `e2e:session` 45/45; `e2e:observation` 39/39; `e2e:attention` 28/28; `e2e:smoke` clean. **Negative controls the architect ran himself:** reverting the survivor settle makes his own probe deliver a second check-in instead of answering `cooldown` (the S1, reproduced); restoring the second notification button fails three unit tests. Earlier runs of the alerts suite failed and are recorded rather than hidden — 80/81 twice, because the suite asserted a contract D-079 had deliberately changed, and then an abort at 72/81 from a harness bug of the architect's own (a Tab object passed where an id was wanted) |
| Current Git branch | `feat/day-15-alerts` (Day 14 work came from `feat/day-14-integration`) |
| Last successful commit | `e4c1900` Merge Day 14: integration review and the scripted study session (feature commit `e21765f`) |
| Previous note | Day 07 commit, the commit that last changed this file (`git log -1 -- project-management/CURRENT_STATE.md`) |
| GitHub sync status | `main` and `feat/day-15-alerts` pushed to `origin`, confirmed with `git ls-remote` (`main` at `07d4a34`). GitHub Actions on `main`: **run #14 on 07d4a34 success**, checked through the REST API (runs #12 and #13 also success). `gh` is still not installed |
| Required next action | Day 16 (the Strict in-page overlay), and with it the two Day 15 carry-overs that need a data-model decision. The owner has asked the programme to keep running without waiting for a `continue` between days |

## Environment facts (checked 2026-11-14/15)
- Node v26.0.0 locally (CI: Node 24), npm 11.12.1, git 2.39.5. Project toolchain: ADR-0007. `gh` CLI is **not** installed, so pushes are verified with `git ls-remote`.
- Google Chrome 157.0.8103.79 (was .51 on Day 02–05). `puppeteer-core` 25.16.0 (project; the Day 02 spike harness has 25.17.0) `enableExtensions` loads unpacked extensions into it (headless, temporary profile).
- SSH auth to GitHub works. Remote: `git@github.com:manishxx/Focusbuddy.git`.
- Android Studio, SDK platform-tools (`adb`) and a bundled JBR are present. No standalone Java.
- Main session model: Claude Opus 5 since Day 08 (owner's `/model`); Fable 5.2 on Day 07 Session C; Opus 5.5 before that.
- Google Chrome 159.0.8154.113 locally as of 2026-12-24 (was 157 on Days 02–09).
- Day 09 spanned 2026-11-22 to 2026-12-24: a subagent usage limit paused it, and the owner resumed later.
- Subagents available as `opus` / `sonnet` / `haiku` / `fable` families. Exact versions can't be pinned (D-002).
- No paid services (D-003).
