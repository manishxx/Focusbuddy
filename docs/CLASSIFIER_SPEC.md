# Relevance classifier specification — v1.3 (Day 11)

**v1.3 (D-042)** settles the stemmer's short-stem rule: a strip that would leave fewer than 3
characters keeps the original token instead of discarding it, so a keyword like "bus" still exists.

**v1.2 (D-041)** applies the independent review: the distraction phrase list is split into a strong
tier that fires anywhere and a weak tier that fires only on a distraction host; the `mixedUse` flag
is resolved with the same suffix rule as the host match, closing a confident wrong RELEVANT; step 6
needs two vocabulary tokens on a non-allowlisted distraction host; and years never enter the
vocabulary.

**v1.1 (D-040)** corrects five faults the implementer found in v1.0: step 4 could not reach the
overrides it was specified to read; step 7's host arm broke AC-03 on an allowlisted mixed-use host;
"allowed host" had no subdomain rule, so naming `wikipedia.org` would have nudged you off
`en.wikipedia.org`; `"top 10"` could not exist under the tokeniser v1.0 specified; and stemming
"applied once" stopped a keyword "chapter" matching a title "chapters". One claim in v1.0 was simply
untrue and is withdrawn below.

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
classify(obs: Observation, state: ActiveState, topic: TopicContext): Classification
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

The second argument is `ActiveState`, not `ActiveSession`: `sessionOverrides` lives on the state, so
step 4 was unreachable as v1.0 wrote it. The port keeps its two-argument shape and every call site
keeps its arity.

A multi-token keyword contributes **both** its individual tokens and its phrase, so the phrase arm is
redundant for keywords today and exists for packs and for any later source. Tightening this to
phrase-only was considered and **rejected**: a narrower vocabulary does not fail safe, because on a
non-allowed host the fallback is step 9 — LIKELY_IRRELEVANT — so a keyword "pattern recognition"
that stopped matching "Recognising patterns in time series" would interrupt someone who was working
(principle 2).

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
| 7 | A distraction rule matches: an entertainment phrase in the title, or a known distraction host **that is not on the allowlist** | LIKELY_IRRELEVANT | `distraction_rule` |
| 8 | Allowed **mixed-use** host, nothing above matched | UNCERTAIN | `mixed_use_no_match` |
| 9 | Non-allowed host, nothing above matched | LIKELY_IRRELEVANT (low confidence) | `not_allowed_no_match` |
| 10 | Optional AI for step 8's UNCERTAIN | **not in V1** | `ai` |

Order notes, each of which is a decision and not an accident:
- **Exclusion beats an override** (principle 3 of OBSERVATION_SPEC; the UI says so). Steps 1–2 are
  before step 4 for that reason.
- **Step 5 before step 6**: a non-mixed allowed host is relevant whatever its title says, so a
  distraction phrase in the title of an allowed research site cannot make it irrelevant (AC-22).
- **Step 6 before step 7**: a vocabulary hit beats a distraction phrase, so a task about football
  is not nudged off a football page. This is what makes the rules usable for *any* subject. **On a
  distraction host that is not on the allowlist, step 6 needs two distinct vocabulary tokens or a
  phrase hit**: with one token, an objective mentioning football made "Top 10 Football Goals 2026" a
  confident RELEVANT, which is principle 1's silent failure. An allowlisted host keeps the
  single-token rule, so "research YouTube's recommendation algorithm" still works.
- **Step 7 before step 9**: a distraction host gets the specific reason, not the generic one. That
  is the host arm's whole purpose, so it is **skipped for a host on the allowlist** — otherwise
  allowlisted `youtube.com` with "K Nearest Neighbors Explained" would be nudged, which contradicts
  AC-03 and the PRD's own statement that Scenario B falls into UNCERTAIN. The phrase arm still
  applies on an allowlisted mixed-use host, and that is what makes Scenario C fire.
- **"Allowed host" matches subdomains**: `host === entry || host.endsWith("." + entry)`, the same
  rule as `isSensitiveHost`, longest entry winning so someone who names a specific subdomain gets
  that entry's `mixedUse` flag. Exact matching would have nudged people off the sites they named.
  An **override** still matches its host exactly, and an empty `titleSubstring` is skipped rather
  than vouching for the whole host. An allowlist entry must have at least two labels, so `com`
  cannot stand for every `.com`. The **`mixedUse` flag is resolved with the same suffix rule**,
  falling back to the longest dictionary host that is a suffix of the entry: v1.1 looked it up
  exactly, so naming `music.youtube.com` got `false`, step 5 fired, and every title on it was a
  confident RELEVANT — the opposite of what v1.1's own text promised.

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
  cannot match anything — **except pure-digit tokens of 2 or more digits**, without which `"top 10"`,
  the first entertainment pattern this spec names and the one PRD Scenario C turns on, could not be
  expressed at all. Digits of fewer than 3 figures are additionally kept out of the **vocabulary**,
  so an objective of "read 20 pages" cannot make every title containing a 20 relevant. A 4-digit
  token in 1900–2099 is excluded from the vocabulary too: years are the commonest 4-digit tokens in
  both a task description and an entertainment title, so "finish the 2026 budget" must not make
  "Best Movies of 2026" relevant.
