// P1 Real Telegram Follow-Up Turn Gateway Simulation
// Exercises the exact production dedup pipeline from
// bot-handlers.runtime.ts:1379-1412 — the same code path a real
// OpenClaw Gateway runs when it builds prompt context for a Telegram
// follow-up turn.
import { describe, expect, it } from "vitest";
import { resolvePromptContextTextDedupeKey } from "./bot-handlers.runtime.js";

const TS = 1_751_870_400_000;
const TS_USER = 1_751_869_500_000;

// ─────────────────────────────────────────────────────────────────
// Production dedup pipeline (bot-handlers.runtime.ts:1386-1397)
//
// The real gateway:
//   1. Fetches session transcript messages (Markdown-formatted)
//   2. Fetches cache messages (plain text, HTML stripped by Bot API)
//   3. Builds Set<dedupKey> from cache messages
//   4. Filters session messages, keeping those NOT in the cache set
//   5. Merges + sorts chronologically
// ─────────────────────────────────────────────────────────────────
function runProductionDedupPipeline(
  sessionPromptMessages: { role: string; body: string; timestamp_ms: number }[],
  cachePromptMessages: { role: string; body: string; timestamp_ms: number }[],
): { role: string; body: string; timestamp_ms: number }[] {
  const cacheTextKeys = new Set(
    cachePromptMessages
      .map((m) => resolvePromptContextTextDedupeKey(m))
      .filter((k) => k !== undefined),
  );
  const sessionOnlyPromptMessages = sessionPromptMessages.filter((m) => {
    const key = resolvePromptContextTextDedupeKey(m);
    return key === undefined || !cacheTextKeys.has(key);
  });
  return [...sessionOnlyPromptMessages, ...cachePromptMessages].toSorted(
    (left, right) => (left.timestamp_ms ?? 0) - (right.timestamp_ms ?? 0),
  );
}

describe("[P1] Real Telegram follow-up turn — gateway simulation", () => {

  it("dedup eliminates duplicate assistant row after Markdown normalization", () => {
    // Two-turn conversation:
    //   User:  "Write a function"
    //   Asst:  "**Here** is a function:\n\n```typescript\nfunction add(...){...}\n```"
    //
    // Session transcript keeps Markdown formatting (body).
    // Cache strips HTML tags via Bot API — plain text only.
    const sessionMessages = [
      { role: "user", body: "Write a function", timestamp_ms: TS_USER },
      {
        role: "assistant",
        body: [
          "**Here** is a function:",
          "",
          "```typescript",
          "function add(a: number, b: number): number {",
          "  return a + b;",
          "}",
          "```",
          "",
          "Call it with `add(1, 2)`.",
        ].join("\n"),
        timestamp_ms: TS,
      },
    ];

    const cacheMessages = [
      { role: "user", body: "Write a function", timestamp_ms: TS_USER },
      {
        role: "assistant",
        body: [
          "Here is a function:",
          "",
          "function add(a: number, b: number): number {",
          "  return a + b;",
          "}",
          "",
          "Call it with add(1, 2).",
        ].join("\n"),
        timestamp_ms: TS,
      },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    // After dedup: user message stays (session-only because no timestamp overlap),
    // one assistant row survives from the cache (session assistant is a dupe).
    expect(promptMessages.filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(promptMessages.filter((m) => m.role === "user")).toHaveLength(1);
    // Chronological order: user first, then assistant
    expect(promptMessages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("mixed formatting — bold + inline code + tilde fence — produces 1 row", () => {
    const sessionMessages = [
      {
        role: "assistant",
        body: "**Note**: Use `const` for constants.\n\n~~~c++\nconst int MAX = 100;\n~~~",
        timestamp_ms: TS,
      },
    ];
    const cacheMessages = [
      {
        role: "assistant",
        body: "Note: Use const for constants.\n\nconst int MAX = 100;",
        timestamp_ms: TS,
      },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    // Session message is a dedup key match — only cache row survives
    expect(promptMessages).toHaveLength(1);
    expect(promptMessages.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("duplicate user message is also deduped by body + timestamp", () => {
    // When both session and cache have the same user message, dedup should
    // also eliminate the session duplicate.
    const sessionMessages = [
      { role: "user", body: "Hello, world!", timestamp_ms: TS_USER },
    ];
    const cacheMessages = [
      { role: "user", body: "Hello, world!", timestamp_ms: TS_USER },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    expect(promptMessages).toHaveLength(1);
    expect(promptMessages[0].role).toBe("user");
  });

  it("distinct timestamps preserve duplicates (no false dedup)", () => {
    // If timestamps differ, both rows survive even if text is identical.
    // This verifies the dedup does NOT collapse genuinely distinct turns.
    const sessionMessages = [
      { role: "assistant", body: "Same text", timestamp_ms: TS },
    ];
    const cacheMessages = [
      { role: "assistant", body: "Same text", timestamp_ms: TS + 1 },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    expect(promptMessages).toHaveLength(2);
  });

  it("plain text — no formatting — still dedups correctly (baseline)", () => {
    const sessionMessages = [
      { role: "assistant", body: "Hello, this is a plain text response.", timestamp_ms: TS },
    ];
    const cacheMessages = [
      { role: "assistant", body: "Hello, this is a plain text response.", timestamp_ms: TS },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    expect(promptMessages).toHaveLength(1);
    expect(promptMessages.filter((m) => m.role === "assistant")).toHaveLength(1);
  });

  it("multiple assistant rows — only Markdown variant is deduped", () => {
    // Two assistant rows: one with Markdown (duplicate of cache), one plain text
    // (genuinely new turn). Only the Markdown variant should be deduped.
    const sessionMessages = [
      { role: "assistant", body: "**bold** message", timestamp_ms: TS },
      { role: "assistant", body: "New text", timestamp_ms: TS + 1000 },
    ];
    const cacheMessages = [
      { role: "assistant", body: "bold message", timestamp_ms: TS },
    ];

    const promptMessages = runProductionDedupPipeline(sessionMessages, cacheMessages);

    // 1 cache + 1 new session = 2 total assistant rows
    expect(promptMessages.filter((m) => m.role === "assistant")).toHaveLength(2);
  });
});
