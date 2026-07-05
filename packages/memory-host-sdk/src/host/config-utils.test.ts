// Memory Host SDK tests cover config utils behavior.
import { describe, expect, it } from "vitest";
import { parseDurationMs, resolveMemorySearchConfig } from "./config-utils.js";

describe("memory search config", () => {
  it("keeps remember across conversations off by default", () => {
    expect(resolveMemorySearchConfig({}, "main")).toMatchObject({
      enabled: true,
      rememberAcrossConversations: false,
    });
  });

  it("resolves remember across conversations with per-assistant precedence", () => {
    const cfg = {
      agents: {
        defaults: {
          memorySearch: { rememberAcrossConversations: true },
        },
        list: [
          {
            id: "shared",
            memorySearch: { rememberAcrossConversations: false },
          },
        ],
      },
    };

    expect(resolveMemorySearchConfig(cfg, "personal")?.rememberAcrossConversations).toBe(true);
    expect(resolveMemorySearchConfig(cfg, "shared")?.rememberAcrossConversations).toBe(false);
  });
});

describe("parseDurationMs", () => {
  it("parses decimal durations into milliseconds", () => {
    expect(parseDurationMs("1.5s")).toBe(1_500);
    expect(parseDurationMs("1h30m")).toBe(5_400_000);
  });

  it("rejects unsafe millisecond results", () => {
    expect(() => parseDurationMs("9007199254740993ms")).toThrow(/invalid duration/u);
    expect(() => parseDurationMs("9007199254740990ms10ms")).toThrow(/invalid duration/u);
  });
});
