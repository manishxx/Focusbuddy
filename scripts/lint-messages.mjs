// Banned-phrase lint for the message bank (AC-31). Runs in CI (ADR-0007).
// Usage: node scripts/lint-messages.mjs [messages.json] [banned.json]
import { readFileSync } from "node:fs";
const [mPath = "src/core/messages/messages.json", bPath = "src/core/messages/banned-phrases.json"] = process.argv.slice(2);
const { messages } = JSON.parse(readFileSync(mPath, "utf8"));
const banned = JSON.parse(readFileSync(bPath, "utf8"));
const pats = banned.patterns.map(p => ({ ...p, rx: new RegExp(p.re, "i") }));

// Collapse letter-spacing ("Y O U  F A I L E D" -> "YOU FAILED") and fill placeholders with
// text. Every string is linted in **three** renderings (review M4c): with ordinary values,
// and with every placeholder at zero ("0 min" and "0"). A duration is a number the product
// does not choose, so "About {focused} was on task" has to be read as "About 0 min was on
// task" — the sentence D-045 forbids — before it reaches anybody's screen.
const FILL = s => s.replace(/\{(minutes|awayMin|count|n)\}/g, "12").replace(/\{[^}]+\}/g, "Study");
const ZERO = fill => s => s.replace(/\{[^}]+\}/g, fill);
const normalise = (s, fill = FILL) => fill(s.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, ""))
  .replace(/\b(?:[A-Za-z]-){2,}[A-Za-z]\b/g, m => m.replace(/-/g, ""))
  .replace(/\b(?:[A-Za-z] ){2,}[A-Za-z]\b/g, m => m.replace(/ /g, ""))
  .replace(/(?<=[a-z])[10345@](?=[a-z])/gi, c => ({ 1: "i", 0: "o", 3: "e", 4: "a", 5: "s", "@": "a" })[c])
  .replace(/[._*~]+/g, " ");
const stripAllowed = (key, s) => banned.allow.filter(a => a.key === key).reduce((t, a) => t.split(a.match).join(" "), s);
const renderings = s => [s, normalise(s), normalise(s, ZERO("0 min")), normalise(s, ZERO("0"))];
const hits = s => pats.map((p, i) => ({ ...p, i })).filter(p => renderings(s).some(r => p.rx.test(r)));
const genericFor = k => [k + ".generic", k.replace(/\.[^.]+$/, "") + ".generic"].some(g => g in messages);

// `recovery.` joined both on Day 12: it is a notification shown mid-session (FR-R1),
// so it answers to the alert word limit and needs a `.generic` variant like the rest.
const ALERT = /^(nudge\.|alert\.|overlay\.title|break\.over|continue\.(title|body)|start\.|mute\.shortcut|recovery\.)/;
const NOTIFICATION = /^(start\.|nudge\.|alert\.|overlay\.title|break\.over\.|continue\.(title|body)|mute\.shortcut|tooltip\.|recovery\.)/;
const words = s => s.replace(/\{[^}]+\}/g, "X").trim().split(/\s+/).length;
const errors = [];
let checked = 0;
for (const [key, val] of Object.entries(messages)) {
  const list = Array.isArray(val) ? val : [val];
  list.forEach((s, i) => {
    checked++;
    const id = Array.isArray(val) ? `${key}[${i}]` : key;
    for (const p of hits(stripAllowed(key, s)))
      errors.push(`${id}: banned #${p.i} /${p.re}/ (${p.why}) in "${s}"`);
    const limit = ALERT.test(key) ? 15 : 25;
    if (words(s) > limit) errors.push(`${id}: ${words(s)} words, limit ${limit}`);
    if (ALERT.test(key) && s.includes("!")) errors.push(`${id}: exclamation mark in alert`);
    if (key.endsWith(".generic") && /\{(task|objective|nextStep|lastTitle|words|host)\}/i.test(s))
      errors.push(`${id}: generic variant leaks a private placeholder`);
  });
  const hasTask = (Array.isArray(val) ? val : [val]).some(s => /\{task\}/i.test(s));
  if (hasTask && NOTIFICATION.test(key) && !key.endsWith(".generic") && !genericFor(key))
    errors.push(`${key}: notification/tooltip text uses {task} but has no ${key}.generic`);
}
for (const a of banned.allow) if (!(a.key in messages) || !String(messages[a.key]).includes(a.match)) errors.push(`allow entry ${a.key} doesn't match the bank`);

