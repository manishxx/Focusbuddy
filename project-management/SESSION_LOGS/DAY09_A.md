# Day 09 — Session A: Observation pipeline design

**Agents/models:** Principal Architect. Main session on **Claude Opus 5** (owner's `/model`, Day 08).

## Output
[docs/OBSERVATION_SPEC.md](../../docs/OBSERVATION_SPEC.md) v1.0 (D-030): principles, the six-listener
event set, the gate, coalescing and rate limiting, the pure pipeline's eight steps with types, the
exclusion data modules, segment handling in the reducer, incognito, the injection adapter and R7,
`data.deleteAll` steps 1–3 and 7, diag codes, the AC table, and an explicit "not this day" section
for the classifier and drift evaluator.

Also: ARCHITECTURE §5.2 step 8 and §4 step 6 rewritten; DATA_MODEL → **v1.4**; DECISION_LOG D-028 to D-030.

## Decisions
- **D-028 — nothing title-derived is persisted.** `current.obsKey`, a stored hash of
  (tab id, host, title), is removed along with its character rule. A title hash on disk is still
  title-derived: short titles are brute-forceable from a word list, and no salt helps when the salt
  sits beside the hash. The dedup key moves into the shell's memory and dies with the SW; the
  reducer's "same context" rule absorbs the one repeat an SW restart causes. DATA_MODEL invariant 1
  now bans derived values in words. This is a change to my own Day 03/07 design, found by reading it
  against the project's own privacy invariant rather than by a reviewer.
- **D-029 — the classifier boundary is explicit.** `classify` is injected into the reduce context.
  Day 09 ships steps 1–3 only and otherwise returns `UNCERTAIN`/`unclassified`, so Day 09 can never
  produce RELEVANT or LIKELY_IRRELEVANT and no intervention can fire from an unclassified page.
  Half-implementing steps 4–5 now was rejected.
- **AC-20 is proven by absent Chrome calls, not absent segments.** The gate returns before any API
  call, with at most one storage read per SW wake; paused and on-break sessions count as "off".
- **A rate-limited title flood defers its last event instead of dropping it**, so the UI can't be
  left showing a stale title.
- **`file:` URLs and IPv6 literals are host-less `internal`**: a local file is not a site and its
  path is private.
- **Exclusion lists err wide** (`paths.ts`, `terms.ts`): a false exclusion only means "don't record".

## Next action
Session B: implementation and tests, delegated to an implementer subagent with the spec as its contract.
