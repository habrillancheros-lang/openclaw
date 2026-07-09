// Production import paths match the actual module (bot-message-dispatch.ts:58-60)
import {
  stripInlineDirectiveTagsForDelivery,
  stripMarkdown,
} from "openclaw/plugin-sdk/text-chunking";
// P1 Gateway Verification: production code path proof
// Uses the actual resolvePromptContextTextDedupeKey from the production module
import { describe, expect, it } from "vitest";
import { resolvePromptContextTextDedupeKey } from "./bot-handlers.runtime.js";

describe("[P1] Gateway verification: single assistant row after Markdown normalization", () => {
  // PATH 1: resolvePromptContextTextDedupeKey - used in bot-handlers.runtime.ts:1388-1393
  describe("resolvePromptContextTextDedupeKey", () => {
    const ts = 1_751_870_400_000;

    it("tilde fence + lang tag -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "Code:\n\n~~~typescript\nconst x = 42;\n~~~\n\nEnd.",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "Code:\n\nconst x = 42;\n\nEnd.",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
      // Only ONE assistant row injected: dedup eliminates the cache duplicate
    });

    it("backtick fence, non-word info (c++) -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "```c++\nstd::cout << 1;\n```",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "std::cout << 1;",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("mixed bold+code+fenced -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "**A**: `b`\n\n```\nx\n```\n\ndone",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "A: b\n\nx\n\ndone",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("multi-line ts function -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "Here:\n\n```typescript\nfunction add(a, b) {\n  return a + b;\n}\n```\n\nDone.",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "Here:\n\nfunction add(a, b) {\n  return a + b;\n}\n\nDone.",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("multiple code blocks -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "A:\n\n```js\na\n```\n\nB:\n\n```ts\nb\n```\n\nEnd",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "A:\n\na\n\nB:\n\nb\n\nEnd",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("tilde fence, non-word info (c#) -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "~~~c#\nConsole.Write(1);\n~~~",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "Console.Write(1);",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("backtick .tsx info string -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "```.tsx\nconst a = 1;\n```",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "const a = 1;",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });

    it("plain text baseline -> 1 row", () => {
      const sessionKey = resolvePromptContextTextDedupeKey({
        body: "Hello World",
        timestamp_ms: ts,
      });
      const cacheKey = resolvePromptContextTextDedupeKey({
        body: "Hello World",
        timestamp_ms: ts,
      });
      expect(sessionKey).toBe(cacheKey);
    });
  });

  // PATH 2: normalizePromptContextTimestampText equivalent - used in bot-message-dispatch.ts:1588-1594
  // Replicates the production closure: `stripMarkdown(stripInlineDirectiveTagsForDelivery(text).text).trim()`
  describe("normalizePromptContextTimestampText (stripMarkdown + stripInlineDirectiveTagsForDelivery)", () => {
    // Same signature and behavior as the production normalizePromptContextTimestampText helper.
    const normalize = (text: string): string =>
      stripMarkdown(stripInlineDirectiveTagsForDelivery(text).text).trim();

    it("tilde fence transcript matches cache", () => {
      expect(normalize("Code:\n\n~~~typescript\nconst x = 42;\n~~~\n\nEnd.")).toBe(
        normalize("Code:\n\nconst x = 42;\n\nEnd."),
      );
    });

    it("bold+code transcript matches cache", () => {
      expect(normalize("**Important**: Use `const` not `var`.")).toBe(
        normalize("Important: Use const not var."),
      );
    });

    it("fenced code transcript matches cache", () => {
      expect(normalize("Example:\n\n```javascript\nconst x = 42;\n```\n\nEnd.")).toBe(
        normalize("Example:\n\nconst x = 42;\n\nEnd."),
      );
    });

    it("tilde c# matches cache", () => {
      expect(normalize("~~~c#\nConsole.Write(1);\n~~~")).toBe(normalize("Console.Write(1);"));
    });
  });
});
