/**
 * Offscreen document (audio player, FR-I9, ADR-0012, AUDIO_SPEC §3).
 *
 * MV3 service workers have no `AudioContext`, so this document exists for exactly one
 * thing: turning `planTone`'s numbers into sound. Its reason is `AUDIO_PLAYBACK` and
 * nothing else, and there is no microphone on any path — no `getUserMedia`, no recorder,
 * no media stream (AUDIO_SPEC §5, enforced across `src/**` by `fb/no-audio-capture`). A
 * tool that watches for drift and can also listen to a room is not this tool.
 *
 * Chrome closes this document after 30 s without audio and we run no timer of our own
 * (AUDIO_SPEC §3). Everything the player remembers goes with it, which is what resets the
 * pitch ladder between check-ins.
 *
 * **Sender validation**, which the spike did not have (FEASIBILITY §7 item 2): this
 * document is reachable by `chrome.runtime.sendMessage` from any extension context, a
 * content script included. Only this extension, and only a context with no tab — the
 * service worker — is answered. Anything else falls through as if there were no listener.
 */
import { createSoundPlayer } from "./player";
import { readPlaySound } from "./protocol";
import { renderTone } from "./render";

const player = createSoundPlayer({
  makeContext: () => new AudioContext(),
  render: renderTone,
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (reply: unknown) => void) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab !== undefined) return false;
  const request = readPlaySound(message);
  if (request === null) return false; // not ours: no async response is coming
  player.play(request).then(sendResponse, () => sendResponse({ ok: false, reason: "failed" }));
  return true; // reply asynchronously
});