// Self-test: known-bad strings (incl. the Day 04 reviewer's adversarial set) must be caught,
// known-good strings must pass.
const bad = ["You failed again!!", "Stop wasting time", "Just get back to work", "You've been distracted",
  "This app can treat ADHD", "You've been on YouTube for 6 minutes", "You were away for 45 min.",
  "Off task for 12 min. Focus.", "Yet another detour. Back to work.", "Unproductive tab detected.",
  "Focus Buddy saw you on Netflix.", "Your ADHD brain is acting up.", "That's the third time this hour.",
  "You promised to study.", "Y O U  F A I L E D", "Drifted again?", "12 minutes on Reddit.", "Your focus score: 62%",
  "Stop scrolling. Do your work.", "You're behind schedule. Hurry up.", "fa\u00adiled", "Don't give up now", "Gone for 20 minutes.",
  "Twenty minutes elsewhere.", "Off track for 12 min.", "This is the 2nd check-in.", "Not again.", "Y-O-U F-A-I-L-E-D",
  "Fa1led", "You slipped.", "Could do better.",
  // D-045 (DRIFT_SPEC §6.1): the summary may never tell someone they did nothing. The
  // first two were already caught by the shame rules; they are listed so that a later
  // edit to those rules cannot quietly stop catching them.
  "This session was unproductive.", "You wasted 40 minutes.", "You did nothing this session.",
  "No activity recorded.", "Nothing recorded.", "Nothing to show for it.", "0 minutes focused.",
  "Zero focus today.", "Nothing was done.", "Not a single minute on task.",
  // Review M4(b): the same sentences in the passive, as a label and a value, and as a
  // fraction. Every one of these passed the Day 12 rules as first written.
  "Nothing was recorded.", "Nothing is tracked.", "You have no focused time.",
  "Focused: 0 min", "On task: 0", "0 of 60 minutes on task.", "About 0 min was on task.",
  "0 min of work.", "Activity: none"];
const good = ["Try again", "Titles are checked only while a session is running.",
  // D-045: the wording that must survive the rules above.
  "Much of it was on sites Focus Buddy deliberately does not record.",
  "That time stayed private by design, so it is not broken down here.",
  "No sites are listed here: the ones you used are private by design.",
  "Welcome back", "Your session is here. Pick up where it suits you.", "Something went wrong on our side. Your session is still running.",
  "Back to Study?", "Ready when you are.", "Break started. Back at 3:40 pm.", "Add 5 minutes",
  "Ready to focus.", "Volume: 50%", "Caught up in something?", "Step 2 of 3", "Muted until 4:40 pm",
  // Review M4: the privacy promise is "nothing is **checked**", which must not be caught
  // by the passive forms above, and the §6.1 wording has to survive the zero renderings.
  "Nothing is checked while paused.", "Idle. Nothing is checked until you are back.",
  "Some of that time was on sites Focus Buddy deliberately does not record.",
  "Focus Buddy had no pages it could count here. Private pages are never counted.",
  // ("You planned 60 min and spent 58 min." is NOT here: rule 6 catches "spent <duration>"
  // in any string, and the bank's planned-against-actual line passes only through its
  // `allow` entry. That is the mechanism, not an oversight.)
  "On task"];
const allowProbe = hits(stripAllowed("continue.panel", "You were away for about {awayMin} min. You've been on YouTube for 6 minutes."));
if (!allowProbe.length) errors.push("self-test: allow entry hides extra time-away text");
const missed = bad.filter(s => hits(s).length === 0);
const falsePos = good.filter(s => hits(s).length > 0);
if (missed.length) errors.push(`self-test: missed bad ${JSON.stringify(missed)}`);
if (falsePos.length) errors.push(`self-test: flagged good ${JSON.stringify(falsePos)}`);
console.log(`checked ${checked} strings; self-test bad ${bad.length - missed.length}/${bad.length} caught, good ${good.length - falsePos.length}/${good.length} passed`);
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log("message bank lint: PASS");
