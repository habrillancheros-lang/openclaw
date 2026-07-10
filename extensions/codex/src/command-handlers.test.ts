// Codex tests cover command handler behavior.
import { describe, expect, it } from "vitest";
import { normalizeDiagnosticsReason } from "./command-handlers.js";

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
    // 2047 'x's + '🚀' = 2049 chars. On main, normalized.slice(0, 2048)
    // cuts between the surrogate pair, leaving an orphan high surrogate.
    const input = `${"x".repeat(2047)}🚀`;
    const result = normalizeDiagnosticsReason(input);
    expect(result).not.toContain("�");
    const lastCode = result!.codePointAt(result!.length - 1);
    const isHighSurrogate = lastCode != null && lastCode >= 0xd800 && lastCode <= 0xdbff;
    expect(isHighSurrogate).toBe(false);
  });
});
