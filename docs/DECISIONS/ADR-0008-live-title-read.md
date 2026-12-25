# ADR-0008 — The one live title read, and what it must pass first

- **Status:** Accepted 2026-12-25 (Day 12). Privacy approval gate, AGENTS.md rule 5.
- **Decides:** how the recovery acknowledgement may read a tab title at runtime.

## Context

Focus Buddy classifies titles in memory and persists none of them (D-015, D-028). There is exactly
one place where a title is read at runtime and shown back to the user: the recovery acknowledgement,
which per FR-R1 may name the page you came back to. ARCHITECTURE §5.6 and §6 allow it as the single
exception to "the snapshot never contains titles", because it is a title the user is meant to see.

Day 12 implemented it with a **host** comparison: read the last RELEVANT tab, and use its live title
only if the tab's current host still matches the one recorded. The Day 12 independent review found
that incomplete, and the architect confirmed it with an independent probe. Exclusion in this product
is not host-scoped — `exclusionReason` can fire on `path`, `query_term`, `fragment_path`,
`fragment_term`, `title_term` and a user's own host list. Measured, on an allowed host:

| Live URL on `docs.example.com` | `exclusionReason` | Host check |
|---|---|---|
| `/search?q=divorce+lawyer` | `query_term` | passes |
| `/login` | `path` | passes |
| `/account/bank-details` | `path` | passes |
| `/guide/intro` | `null` | passes |

So a user who searched something sensitive in an allowed site's own search box could have that query
quoted back to them in an OS notification, where the notification centre keeps it. That is the exact
harm the exclusion list exists to prevent, reached through the one door the design left open.

## Decision

Before the recovery acknowledgement may use a live title, the live `url` **and** `title` go through
**the same observation path every other page goes through** — `observe()` and the classifier — and
the title is used only when the result is a non-excluded, non-internal, non-ephemeral,
non-placeholder observation that classifies RELEVANT. The host comparison stays as a cheap
pre-filter; it is not the test.

Two rules follow, and they are the durable part:

1. **No second exclusion implementation.** The check reuses the pipeline, because two
   implementations of a privacy rule is how D-031's host-normalisation divergence happened and how
   this finding happened again. A privacy rule gets one implementation.
2. **A title read live is a page observed live.** Any future feature that wants a title at runtime
   passes the same gate. There is no "just this once" route, and the next one must cite this ADR.

If the gate cannot be evaluated — no prefs, no classifier, a failed read — the acknowledgement falls
through to the next FR-R1 source (the objective). It never guesses.

## Consequences

- The recovery text is slightly less often able to name the page. That is the right trade: the
  objective is always available, and a wrong title here is unrecoverable once the OS has it.
- `RecoveryDeps` carries the user's exclusions, or the check sits behind a port. Either is acceptable;
  what is not acceptable is re-deriving the rule.
- Owner check M25 gains the same-host case: search something sensitive in an allowed site's own
  search box, recover, and confirm the acknowledgement does not quote it.
