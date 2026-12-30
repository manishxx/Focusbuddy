/**
 * The side panel (F-009, PANEL_SPEC §4). Exactly one view renders, chosen from the
 * snapshot alone; the panel holds no per-tab state and reads no tab (FR-P2).
 */
import { format } from "../../core/messages";
import { useSnapshot } from "../shared/snapshot";
import { Page } from "./parts";
import { SessionViews } from "./Session";
import { SetUp } from "./SetUp";

export function App() {
  const state = useSnapshot();

  // §4.0: the heading and nothing else, so the empty state never flashes before the
  // first read has completed.
  if (state.kind === "loading") return <Page heading={format("panel.loading")} />;
  // §4.6: no controls, because a panel that cannot read the session cannot honestly
  // offer to change it.
  if (state.kind === "unavailable") return <Page heading={format("panel.unavailable")} />;

  const snapshot = state.snapshot;
  const session = snapshot?.session ?? null;
  // ENDING never reaches a page (the builder publishes `session: null` for it); if one
  // ever did, it is not a session the panel can act on.
  if (snapshot === null || session === null || session.state === "ENDING") {
    // The notices follow the user, not the session: with no session the SetUp surface is
    // the only one that can carry `safe_mode` or `storage_error` (see `SetUp`).
    return <SetUp activeTaskLabel={session?.taskLabel} notices={snapshot?.notices ?? []} />;
  }
  return <SessionViews snapshot={{ ...snapshot, session }} />;
}