- Stemming is **suffix stripping only**: at most one plural rule (`ies → y`, `sses → ss`, `es` after
  a sibilant — `s`, `x`, `z`, `ch`, `sh` — then `s` but not `ss`), then at most one of `ing`, `ed`,
  `er`, `ly`. The `es` rule is **sibilant-gated, not vowel-gated**: a plain non-vowel guard would
  make `pages → pag` while `page` stays `page`, creating the very singular/plural divergence the
  rule exists to remove. Residue, accepted: a doubled consonant before `es` cannot be told from a
  stem ending in one, so quizzes/quiz diverge, and a `zzes` rule would only move that to
  buzzes/buzz. A stem shorter than 3 characters is
  discarded, and the **original token is kept in its place** — v1.0 to v1.2 discarded it outright, so
  a keyword "bus" (whose `s` strip leaves `bu`) existed in no vocabulary at all and matched nothing,
  sending every page the user read on their own chosen word to step 9, the interruption direction.
  Keeping the original is strictly more specific than any stem of it, so the rule can only ever
  reduce matching. Known residue, accepted: `tie` and `ties` still do not meet, because `ies → y`
  leaves the 2-character `ty` and `ties` therefore keeps its original form. That is a missed match in
  a rare shape, not a wrong one. v1.0 said "applied once", which stopped
  a keyword "chapter" ever matching a title "chapters" — "chapters" loses its `s` and "chapter"
  loses its `er`, so the two never met. Same for computer/computers and teacher/teachers.
- A match is a **whole stemmed token**, never a substring: "cart" must not match "Descartes" and
  "ai" must not match "said". A phrase matches as a run of consecutive stemmed tokens.

The tokeniser is deliberately crude and documented as such. It is not a stemmer in the linguistic
sense; it exists so that "chapter" and "chapters", or "recognise" and "recognising", meet. v1.0
claimed it made "recognising patterns" and "pattern recognition" meet: that was **false** under any
reading of these rules — `recognis` and `recognition` are different stems, and the two titles meet
only on `pattern`. The claim is withdrawn rather than reworded.

Input is capped at **2,000 characters** before tokenising. Measured: a realistic title costs ~5 µs
(~16 µs under coverage instrumentation), a 10,000-character title 1.2 ms, which would have falsified
§9's premise. The cost of the cap is that a vocabulary word past character 2,000 of a title is not
seen; real page titles are under 200.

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
"full match", "trailer", "reaction", "funny moments", "unboxing", …) and a host list
(the obvious video, social and game-streaming hosts). Both are data, both are matched with the §5
matcher, and both are testable in isolation.

Authoring rules, which the fixtures enforce:
**Two tiers.** A **strong** phrase fires on any host; a **weak** one fires only when the observed
host is a distraction host, allowlisted or not. The weak tier exists because the most common
listicle form, `top N`, is also the most common legitimate one in technical reading — "OWASP Top 10"
and "Top 100 most cited papers" are work — while PRD Scenario C is literally "Top 10 Football Goals"
on allowlisted YouTube, so the phrase cannot simply be dropped. Gating it on the host separates the
two at no cost to Scenario C, because youtube.com is a distraction host. Weak: `top N`, `full match`,
`let's play`, `behind the scenes`, `live stream`, `music video`, `memes`, `montage`, `celebrity`,
`sitcom`. Everything else is strong.

This also makes the host list load-bearing in the safe direction. v1.1's host arm **could not change
a class**: it fires only when the host is not on the allowlist, and step 9 returns the same
`LIKELY_IRRELEVANT` for exactly that case, so the 27 hosts moved only the reason and a `confidence`
nothing reads. Licensing the weak tier is now what the list is for.

- A phrase must be **multi-token or unambiguous**. Single common words are banned: "goals" alone
  would fire on "OKR goals for Q1", "match" on "pattern match", "live" on "live reload". This is the
  Day 09 term-list lesson (D-033) applied to a new list. The rule beats the examples: three patterns
  v1.0 named — bare "highlights" (fires on "Syntax highlighting in VS Code"), bare "reaction"
  ("Reaction kinetics") and "tier list" — are shipped only in multi-token forms, or not at all.
  v1.2 said "tier list" could not be represented at all, because `tier` stemmed to a discarded
  2-letter token; v1.3's short-stem rule makes it representable again, and it stays out anyway as
  editorial content that arrived after the day's independent review (D-043). The authoring rule is a **function** that the
  tests show rejecting the banned forms and then show silent about the shipped list, so it is not a
  comment anyone can drift away from. Three more lost to it in v1.2: bare `trailer` (stems to
  `trail`, so it fired on "Audit trail" and "Trailing stop"), bare `unboxing` (`unbox`, so
  "Boxing and unboxing in C#") and bare `bloopers` (`bloop`). Their stems are in
  `COMMON_TITLE_WORDS`, so the rule now **rejects** the bare forms instead of being silent about
  them. `gossip` is dropped outright rather than weakened: "gossip protocol" is standard
  distributed-systems vocabulary, and reddit — where a developer would read about it — is itself a
  distraction host, so the weak tier would not have saved it.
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
  cache is a title-derived structure that would have to be kept out of storage for ever. Measured at
  ~5 µs a call for a realistic title (~16 µs under coverage), with the 2,000-character cap of §5. The
  benchmark asserts both an absolute bound and a **ratio** — a long title at most 150× a short one,
  measured in the same process — because the ratio is the part no machine speed or instrumentation
  can move, and it is what would catch a super-linear tokeniser.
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
