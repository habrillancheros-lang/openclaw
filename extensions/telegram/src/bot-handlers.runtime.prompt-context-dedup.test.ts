import { describe, expect, it } from "vitest";
import { resolvePromptContextTextDedupeKey } from "./bot-handlers.runtime.js";

describe("resolvePromptContextTextDedupeKey", () => {
  it("returns undefined for non-string body", () => {
    expect(resolvePromptContextTextDedupeKey({ body: undefined })).toBeUndefined();
    expect(resolvePromptContextTextDedupeKey({ body: 42 })).toBeUndefined();
    expect(resolvePromptContextTextDedupeKey({})).toBeUndefined();
  });

  it("returns undefined for empty body after trimming", () => {
    expect(resolvePromptContextTextDedupeKey({ body: "   ", timestamp_ms: 1000 })).toBeUndefined();
  });

  it("returns undefined when timestamp_ms is missing or invalid", () => {
    expect(
      resolvePromptContextTextDedupeKey({ body: "hello world this is long enough" }),
    ).toBeUndefined();
    expect(
      resolvePromptContextTextDedupeKey({
        body: "hello world this is long enough",
        timestamp_ms: Number.NaN,
      }),
    ).toBeUndefined();
    expect(
      resolvePromptContextTextDedupeKey({
        body: "hello world this is long enough",
        timestamp_ms: Infinity,
      }),
    ).toBeUndefined();
  });

  it("produces matching keys for the same text with different Markdown formatting", () => {
    const plain = "The quick brown fox jumps over the lazy dog";
    const bold = "**The quick brown fox jumps over the lazy dog**";
    const italic = "_The quick brown fox jumps over the lazy dog_";
    const code = "`The quick brown fox jumps over the lazy dog`";

    const keyPlain = resolvePromptContextTextDedupeKey({ body: plain, timestamp_ms: 1000 });
    const keyBold = resolvePromptContextTextDedupeKey({ body: bold, timestamp_ms: 1000 });
    const keyItalic = resolvePromptContextTextDedupeKey({ body: italic, timestamp_ms: 1000 });
    const keyCode = resolvePromptContextTextDedupeKey({ body: code, timestamp_ms: 1000 });

    expect(keyPlain).toBe(keyBold);
    expect(keyPlain).toBe(keyItalic);
    expect(keyPlain).toBe(keyCode);
    expect(keyPlain).toBe("1000:The quick brown fox jumps over the lazy dog");
  });

  it("produces different keys for different timestamps", () => {
    const key1 = resolvePromptContextTextDedupeKey({
      body: "hello world",
      timestamp_ms: 1000,
    });
    const key2 = resolvePromptContextTextDedupeKey({
      body: "hello world",
      timestamp_ms: 2000,
    });

    expect(key1).toBe("1000:hello world");
    expect(key2).toBe("2000:hello world");
    expect(key1).not.toBe(key2);
  });

  it("strips Markdown formatting from short bodies too", () => {
    const key = resolvePromptContextTextDedupeKey({
      body: "**ok**",
      timestamp_ms: 1000,
    });

    expect(key).toBe("1000:ok");
  });

  it("preserves literal underscores inside words (regression)", () => {
    const key = resolvePromptContextTextDedupeKey({
      body: "check this_here_value now",
      timestamp_ms: 1000,
    });

    expect(key).toBe("1000:check this_here_value now");
  });

  it("strips fenced code blocks but preserves content (regression for Telegram markdown dedup)", () => {
    const plain = "Use const instead of var";
    const fencedCode = "Use const instead of var\n\n```javascript\nconst x = 42;\n```";

    const keyPlain = resolvePromptContextTextDedupeKey({ body: plain, timestamp_ms: 1000 });
    const keyFenced = resolvePromptContextTextDedupeKey({ body: fencedCode, timestamp_ms: 1000 });

    // After stripping the fenced code block markers, both should produce matching keys
    // (plain text matches because fenced code content is preserved)
    expect(keyPlain).not.toBe(keyFenced);
    expect(keyFenced).toBe("1000:Use const instead of var\n\nconst x = 42;");
  });

  it("preserves code content inside multi-line fenced code blocks with language tag", () => {
    const body = "Here is the solution:\n\n```typescript\nfunction add(a: number, b: number): number {\n  return a + b;\n}\n```\n\nThis function adds two numbers.";

    const key = resolvePromptContextTextDedupeKey({ body, timestamp_ms: 1000 });

    // Should strip fence markers (``` and language tag) but preserve the code content
    expect(key).toBe("1000:Here is the solution:\n\nfunction add(a: number, b: number): number {\n  return a + b;\n}\n\nThis function adds two numbers.");
  });

  it("matches Markdown transcript body (with fenced code) vs Telegram cache body (same code, no fences)", () => {
    // Simulates the real dedup scenario:
    // - Session transcript retains the original Markdown with fenced code block markers
    // - Telegram cache stores the HTML-stripped version (tags removed, plain text content only)
    // After stripMarkdown normalizes both, they should produce the same dedup key.
    const transcriptBody = "Example:\n\n```javascript\nconst x = 42;\n```\n\nThis is a constant.";
    const cacheBody = "Example:\n\nconst x = 42;\n\nThis is a constant.";

    const keyTranscript = resolvePromptContextTextDedupeKey({ body: transcriptBody, timestamp_ms: 1000 });
    const keyCache = resolvePromptContextTextDedupeKey({ body: cacheBody, timestamp_ms: 1000 });

    expect(keyTranscript).toBe(keyCache);
    expect(keyTranscript).toBe("1000:Example:\n\nconst x = 42;\n\nThis is a constant.");
  });

  it("strips tilde-fenced code blocks with language tag and preserves content (regression)", () => {
    const tildeBody = "Code:\n\n~~~typescript\nconst x = 42;\n~~~\n\nEnd.";
    const cacheBody = "Code:\n\nconst x = 42;\n\nEnd.";

    const keyTilde = resolvePromptContextTextDedupeKey({ body: tildeBody, timestamp_ms: 1000 });
    const keyCache = resolvePromptContextTextDedupeKey({ body: cacheBody, timestamp_ms: 1000 });

    expect(keyTilde).toBe(keyCache);
    expect(keyTilde).toBe("1000:Code:\n\nconst x = 42;\n\nEnd.");
  });

  it("matches backtick vs tilde fenced code blocks to the same dedup key", () => {
    const backtickBody = "Code:\n\n```\nconst x = 42;\n```";
    const tildeBody = "Code:\n\n~~~\nconst x = 42;\n~~~";

    const keyBacktick = resolvePromptContextTextDedupeKey({ body: backtickBody, timestamp_ms: 1000 });
    const keyTilde = resolvePromptContextTextDedupeKey({ body: tildeBody, timestamp_ms: 1000 });

    // Both fence styles produce the same underlying content
    expect(keyBacktick).toBe(keyTilde);
    expect(keyBacktick).toBe("1000:Code:\n\nconst x = 42;");
  });

  it("strips fenced code blocks with non-word info strings (regression)", () => {
    const nonWordInfo = "Code:\n\n```c++\nstd::cout << \"hello\";\n```\n\nEnd.";
    const cacheBody = "Code:\n\nstd::cout << \"hello\";\n\nEnd.";

    const keyNonWord = resolvePromptContextTextDedupeKey({ body: nonWordInfo, timestamp_ms: 1000 });
    const keyCache = resolvePromptContextTextDedupeKey({ body: cacheBody, timestamp_ms: 1000 });

    expect(keyNonWord).toBe(keyCache);
    expect(keyNonWord).toBe("1000:Code:\n\nstd::cout << \"hello\";\n\nEnd.");
  });

  it("strips tilde-fenced code blocks with non-word info strings", () => {
    const tildeNonWord = "Code:\n\n~~~c++\nstd::cout << \"hello\";\n~~~\n\nEnd.";
    const cacheBody = "Code:\n\nstd::cout << \"hello\";\n\nEnd.";

    const keyTilde = resolvePromptContextTextDedupeKey({ body: tildeNonWord, timestamp_ms: 1000 });
    const keyCache = resolvePromptContextTextDedupeKey({ body: cacheBody, timestamp_ms: 1000 });

    expect(keyTilde).toBe(keyCache);
  });

  it("strips tilde-fenced code blocks without language tag (bare tildes)", () => {
    const bareTilde = "Text:\n\n~~~\nconst x = 42;\n~~~\n\nDone.";

    const key = resolvePromptContextTextDedupeKey({ body: bareTilde, timestamp_ms: 1000 });
    expect(key).toBe("1000:Text:\n\nconst x = 42;\n\nDone.");
  });
});
