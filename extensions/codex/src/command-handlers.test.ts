// Codex tests cover command handler behavior.
import { describe, expect, it } from "vitest";
import { formatCodexErrorForDisplay, normalizeDiagnosticsReason } from "./command-handlers.js";

describe("normalizeDiagnosticsReason", () => {
  it("returns undefined for empty input", () => {
    expect(normalizeDiagnosticsReason("")).toBeUndefined();
    expect(normalizeDiagnosticsReason("   ")).toBeUndefined();
  });

  it("returns the original string when within the char limit", () => {
    expect(normalizeDiagnosticsReason("short reason")).toBe("short reason");
  });

  it("truncates long reasons", () => {
    const input = "x".repeat(3_000);
    const result = normalizeDiagnosticsReason(input);
    expect(result?.length).toBeLessThanOrEqual(2048);
  });

  it("does not split a surrogate pair at the truncation boundary", () => {
    // 2047 'x's + rocket emoji (2 UTF-16 code units) = 2049 code units.
    // On main, slice(0, 2048) cuts between the pair, leaving an orphan high
    // surrogate (U+D83D) at the end.
    //
    // truncateUtf16Safe detects the boundary split and backs off by one code
    // unit (returning 2047 chars) so the partial emoji is dropped cleanly.
    const input = `${"x".repeat(2047)}\u{1F680}`;
    const result = normalizeDiagnosticsReason(input);
    expect(result).toBeDefined();
    // truncateUtf16Safe backs off by one to avoid the split: 2048 → 2047
    expect(result!.length).toBe(2047);
    // The final code unit must not be an orphan high surrogate
    const lastCode = result!.codePointAt(result!.length - 1);
    expect(lastCode).toBe(0x78); // 'x'
  });
});

describe("formatCodexErrorForDisplay", () => {
  it("formats short error text without truncation", () => {
    const result = formatCodexErrorForDisplay("simple error");
    expect(result.length).toBeGreaterThan(0);
  });

  it("does not split a surrogate pair at the 500-char error boundary", () => {
    // 499 'x's + rocket emoji (2 UTF-16 code units) = 501 code units.
    // On main, formatCodexTextForDisplay preserves the emoji, then
    // .slice(0, 500) cuts between the surrogate pair, leaving an orphan
    // high surrogate that passes through escapeCodexChatText unchanged.
    //
    // truncateUtf16Safe detects the boundary split and backs off, dropping
    // the partial emoji cleanly.
    const input = `${"x".repeat(499)}\u{1F680}`;
    const result = formatCodexErrorForDisplay(input);

    // The result must not contain an orphan surrogate. Check every code
    // point — none may be in the surrogate range.
    for (const ch of result) {
      const cp = ch.codePointAt(0);
      expect(cp != null && (cp < 0xd800 || cp > 0xdfff)).toBe(true);
    }
  });
});
