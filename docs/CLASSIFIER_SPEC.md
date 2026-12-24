# Relevance classifier specification — v1.0 (Day 11)

Implements ARCHITECTURE §5.3 steps 4–10 and FR-C1 to FR-C7. Steps 1–3 already exist as Day 09's
`classifyPreliminary`, which this replaces wholesale.

## 1. Principles

1. **A wrong RELEVANT is worse than an UNCERTAIN.** Calling a distraction on-task makes the product
   silently useless: the user drifts and nothing says anything. Calling an on-task page UNCERTAIN
   costs nothing, because UNCERTAIN never starts drift (D-004) and never fires an intervention.
   Every judgement call in this spec resolves that way.
2. **A wrong LIKELY_IRRELEVANT is worse than a wrong UNCERTAIN too**, in the other direction: it
   interrupts someone who was working. So LIKELY_IRRELEVANT needs a positive reason — a distraction
   rule or a non-allowed host — never the mere absence of evidence on an allowed host.
3. **The title is read in memory and never leaves it.** The classifier is the last consumer of
   `Observation.volatile`; nothing it returns is derived from the title beyond an enum `class` and
   an enum `reason` (D-028, DATA_MODEL invariant 1).
4. **Pure and total.** No `chrome`, no DOM, no clock, no I/O, no throw. Same inputs, same output.
5. **Nothing new is stored.** The vocabulary and the mixed-use map are derived from `SessionConfig`
   at every service-worker wake, never persisted, so there is no schema change and no migration —
   the Day 10 lesson (D-036 M4) applied before it bites.

## 2. Inputs

```ts
classify(obs: Observation, session: ActiveSession, topic: TopicContext): Classification
```

`TopicContext` is derived, memoised per SW evaluation, and a pure function of `SessionConfig`:

```ts
type TopicContext = {
  /** Stemmed tokens from taskLabel, objective, nextStep and keywords, plus any matched packs. */
  vocabulary: ReadonlySet<string>;
  /** Multi-word keyword phrases, stemmed token arrays, matched as consecutive runs. */
  phrases: readonly (readonly string[])[];
  /** Per allowed host, from the parser dictionary (`mixedUseFor`). */
  mixedUse: Readonly<Record<string, boolean>>;
};
```

`buildTopicContext(config)` lives in `src/core/classify/topic.ts`. The reducer's `classify` port
keeps its current two-argument shape: the shell closes over the `TopicContext` it built, so
`ReduceContext` and every existing call site are unchanged.

## 3. The steps

Evaluated in order; the first that matches wins. Steps 1–3 keep Day 09's behaviour exactly.

| Step | Rule | Result | `reason` |
|---|---|---|---|
| 1 | `flags.excluded` | EXCLUDED | `excluded` |
| 2 | `flags.internal` | EXCLUDED | `internal` |
| 2a | `flags.ephemeral` (private window) | UNCERTAIN | `ephemeral` |
| 3 | `flags.placeholder`, **or no title available at all** | UNCERTAIN | `placeholder` |
| 4 | A session override whose host equals the observed host and whose `titleSubstring`, if present, occurs in the title (case-insensitive, no regex) | RELEVANT | `override` |
| 5 | Allowed host, **not** mixed-use | RELEVANT | `allowed_host` |
| 6 | Vocabulary or phrase match in the title, on any host | RELEVANT | `keyword` |
| 7 | A distraction rule matches: an entertainment phrase in the title, or a known distraction host | LIKELY_IRRELEVANT | `distraction_rule` |
| 8 | Allowed **mixed-use** host, nothing above matched | UNCERTAIN | `mixed_use_no_match` |
| 9 | Non-allowed host, nothing above matched | LIKELY_IRRELEVANT (low confidence) | `not_allowed_no_match` |
| 10 | Optional AI for step 8's UNCERTAIN | **not in V1** | `ai` |

Order notes, each of which is a decision and not an accident:
- **Exclusion beats an override** (principle 3 of OBSERVATION_SPEC; the UI says so). Steps 1–2 are
  before step 4 for that reason.
- **Step 5 before step 6**: a non-mixed allowed host is relevant whatever its title says, so a
  distraction phrase in the title of an allowed research site cannot make it irrelevant (AC-22).
- **Step 6 before step 7**: a vocabulary hit beats a distraction phrase, so a task about football
  is not nudged off a football page. This is what makes the rules usable for *any* subject.
- **Step 7 before step 9**: a distraction host gets the specific reason, not the generic one.

## 4. Confidence (FR-C1)

`Classification` gains `confidence: "high" | "low"`, in memory only — no stored record carries it.
Every step is `high` except step 9, which is `low`: "a host I was not told about and a title I
recognise nothing in" is the one verdict reached purely by absence of evidence. Day 12's drift
evaluator reads `class` only; `confidence` exists for FR-C1, for the test fixtures, and as the gate
a future AI step would use. Nothing else consumes it in V1, and the spec says so rather than
pretending otherwise.

## 5. Token matching

