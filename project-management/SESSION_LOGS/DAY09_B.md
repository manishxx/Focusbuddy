# Day 09 — Session B: Observation pipeline implementation

**Agents/models:** Principal Architect (main session, **Claude Opus 5**) + one implementer subagent
(`model: opus`, exact version unknown, D-002). The implementer ran twice: the build, then the
fix round after my rulings and probe findings. It hit the Opus 5-hour usage limit at the end of the
second run, during the real-Chrome re-runs; its code work was complete and intact, and I ran the
verification myself rather than starting a new agent.

## Output
- Pure core: `src/core/observation/{types,normalise,placeholder,exclude,observe,classify,index}.ts`,
  `src/core/exclusions/{paths,terms}.ts`, and `src/core/host.ts` — the single `www.`-stripping and
  host-normalising rule, now imported by both the pipeline and the Day 08 parser.
- Shell: `src/shell/observation/{gate,resolver,listeners}.ts`, `src/shell/adapters/{tabs,inject}.ts`,
  `src/shell/engine/deleteAllFlow.ts`, plus the engine, ports, router and SW wiring.
- Reducer: the `observation` branch, the `CloseSegment` effect, `current.reason`.
- Tests: `tests/unit/observation/*` (10 files), reducer/engine/inject/deleteAll suites, and
  `tests/e2e/observation.mjs` (AC-17, AC-18, AC-20, AC-21, invariant scans, deleteAll).

## The implementer raised 14 spec questions; 3 were real design faults
My v1.0 spec asked for something that cannot work: a segment was to be "closed" by re-appending it
with an `end`, but `segments.append` deliberately refuses an existing `[sessionId, seq]` (Day 06
review F7), so the `end` was silently lost. It also left `reason` out of `current`, which forced the
reducer to guess a reason for the closed segment and left `reason: "placeholder"` stuck on a segment
for its whole length. Both are fixed by D-031: an explicit `CloseSegment` effect, and `reason` in
`current` and in the same-context comparison. The third was the per-tab dedup losing a
window A → B → A switch. The other 11 were genuine ambiguities, now stated outright in v1.1.

## Four faults my own probing found, which the implementer's tests had ratified
1. **Hash-routed apps bypassed exclusion entirely.** `https://x.com/#/login` and
   `/#/search?q=depression` came back with a host and `excluded: false`. My spec never mentioned the
   fragment. Fixed: the fragment goes through the same path patterns and term list.
2. **`https://x.com//login` was not excluded** — the segment-boundary check saw `//login`. Repeated
   slashes and `/./` are collapsed before matching.
3. **Two host normalisers disagreed, and both mangled short hosts.** The pipeline's
   `www.www.x.com → www.x.com`, the Day 08 parser's `→ x.com`, and both `www.com → com`. An
   allowlisted host could therefore never match the observed one — Day 11 would have failed
   quietly. Fixed with one shared rule in `src/core/host.ts` that strips only while two labels remain.
4. **`/checkouts/<id>` was not excluded** — Shopify's real checkout path, the most common on the web.

Also removed `"convert to"` from the sensitive-term list: "convert to pdf" is an ordinary study
search and nothing about it is sensitive.

## Next action
Session C: independent review by a separate subagent (never the implementer), then the fixes,
the re-check, and the GitHub sync.
