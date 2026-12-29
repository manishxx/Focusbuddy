/**
 * PANEL_SPEC §5 / AC-30, the half axe cannot do here: WCAG 2.2 AA contrast (1.4.3, 1.4.11).
 *
 * axe decides contrast by sampling a rendered canvas, and jsdom has none, so in the panel's own
 * tests it can only say "incomplete" (see axe.test.tsx). The colours, though, are nine hex
 * tokens in one stylesheet, so the ratios can be computed exactly, with no renderer involved —
 * which is also the only form of this check that fails when somebody edits a token.
 *
 * The ratios are computed here from the file itself, not copied from its header comment, so the
 * comment cannot drift away from the colours it describes.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(new URL("../../../src/ui/shared/pages.css", import.meta.url), "utf8");

type Tokens = Readonly<Record<string, string>>;

/** The `--fb-*` colour tokens of one block, in source order. */
function tokensOf(block: string): Tokens {
  const found: Record<string, string> = {};
  for (const match of block.matchAll(/--fb-([a-z-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)) {
    const [, name, hex] = match;
    if (name !== undefined && hex !== undefined) found[name] = hex;
  }
  return found;
}

const DARK_AT = CSS.indexOf("@media (prefers-color-scheme: dark)");
const ROOT_AT = CSS.indexOf(":root {");

/** sRGB -> relative luminance (WCAG 2.x). */
function luminance(hex: string): number {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
  const channel = (at: number): number => {
    const value = Number.parseInt(full.slice(at, at + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** Every foreground/background pair the stylesheet actually puts on screen. */
const PAIRS: readonly (readonly [fg: string, bg: string, min: number, what: string])[] = [
  // Text: 1.4.3 wants 4.5:1 for anything under 18.66px bold / 24px, which is all of it.
  ["text", "bg", 4.5, "body text on the page"],
  ["text", "surface", 4.5, "body text on a card"],
  ["muted", "bg", 4.5, "labels, hints and the monitoring notice"],
  ["muted", "surface", 4.5, "the same inside a card"],
  ["accent", "bg", 4.5, "the failure note (§4.7)"],
  ["accent", "surface", 4.5, "the same inside a card"],
  ["primary-text", "primary", 4.5, "a primary button's own label"],
  // Non-text: 1.4.11 wants 3:1 for the boundary of a control and for the focus indicator.
  ["border", "bg", 3, "a control's edge"],
  ["border", "surface", 3, "a control's edge inside a card"],
  ["focus", "bg", 3, "the focus ring"],
  ["focus", "surface", 3, "the focus ring inside a card"],
  ["primary", "bg", 3, "a primary button's fill against the page"],
  ["primary", "surface", 3, "the same inside a card"],
];

describe("the stylesheet's colours (1.4.3, 1.4.11)", () => {
  const light = tokensOf(CSS.slice(ROOT_AT, DARK_AT));
  const dark = { ...light, ...tokensOf(CSS.slice(DARK_AT)) };

  it("defines both schemes, with a dark override for every colour", () => {
    expect(DARK_AT).toBeGreaterThan(ROOT_AT);
    expect(ROOT_AT).toBeGreaterThanOrEqual(0);
    const names = Object.keys(light).sort();
    expect(names).toEqual(["accent", "bg", "border", "focus", "muted", "primary", "primary-text", "surface", "text"]);
    // A token left out of the dark block would silently keep its light value.
    expect(Object.keys(tokensOf(CSS.slice(DARK_AT))).sort()).toEqual(names);
  });

  it.each(PAIRS)("%s on %s reaches %s:1 in both schemes (%s)", (fg, bg, min) => {
    for (const [scheme, tokens] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      const [a, b] = [tokens[fg], tokens[bg]];
      expect(a, `${scheme}: --fb-${fg} is missing`).toBeDefined();
      expect(b, `${scheme}: --fb-${bg} is missing`).toBeDefined();
      const got = ratio(a ?? "#000000", b ?? "#000000");
      expect(
        Number(got.toFixed(2)),
        `${scheme}: --fb-${fg} (${String(a)}) on --fb-${bg} (${String(b)}) is ${got.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(min);
    }
  });

  it("agrees with a known pair, so the formula itself is checked", () => {
    // Black on white is 21:1 and white on white is 1:1 by definition (WCAG 2.x).
    expect(Number(ratio("#000000", "#ffffff").toFixed(2))).toBe(21);
    expect(Number(ratio("#ffffff", "#ffffff").toFixed(2))).toBe(1);
    // #777777 on white is the textbook 4.48:1 — just under AA, which is why it is the example.
    expect(Number(ratio("#777777", "#ffffff").toFixed(2))).toBe(4.48);
    // Three-digit hex expands the same way.
    expect(ratio("#fff", "#000000")).toBeCloseTo(21, 10);
  });

  it("states the measured figures in the stylesheet's own header", () => {
    const header = CSS.slice(0, ROOT_AT);
    // The worse of the two backgrounds is the surface in both schemes, so that is what the
    // header quotes; these are the figures this file computes.
    expect(header).toContain("text 15.1:1");
    expect(header).toContain("text 13.4:1");
    expect(Number(ratio(light.text ?? "", light.surface ?? "").toFixed(1))).toBe(15.1);
    expect(Number(ratio(dark.text ?? "", dark.surface ?? "").toFixed(1))).toBe(13.4);
  });
});