One tokeniser, `src/core/classify/tokens.ts`, used by the vocabulary, the phrases and the
distraction rules alike. Two implementations of this would be the Day 09 `www.`-stripping bug again
(D-031).

- Lowercase; Unicode NFKC; split on anything that is not a letter or digit; keep digits
  (`gpt4`, `2026`).
- Drop tokens shorter than 3 characters and a small closed stopword list, so "a", "of" and "the"
  cannot match anything.
- Stemming is **suffix stripping only**, applied once, longest suffix first: `ies → y`, `sses → ss`,
  `s` (not `ss`), `ing`, `ed`, `er`, `ly`. A stem shorter than 3 characters is discarded rather than
  kept, so "ties" does not become "t".
- A match is a **whole stemmed token**, never a substring: "cart" must not match "Descartes" and
  "ai" must not match "said". A phrase matches as a run of consecutive stemmed tokens.

The tokeniser is deliberately crude and documented as such. It is not a stemmer in the linguistic
sense; it exists so that "recognising patterns" and "pattern recognition" meet.

## 6. Topic packs (OQ-3, closed)

Format: `src/core/classify/packs.ts` exports a frozen `TOPIC_PACKS: readonly TopicPack[]`, each
`{ id, aliases, terms }` — `aliases` are matched against the session's own tokens with the §5
matcher, and a matched pack's `terms` are tokenised into the vocabulary.

**V1 bundles no packs.** The registry ships empty, with the loader, the selection rule and their
tests. A pack's term list is editorial content; a wrong term produces a confident wrong RELEVANT,
which is the one failure direction that silently defeats the product (principle 1). An empty
registry leaves Scenario B at UNCERTAIN, which the PRD already records as a known limit and which
never interrupts anyone. Adding a pack later is data, not code, and needs no new review gate beyond
the owner's.

Size budget: a pack is at most 200 terms and the registry at most 20 KB uncompressed, asserted by a
test, so the bundle cannot grow silently.

## 7. Distraction rules

`src/core/classify/distraction.ts`: a phrase list (entertainment patterns — "top 10", "highlights",
"full match", "trailer", "reaction", "funny moments", "tier list", "unboxing", …) and a host list
(the obvious video, social and game-streaming hosts). Both are data, both are matched with the §5
matcher, and both are testable in isolation.

Authoring rules, which the fixtures enforce:
- A phrase must be **multi-token or unambiguous**. Single common words are banned: "goals" alone
  would fire on "OKR goals for Q1", "match" on "pattern match", "live" on "live reload". This is the
  Day 09 term-list lesson (D-033) applied to a new list.
- A distraction **host** never overrides an allowlist or a vocabulary match, because step 7 runs
  after steps 5 and 6. A user whose task is "research YouTube's recommendation algorithm" with
  `youtube.com` allowed is not nudged off YouTube.

## 8. What Day 11 removes

- `classifyPreliminary` and the `unclassified` reason code **for new judgements**. No code path may
  return it, and a guard test asserts that by exercising the classifier over the whole flag space.
- `unclassified` **stays accepted by the validators** for records already stored by the Day 09/10
  builds — a live `ActiveState.current.reason` or a stored `Segment.reason` may hold it. Removing it
  from the accepted set would invalidate those records and destroy a running session, which is
  exactly D-036's M4. The type keeps it with a comment saying it is legacy-only, and the e2e asserts
  a Day 10 session survives the upgrade.

## 9. Not this day

- **No AI.** Step 10 stays unimplemented; D-003 forbids a paid service without the owner's yes, and
  the mock provider boundary is a later day. The classifier takes no AI hook and has no place to put
  one, so nothing can be wired up by accident.
- **No classification cache.** FR-C5 (P1) asked for one keyed by (session, title, domain). Rejected
  for V1: the rules are pure, allocate nothing per call and run in microseconds, and a title-keyed
  cache is a title-derived structure that would have to be kept out of storage for ever. A benchmark
  test asserts the whole rule set classifies in well under 1 ms so the premise stays checked rather
  than assumed.
- **No drift.** Hysteresis, episodes and recovery are FR-C6 and Day 12. Day 11 changes the class a
  page gets, nothing about what happens next.
- **No UI.** The override that step 4 reads is created by the Day 13 panel; Day 11 only honours one
  that is already in `sessionOverrides`.

## 10. Acceptance

| AC | Check |
|---|---|
| FR-C1 | Every return has a class, a reason and a confidence; the reason determines the step |
| FR-C2 | The ten steps run in order and stop at the first match; order asserted per pair |
| FR-C3 / AC-22 | An allowed mixed-use host needs the title; an allowed non-mixed host is RELEVANT |
| FR-C4 | The vocabulary is built from label, objective, next step and keywords, and is a pure function of `SessionConfig` |
| FR-C7 | A fixture suite of **≥ 40 labelled examples** covering Scenarios A–F, each with the expected class *and* reason |
| AC-03 | Scenario A and B titles give a class in {RELEVANT, UNCERTAIN} |
| D-028 | A privacy test asserts no returned value varies with the title except `class` and `reason` |
| — | A guard test asserts no path returns `unclassified`, and the validators still accept it for stored records |
