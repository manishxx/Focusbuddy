/**
 * Recording an intervention as `dismissed` — the one write, in one place.
 *
 * `dismissed` is an outcome, not a request: there is nothing to do, only something to
 * record. `messaging/respond.ts` refuses it by design ("`dismissed` and `ignored` are
 * recorded, never sent"), so this is where it is written, with its rule — **the first
 * answer is the answer** (D-079). `InterventionRecord` has room for one `response` and one
 * `respondedAt`, so a second write does not add an answer, it destroys the first, and the
 * first is the one the user actually gave.
 *
 * ### Why it is a module of its own
 * There are now three paths that reach a dismissal — the overlay's TTL, a tab that
 * navigated or closed, and the navigation race between the two injection calls (H2) — and
 * the guard above is the only thing standing between a timer and someone's real answer.
 * Two copies of it is two places for it to drift, and the one that drifts is the one that
 * overwrites an answer. It lives here, beside `EngineRepos`, because every caller already
 * has repositories and none of them needs anything else; nothing in `core` knows an overlay
 * exists, so it is not core's to hold.
 *
 * It is also what makes "exactly once" true without counting: the second caller for the
 * same intervention finds a `response` already there and writes nothing, whichever of them
 * got there first.
 */
import type { EngineRepos } from "./engine";

/** The repositories a dismissal needs, and no more. */
export type DismissalRepos = Pick<EngineRepos, "active" | "interventions">;

/**
 * Records `interventionId` of the **active** session as `dismissed`, unless it already
 * carries a response.
 *
 * Every missing piece is a silent no-op rather than an error: no interventions store (safe
 * mode), no readable session, or no such record all mean there is nothing to record
 * against, and a dismissal is never something the user asked for and could be told failed.
 */
export async function recordDismissal(repos: DismissalRepos, interventionId: string, at: number): Promise<void> {
  if (repos.interventions === null) return;
  const read = await repos.active.get();
  if (!("state" in read)) return;
  const records = await repos.interventions.listForSession(read.state.session.id);
  const existing = records.find((r) => r.id === interventionId);
  if (existing === undefined || existing.response !== undefined) return;
  await repos.interventions.put({ ...existing, response: "dismissed", respondedAt: at });
}
