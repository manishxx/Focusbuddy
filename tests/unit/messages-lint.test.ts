// DRIFT_SPEC §6.1 (c) / D-045: the banned-phrase lint must FAIL THE BUILD on the cruel
// sentences, so this runs the real script the way CI does and asserts the exit code.
// The lint is the durable part of §6.1: the UI that renders the wording is Day 13, and
// the lint is what stops a later day writing the sentence by accident.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const script = join(root, "scripts/lint-messages.mjs");
const banned = join(root, "src/core/messages/banned-phrases.json");
const dir = mkdtempSync(join(tmpdir(), "fb-lint-"));
const bank = JSON.parse(readFileSync(join(root, "src/core/messages/messages.json"), "utf8")) as {
  messages: Record<string, string>;
};
const allow = (JSON.parse(readFileSync(banned, "utf8")) as { allow: Array<{ key: string }> }).allow;
/** Every key an `allow` entry names, with its real text: the lint checks they still match. */
const allowKeys = Object.fromEntries(allow.map((a) => [a.key, bank.messages[a.key] ?? ""]));

/**
 * Runs the lint over a small bank; returns null when it passed, else its output. The
 * string goes in under `key`, which matters: an `allow` entry only strips text from the
 * key it names.
 */
function lint(message: string, key = "summary.test"): string | null {
  const file = join(dir, `bank-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ messages: { ...allowKeys, [key]: message } }));
  try {
    execFileSync(process.execPath, [script, file, banned], { encoding: "utf8", stdio: "pipe" });
    return null;
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    expect(e.status).toBe(1);
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
}

// None of these is in the script's own `bad` array (review: as it stood, this file
// asserted that the script agrees with itself). They are the same sentences in other
// clothes, which is how the cruel line actually gets written.
describe("the summary may never say the user did nothing (D-045)", () => {
  it.each([
    "Nothing has been logged.",
    "Nothing got counted this session.",
    "Nothing at all to report.",
    "You achieved nothing here.",
    "0 hours focused.",
    "Zero focused time today.",
    "On task: none",
    "Recorded: 0",
    "0 out of 45 minutes on task.",
    "You have no focus minutes.",
    "No time was recorded.",
    "About 0 minutes of work.",
  ])("rejects %j", (message) => {
    const out = lint(message);
    expect(out).not.toBeNull();
    expect(out).toContain("banned");
  });

  /**
   * M4(c), the reason the zero rendering exists: with ordinary values this sentence is
   * unremarkable, and it was in the bank. Only reading it at zero shows what it says.
   */
  it("rejects a duration placeholder whose zero rendering is the cruel sentence", () => {
    expect(lint("About Study was on task.")).toBeNull(); // the old normalisation's view
    const out = lint("About {focused} was on task.");
    expect(out).not.toBeNull();
    expect(out).toContain("banned");
  });

  it("accepts the wording §6.1 asks for instead", () => {
    for (const key of [
      "summary.private.time",
      "summary.private.note",
      "summary.private.hosts",
      "summary.focused.none",
      "summary.focusedLabel",
      "summary.time",
    ]) {
      const text = bank.messages[key];
      expect(text, key).toBeTypeOf("string");
      expect(lint(text as string, key), key).toBeNull();
    }
  });

  it("keeps the privacy promise sayable: 'nothing is checked' is not 'nothing was recorded'", () => {
    expect(lint("Nothing is checked while paused.")).toBeNull();
    expect(lint("Nothing is checked until you are back.")).toBeNull();
    expect(lint("Nothing was recorded while paused.")).not.toBeNull();
  });

  it("the whole bank passes, as CI runs it", () => {
    const out = execFileSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    expect(out).toContain("message bank lint: PASS");
    // The script's own adversarial self-test must still catch every known-bad string.
    expect(out).toMatch(/self-test bad (\d+)\/\1 caught/);
  });
});
