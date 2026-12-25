# Owner manual checks (need a person and real, visible Chrome)

| # | From | Step | Expected / record |
|---|---|---|---|
| M20 | ARCH §13 V7 | Build (`npm ci && npm run build`), load `dist/` unpacked in Chrome, start a session, then click into a page and back into the panel a few times, and switch to another app and back | Does `WINDOW_ID_NONE` really fire when the side panel, a notification or a dialog takes focus? Day 10 debounces a lost focus by 2 s so a flap costs nothing (ATTENTION_SPEC §3.1), but whether it flaps at all is still unverified. Record whether any `BROWSER_UNFOCUSED` segment appears for a panel click (it should not) and whether one appears for a real app switch longer than 2 s (it should) |
| M21 | UX-6 | With `dist/` loaded and the icon pinned, look at the toolbar in Chrome's light and dark themes | Is the icon visible and clear in both? (The badge text is added on Day 13) |
| M23 | AC-21 (Day 09) | In real, visible Chrome: load `dist/` unpacked, open `chrome://extensions` → Focus Buddy → **Details** and turn on "Allow in Incognito", turn on incognito monitoring in Focus Buddy's options, start a session, browse two or three pages in a private window, then end the session and open the options page's diagnostics | Confirm no private host is listed anywhere and the private time appears only as time. Automated tests cover the pipeline, but Chrome gives an unpacked extension no incognito access in a scripted profile, so the "monitoring on" half of AC-21 has **not** been proven in a real browser |
| M24 | AC-19 / ATTENTION_SPEC §6 (Day 10) | In real, visible Chrome with `dist/` loaded: start a session on an ordinary page, leave the keyboard and mouse alone for ~20 s with `idleThresholdSec` at 15, touch the machine again, then lock the screen for about a minute and unlock | Two things no scripted profile can show. (1) **A real idle transition**: headless `chrome.idle.queryState` answers `idle` always — at launch, at any threshold and after synthesized input — and `onStateChanged` fires exactly once, with `idle`, about a second after launch (ARCHITECTURE §13 V9), which only confirms what the store already holds, so the e2e cannot exercise an attention *change*. Confirm here that going idle and coming back writes a segment boundary each way (AC-19) with the same host and a different `attention`. (2) **`LOCKED`**, which cannot be scripted at all: confirm locked time appears as time with no host trouble, and that locking for more than 10 minutes auto-pauses and asks "Continue your session?" on return (D-016) |
| M22 | SD-1 | Only if you approve the Chrome for Testing 120 download (about 150 MB from Google): the architect runs the smoke test and platform probe on it | Approve or decline |

Earlier spike checks still open: see `spikes/day02-feasibility/MANUAL_CHECKLIST.md` (M2, M4, M5, M8, M11, M13, M16–M19, M7 muted).

## M25 — the recovery acknowledgement, as it actually appears (Day 12)
Nothing automated can judge how a native notification reads. With a session running, drift to an
irrelevant page for more than 90 seconds, then return to an allowed one and stay for 20 seconds.

1. The acknowledgement appears once, and names your next step if you wrote one, else the page you
   came back to, else your objective.
2. It never escalates and never repeats itself.
3. With **private notifications** on, repeat: the text must be generic, with no task label, and must
   stay readable on a lock screen.
4. Switch the tab to a different site *before* the acknowledgement appears: it must not quote the
   new page's title (D-046).
5. **The same-host case (ADR-0008).** On a site you allowed, type something sensitive into that
   site's own search box — a condition, a lawyer, a bank — then recover. The acknowledgement must not
   quote the search title, even though the host never changed.
