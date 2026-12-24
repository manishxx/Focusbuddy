// OBSERVATION_SPEC §3.1 step 6 (FR-M9, SD-5): the four placeholder rules.
import { describe, expect, it } from "vitest";
import { isPlaceholderTitle, LOADING_TITLES } from "../../../src/core/observation";

describe("isPlaceholderTitle", () => {
  it("an empty or whitespace title", () => {
    expect(isPlaceholderTitle("", "https://a.example/x", "a.example")).toBe(true);
    expect(isPlaceholderTitle("   \t ", "https://a.example/x", "a.example")).toBe(true);
  });

  it("a title equal to the URL, or the URL without its scheme", () => {
    expect(isPlaceholderTitle("https://a.example/x", "https://a.example/x", "a.example")).toBe(true);
    expect(isPlaceholderTitle("a.example/x", "https://a.example/x", "a.example")).toBe(true);
    expect(isPlaceholderTitle("A.EXAMPLE/X", "https://a.example/x", "a.example")).toBe(true);
    // A trailing slash on one side only still counts as the same.
    expect(isPlaceholderTitle("a.example/x", "https://a.example/x/", "a.example")).toBe(true);
  });

  it("a title equal to the host, with or without www.", () => {
    expect(isPlaceholderTitle("a.example", "https://www.a.example/x", "a.example")).toBe(true);
    expect(isPlaceholderTitle("www.a.example", "https://www.a.example/x", "a.example")).toBe(true);
  });

  it("a bare site name: the first host label on its own", () => {
    expect(isPlaceholderTitle("YouTube", "https://www.youtube.com/watch?v=1", "youtube.com")).toBe(true);
    expect(isPlaceholderTitle("github", "https://github.com/a/b", "github.com")).toBe(true);
    // With another word it is a real title.
    expect(isPlaceholderTitle("YouTube Music", "https://www.youtube.com/watch?v=1", "youtube.com")).toBe(false);
    expect(isPlaceholderTitle("Lecture 3 - YouTube", "https://www.youtube.com/watch?v=1", "youtube.com")).toBe(false);
  });

  it("the loading placeholders", () => {
    for (const t of LOADING_TITLES) expect(isPlaceholderTitle(t, "https://a.example/x", "a.example"), t).toBe(true);
    expect(isPlaceholderTitle("New Tab", "chrome://newtab/")).toBe(true);
    expect(isPlaceholderTitle("Untitled", "https://a.example/x", "a.example")).toBe(true);
  });

  // m13: a title of nothing but zero-width characters renders as empty, so it is a
  // placeholder like any other blank title. Before the fix `trim()` kept it and the
  // tab counted as a page with a real name.
  it("zero-width characters are stripped, not just whitespace (m13)", () => {
    for (const blank of ["\u200B", " \u200B\u200C\u200D ", "\uFEFF", "\u2060", "\u00AD\u200B"]) {
      expect(isPlaceholderTitle(blank, "https://a.example/x", "a.example"), JSON.stringify(blank)).toBe(true);
    }
    // A real title padded with them is still that title, not a placeholder.
    expect(isPlaceholderTitle("\u200BQuarterly report\u200B", "https://a.example/x", "a.example")).toBe(false);
    // ... and an invisible-padded site name is still the bare site name.
    expect(isPlaceholderTitle("\u200Ba\uFEFF", "https://a.example/x", "a.example")).toBe(true);
  });

  it("a real title is not a placeholder", () => {
    expect(isPlaceholderTitle("Quarterly report", "https://docs.example.com/r", "docs.example.com")).toBe(false);
    expect(isPlaceholderTitle("Pattern Recognition", "https://a.example/x", "a.example")).toBe(false);
  });

  it("works without a host (an internal or IPv6 page)", () => {
    expect(isPlaceholderTitle("about:blank", "about:blank")).toBe(true);
    // "chrome://settings/" without its scheme is "settings", so the title equals the
    // URL without its scheme — rule 2 applies. The page is internal anyway.
    expect(isPlaceholderTitle("Settings", "chrome://settings/")).toBe(true);
    expect(isPlaceholderTitle("Downloads", "chrome://settings/")).toBe(false);
    expect(isPlaceholderTitle("x", "https://a.example/x", "")).toBe(false);
  });
});
