# AGENTS.md — rules for every agent working on Focus Buddy

## Source of truth
The repository files are the source of truth, not chat history. Before working, read
`project-management/CURRENT_STATE.md`, then only the files your task needs.

## Model tiers (as actually available in this environment)
The Claude Code Agent tool can pick only the model *families* `opus`, `sonnet`,
`haiku` and `fable`. It cannot pin exact versions. Mapping used:

| Tier | Role | How it runs here |
|---|---|---|
| 1 | Principal Architect / orchestrator | Main session. Claude Opus 5.5 through Day 07 Session B; **Claude Fable 5.2 from Day 07 Session C**, after the owner changed the session model with `/model` on 2026-11-16 |
| 2 | Implementer / independent reviewer | Subagent, `model: opus` (exact version unknown; may equal Tier 1 cost) |
| 3 | Routine files, docs, formatting | Subagent, `model: sonnet`, or the orchestrator when delegating would cost more context than it saves |

Logs record the model *requested* and say "exact version unknown" where that's the case.
Never claim that a specific version ran unless the tooling reports it.

## Rules
1. Bounded tasks: every delegated task gets its files, interfaces and acceptance criteria.
2. The reviewer is never the implementer. Reviewers read the code and evidence, and don't take the implementer's word for it.
3. No invented test results, reviews, costs or pushes. Unknown means "unknown".
4. Two agents never edit the same file at the same time.
5. Approval gates (architecture, data model, permissions/privacy, AI boundary, major refactors, security, release) need the architect's sign-off, recorded in `docs/DECISIONS/`.
6. Statuses: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, `IMPLEMENTED`, `TESTED`, `REVIEWED`, `DONE`. `DONE` needs passing tests and the required review.
7. Conventional Commits. Never force-push or rewrite history. Never push broken code to `main`.
8. No new paid services or API usage without the owner's explicit approval (standing decision D-003).
9. Privacy: no keylogging, no page content, no covert monitoring, no secrets in the bundle.

## Formatting while others are working
`npm run format` is `prettier --write .` — a repo-wide **writer**. While any other agent is
editing the tree, it can rewrite a file mid-edit, which is rule 4's collision by another
route. So:

- While parallel work is in flight, format **only your own files**: `npx prettier --write <paths>`.
- `npm run format` is for a tree nobody else is in.
- `npm run format:check` and `npm run ci` stay repo-wide: a gate should see everything.

This rule exists because the architect broke it repeatedly before an implementer pointed it
out (D-089).

## Staging while others are working

`git add -A` is the same fault on the commit side, and the architect committed another agent's
half-finished `tests/e2e/overlay.mjs` with it on Day 17 (D-125). While parallel work is in flight:

- stage **only your own paths**: `git add <paths>`, never `-A` or `.`;
- before committing, run `git status --short` and account for **every** line of it — a modified
  file you did not touch is somebody else's work in progress, not something to sweep up;
- `git add -A` is for a tree nobody else is in.

A commit is a claim about its own contents. One that says `docs(...)` and carries a partially
retargeted test suite is a false claim, even when nothing is lost and the branch tip ends up
correct.

The same applies to the type prefix, which describes **the diff and not the reason for it**. The
architect also shipped `789e9f3 docs(day17): …` carrying the whole audio feature — `src/core/audio/*`,
`src/offscreen/*`, the sound adapter and five unit suites (D-133). Both faults came from the same
habit: batching a day's records and its code into whichever commit was open, then naming the commit
after the thinking rather than the contents. Commit the code as `feat`/`fix`, the records as `docs`,
and if one commit must carry both, name it for the code.

## Which acceptance suites a change invalidates

`npm run ci` does not run the `e2e:*` suites. So before merging a change that touches state
**shared across sessions** — the hourly carry, cooldowns, caps, stored records, preferences —
run **every** e2e suite, not only the one for the feature you built. Day 16 added `carriedPolicy`
and ran `e2e:overlay` six times; `e2e:alerts`, the suite about caps and cooldowns, was never run
and was red from that commit onward (D-126). Nothing false was claimed, and that is the point:
the hole was in what went unsaid.

Where a suite is not run, the day's record names it as not run. "Green" unqualified means every
gate, and nothing else may be called green.
