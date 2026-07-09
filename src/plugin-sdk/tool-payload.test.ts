// Tool payload tests cover model tool-call schema conversion and compatibility payloads.
import { describe, expect, it } from "vitest";
import {
  normalizePlainTextToolCallStreamEvents,
  type PlainTextToolCallNameMatcher,
} from "../../packages/tool-call-repair/src/index.js";
import {
  extractToolPayload,
  parseStandalonePlainTextToolCallBlocks,
  stripPlainTextToolCallBlocks,
  type ToolPayloadCarrier,
} from "./tool-payload.js";

describe("extractToolPayload", () => {
  it("returns undefined for missing results", () => {
    expect(extractToolPayload(undefined)).toBeUndefined();
    expect(extractToolPayload(null)).toBeUndefined();
  });

  it("prefers explicit details payloads", () => {
    expect(
      extractToolPayload({
        details: { ok: true },
        content: [{ type: "text", text: '{"ignored":true}' }],
      }),
    ).toEqual({ ok: true });
  });

  it("parses JSON text blocks and falls back to raw text, content, or the whole result", () => {
    expect(
      extractToolPayload({
        content: [
          { type: "image", url: "https://example.com/a.png" },
          { type: "text", text: '{"ok":true,"count":2}' },
        ],
      }),
    ).toEqual({ ok: true, count: 2 });

    expect(
      extractToolPayload({
        content: [{ type: "text", text: "not json" }],
      }),
    ).toBe("not json");

    const content = [{ type: "image", url: "https://example.com/a.png" }];
    expect(
      extractToolPayload({
        content,
      }),
    ).toBe(content);

    const result = { status: "ok" } as ToolPayloadCarrier & { status: string };
    expect(extractToolPayload(result)).toBe(result);
  });
});

describe("parseStandalonePlainTextToolCallBlocks", () => {
  it("parses bracketed local-model tool blocks", () => {
    const raw = ["[read]", '{"path":"/tmp/file.txt","line_start":1}', "[END_TOOL_REQUEST]"].join(
      "\n",
    );
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "read",
        arguments: { path: "/tmp/file.txt", line_start: 1 },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses Harmony commentary tool calls", () => {
    const raw = 'commentary to=read code {"path":"/path/to/file","line_start":1,"line_end":400}';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "read",
        arguments: { path: "/path/to/file", line_start: 1, line_end: 400 },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses Harmony marker-wrapped tool calls", () => {
    const raw = '<|channel|>commentary to=read code<|message|>{"path":"/tmp/file.txt"}<|call|>';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "read",
        arguments: { path: "/tmp/file.txt" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses Grok-style bracketed tool calls", () => {
    const firstRaw = '[tool:read] {"path":"/app/skills/meme-maker/SKILL.md"}';
    const secondRaw = '[tool:message] {"action":"send","channel":"channel:123","message":"done"}';
    const raw = [firstRaw, "", secondRaw].join("\n");
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "read",
        arguments: { path: "/app/skills/meme-maker/SKILL.md" },
        start: 0,
        end: firstRaw.length,
        raw: firstRaw,
      },
      {
        name: "message",
        arguments: { action: "send", channel: "channel:123", message: "done" },
        start: firstRaw.length + 2,
        end: raw.length,
        raw: secondRaw,
      },
    ]);
  });

  it("parses serialized parameter XML tool calls", () => {
    const firstRaw = [
      "[tool:exec]",
      "<parameter=command>",
      'cat /proc/mounts 2>/dev/null | grep -i "libra|rav|openclaw" | head -20',
      "</parameter>",
      "</function>",
    ].join("\n");
    const secondRaw = [
      "<function=exec>",
      "<parameter=command>",
      'find / -maxdepth 4 -type d \\( -name "ravdb" -o -name "librav" \\) 2>/dev/null | head -20',
      "</parameter>",
      "</function>",
    ].join("\n");
    const raw = [firstRaw, "", secondRaw].join("\n");
    const blocks = parseStandalonePlainTextToolCallBlocks(raw, {
      allowedToolNames: ["exec"],
    });

    expect(blocks).toEqual([
      {
        name: "exec",
        arguments: {
          command: 'cat /proc/mounts 2>/dev/null | grep -i "libra|rav|openclaw" | head -20',
        },
        start: 0,
        end: firstRaw.length,
        raw: firstRaw,
      },
      {
        name: "exec",
        arguments: {
          command:
            'find / -maxdepth 4 -type d \\( -name "ravdb" -o -name "librav" \\) 2>/dev/null | head -20',
        },
        start: firstRaw.length + 2,
        end: raw.length,
        raw: secondRaw,
      },
    ]);
  });

  it("preserves whitespace inside serialized XML parameter values", () => {
    const raw = [
      "<function=write>",
      "<parameter=content>",
      "  first line",
      "  second line",
      "",
      "</parameter>",
      "</function>",
    ].join("\n");
    const blocks = parseStandalonePlainTextToolCallBlocks(raw, {
      allowedToolNames: ["write"],
    });

    expect(blocks?.[0]?.arguments).toEqual({
      content: "  first line\n  second line\n",
    });
  });

  it("rejects serialized XML parameter calls without a function close", () => {
    const raw = ["<function=exec>", "<parameter=command>", "pwd", "</parameter>"].join("\n");

    expect(
      parseStandalonePlainTextToolCallBlocks(raw, {
        allowedToolNames: ["exec"],
      }),
    ).toBeNull();
  });

  it("parses legacy tool-prefixed XML parameter calls without a function close", () => {
    const raw = ["[tool:exec]", "<parameter=command>", "pwd", "</parameter>"].join("\n");

    expect(
      parseStandalonePlainTextToolCallBlocks(raw, {
        allowedToolNames: ["exec"],
      }),
    ).toEqual([
      {
        arguments: { command: "pwd" },
        end: raw.length,
        name: "exec",
        raw,
        start: 0,
      },
    ]);
  });

  it("finds XML parameter close tags without lowercased string offsets", () => {
    const dottedCapitalI = "\u0130";
    const raw = [
      "<function=write>",
      "<parameter=content>",
      dottedCapitalI,
      "</parameter>",
      "</function>",
    ].join("\n");
    const blocks = parseStandalonePlainTextToolCallBlocks(raw, {
      allowedToolNames: ["write"],
    });

    expect(blocks?.[0]?.arguments).toEqual({ content: dottedCapitalI });
  });

  it("rejects XML parameter blocks whose cumulative payload exceeds the cap", () => {
    const firstParameter = ["<parameter=first>", "alpha", "</parameter>"].join("\n");
    const secondParameter = ["<parameter=second>", "beta", "</parameter>"].join("\n");
    const raw = ["<function=write>", firstParameter, secondParameter, "</function>"].join("\n");
    const maxPayloadBytes = Math.max(firstParameter.length, secondParameter.length) + 1;

    expect(
      parseStandalonePlainTextToolCallBlocks(raw, {
        allowedToolNames: ["write"],
        maxPayloadBytes,
      }),
    ).toBeNull();
  });

  it("counts serialized XML parameter payload limits in UTF-8 bytes", () => {
    const parameter = ["<parameter=content>", "é".repeat(20), "</parameter>"].join("\n");
    const raw = ["<function=write>", parameter, "</function>"].join("\n");
    expect(parameter.length).toBeLessThan(64);
    expect(new TextEncoder().encode(parameter).byteLength).toBeGreaterThan(64);

    expect(
      parseStandalonePlainTextToolCallBlocks(raw, {
        allowedToolNames: ["write"],
        maxPayloadBytes: 64,
      }),
    ).toBeNull();
  });

  it("counts serialized JSON payload limits in UTF-8 bytes", () => {
    const payload = JSON.stringify({ content: "é".repeat(20) });
    const raw = ["[write]", payload, "[/write]"].join("\n");
    expect(payload.length).toBeLessThan(48);
    expect(new TextEncoder().encode(payload).byteLength).toBeGreaterThan(48);

    expect(
      parseStandalonePlainTextToolCallBlocks(raw, {
        allowedToolNames: ["write"],
        maxPayloadBytes: 48,
      }),
    ).toBeNull();
  });

  it("respects allowed tool names for Harmony calls", () => {
    const blocks = parseStandalonePlainTextToolCallBlocks(
      'commentary to=write code {"path":"/tmp/file.txt","content":"x"}',
      { allowedToolNames: ["read"] },
    );

    expect(blocks).toBeNull();
  });

  // JSON-format plain-text tool calls

  it("parses flat JSON tool calls with name + arguments", () => {
    const raw = '{"name":"get_weather","arguments":{"location":"Paris"}}';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "get_weather",
        arguments: { location: "Paris" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses JSON tool calls with function wrapper", () => {
    const raw = '{"function":{"name":"get_weather","arguments":{"location":"Paris"}}}';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "get_weather",
        arguments: { location: "Paris" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses JSON tool calls with type field", () => {
    const raw = '{"name":"get_weather","type":"tool_call","parameters":{"location":"Paris"}}';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "get_weather",
        arguments: { location: "Paris" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("parses OpenAI-style tool_calls array wrapper", () => {
    const raw = JSON.stringify({
      tool_calls: [{ function: { name: "get_weather", arguments: { location: "Paris" } } }],
    });
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "get_weather",
        arguments: { location: "Paris" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("promotes every entry in a multi-call OpenAI-style tool_calls wrapper", () => {
    const raw = JSON.stringify({
      tool_calls: [
        { function: { name: "get_weather", arguments: { location: "Paris" } } },
        { function: { name: "get_time", arguments: { timezone: "UTC" } } },
      ],
    });
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toHaveLength(2);
    expect(blocks![0]).toEqual({
      name: "get_weather",
      arguments: { location: "Paris" },
      start: 0,
      end: raw.length,
      raw,
    });
    expect(blocks![1]).toEqual({
      name: "get_time",
      arguments: { timezone: "UTC" },
      start: 0,
      end: raw.length,
      raw,
    });
  });

  it("parses JSON tool calls with stringified arguments", () => {
    const raw = '{"name":"get_weather","arguments":"{\\"location\\":\\"Paris\\"}"}';
    const blocks = parseStandalonePlainTextToolCallBlocks(raw);

    expect(blocks).toEqual([
      {
        name: "get_weather",
        arguments: { location: "Paris" },
        start: 0,
        end: raw.length,
        raw,
      },
    ]);
  });

  it("rejects JSON tool calls not in allowedToolNames", () => {
    expect(
      parseStandalonePlainTextToolCallBlocks(
        '{"name":"get_weather","arguments":{"location":"Paris"}}',
        { allowedToolNames: ["read"] },
      ),
    ).toBeNull();
  });

  it("rejects mixed JSON + prose text", () => {
    expect(
      parseStandalonePlainTextToolCallBlocks(
        'Hello, let me call {"name":"get_weather","arguments":{"location":"Paris"}} for you.',
      ),
    ).toBeNull();
  });

  it("rejects plain JSON objects without tool-call shape", () => {
    expect(parseStandalonePlainTextToolCallBlocks('{"foo":"bar"}')).toBeNull();
  });

  it("rejects JSON tool calls whose UTF-8 byte length exceeds the cap", () => {
    // Each CJK character is 3 bytes in UTF-8; a small code-unit limit lets many
    // multibyte characters slip past findJsonObjectEnd but should be caught by
    // the Buffer.byteLength check in parseJsonToolCallBlocksAt.
    const multibytePayload = "测".repeat(2_000);
    const raw = JSON.stringify({ name: "get_weather", arguments: { location: multibytePayload } });
    // 6_000 < raw.length (code units) so findJsonObjectEnd allows it,
    // but Buffer.byteLength ≈ 6_000 + 3 × 2_000 = 12_000, well over 6k.
    expect(parseStandalonePlainTextToolCallBlocks(raw, { maxPayloadBytes: 6_000 })).toBeNull();
  });
});

describe("stripPlainTextToolCallBlocks", () => {
  it("strips standalone bracketed local-model blocks", () => {
    expect(
      stripPlainTextToolCallBlocks(
        ["before", "[read]", '{"path":"/tmp/file.txt"}', "[END_TOOL_REQUEST]", "after"].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("strips standalone Harmony tool calls", () => {
    expect(
      stripPlainTextToolCallBlocks(
        'before\ncommentary to=read code {"path":"/tmp/file.txt"}\nafter',
      ),
    ).toBe("before\nafter");
  });

  it("strips standalone Grok-style tool calls", () => {
    expect(
      stripPlainTextToolCallBlocks(
        [
          "before",
          '[tool:read] {"path":"/tmp/file.txt"}',
          '[tool:message] {"action":"send","message":"[tool:read] {\\"path\\":\\"/tmp/file.txt\\"}"}',
          "after",
        ].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("strips serialized tool calls with parameter XML blocks", () => {
    expect(
      stripPlainTextToolCallBlocks(
        [
          "before",
          "[tool:exec]",
          "<parameter=command>",
          'cat /proc/mounts 2>/dev/null | grep -i "libra|rav|openclaw" | head -20',
          "</parameter>",
          "</function>",
          "",
          "<function=exec>",
          "<parameter=command>",
          'find / -maxdepth 4 -type d \\( -name "ravdb" -o -name "librav" \\) 2>/dev/null | head -20',
          "</parameter>",
          "<parameter=timeout_ms>",
          "1000",
          "</parameter>",
          "</function>",
          "after",
        ].join("\n"),
      ),
    ).toBe("before\n\nafter");
  });

  it("keeps legacy bracketed XML parameter blocks scrubbed", () => {
    expect(
      stripPlainTextToolCallBlocks(
        [
          "before",
          "[exec]",
          "<parameter=command>",
          "pwd",
          "</parameter>",
          "</function>",
          "after",
        ].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("preserves incomplete XML parameter blocks when stripping visible text", () => {
    const text = ["before", "[exec]", "<parameter=command>", "pwd", "</parameter>", "after"].join(
      "\n",
    );

    expect(stripPlainTextToolCallBlocks(text)).toBe(text);
  });

  it("strips legacy tool-prefixed XML parameter blocks without a function close", () => {
    expect(
      stripPlainTextToolCallBlocks(
        ["before", "[tool:exec]", "<parameter=command>", "pwd", "</parameter>", "after"].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("strips oversized XML parameter tool calls without promoting them", () => {
    const largeValue = "x".repeat(140_000);
    const block = [
      "<function=write>",
      "<parameter=first>",
      largeValue,
      "</parameter>",
      "<parameter=second>",
      largeValue,
      "</parameter>",
      "</function>",
    ].join("\n");

    expect(
      parseStandalonePlainTextToolCallBlocks(block, {
        allowedToolNames: ["write"],
      }),
    ).toBeNull();
    expect(stripPlainTextToolCallBlocks(["before", block, "after"].join("\n"))).toBe(
      "before\nafter",
    );
  });

  it("strips standalone JSON-format tool calls", () => {
    expect(
      stripPlainTextToolCallBlocks(
        ["before", '{"name":"get_weather","arguments":{"location":"Paris"}}', "after"].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("strips OpenAI-style tool_calls JSON wrapper", () => {
    expect(
      stripPlainTextToolCallBlocks(
        [
          "before",
          JSON.stringify({
            tool_calls: [{ function: { name: "get_weather", arguments: { location: "Paris" } } }],
          }),
          "after",
        ].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("strips multi-call OpenAI-style tool_calls JSON wrapper", () => {
    expect(
      stripPlainTextToolCallBlocks(
        [
          "before",
          JSON.stringify({
            tool_calls: [
              { function: { name: "get_weather", arguments: { location: "Paris" } } },
              { function: { name: "get_time", arguments: { timezone: "UTC" } } },
            ],
          }),
          "after",
        ].join("\n"),
      ),
    ).toBe("before\nafter");
  });

  it("preserves ordinary standalone JSON that is not a tool call", () => {
    const text = ["before", '{"foo":"bar"}', "after"].join("\n");
    expect(stripPlainTextToolCallBlocks(text)).toBe(text);
  });

  it("preserves JSON that looks like a tool call in mixed prose", () => {
    const text = 'Here is some data: {"name":"get_weather","arguments":{"location":"Paris"}}';
    expect(stripPlainTextToolCallBlocks(text)).toBe(text);
  });
});

describe("normalizePlainTextToolCallStreamEvents JSON buffering", () => {
  function createMatcher(toolNames: string[]): PlainTextToolCallNameMatcher {
    const set = new Set(toolNames);
    return {
      hasExactName(name: string) {
        return set.has(name);
      },
      hasNamePrefix(prefix: string) {
        return toolNames.some((n) => n.startsWith(prefix));
      },
    };
  }

  // Yields text character-by-character as text_delta events, followed by text_end,
  // to exercise the incremental stream buffering path where each byte arrives separately.
  async function* textCharStream(text: string): AsyncIterable<unknown> {
    for (const ch of text) {
      yield { type: "text_delta", delta: ch, contentIndex: 0 };
    }
    yield { type: "text_end", contentIndex: 0 };
  }

  it("does not buffer ordinary complete JSON that is not a tool call", async () => {
    const matcher = createMatcher(["get_weather", "read"]);
    const source = textCharStream('{"name":"John"}');

    const events: unknown[] = [];
    for await (const event of normalizePlainTextToolCallStreamEvents(source, {
      matcher,
      createPromotedToolCallEvents: () => [],
      normalizeDoneMessage: () => undefined,
    })) {
      events.push(event);
    }

    // The complete JSON `{"name":"John"}` is validated by hasJsonToolCallPrefix
    // when '}' arrives: "John" is not a known tool name → "impossible" →
    // buffered deltas are flushed immediately. Every character arrives as a
    // text_delta event.
    const textDeltas = events.filter((e) => (e as Record<string, unknown>).type === "text_delta");
    const text = textDeltas.map((e) => (e as Record<string, unknown>).delta).join("");
    expect(text).toBe('{"name":"John"}');
  });

  it("promotes valid JSON tool-call text at done without emitting raw text deltas", async () => {
    const matcher = createMatcher(["get_weather"]);
    const toolCallText = '{"name":"get_weather","arguments":{"location":"Paris"}}';

    async function* sourceWithDone(): AsyncIterable<unknown> {
      for (const ch of toolCallText) {
        yield { type: "text_delta", delta: ch, contentIndex: 0 };
      }
      yield { type: "text_end", contentIndex: 0 };
      yield {
        type: "done",
        reason: "stop",
        message: { role: "assistant", content: toolCallText },
      };
    }

    const textDeltas: string[] = [];
    let promotedCount = 0;
    for await (const event of normalizePlainTextToolCallStreamEvents(sourceWithDone(), {
      matcher,
      createPromotedToolCallEvents: () => {
        promotedCount += 1;
        return [];
      },
      normalizeDoneMessage: () => ({
        kind: "promoted",
        message: { role: "assistant", content: toolCallText },
      }),
    })) {
      const record = event as Record<string, unknown>;
      if (record.type === "text_delta" && typeof record.delta === "string") {
        textDeltas.push(record.delta as string);
      }
    }

    // The valid tool-call JSON stays "possible" in the buffer and is consumed
    // by promotion at the done event. No raw text deltas leak, and
    // createPromotedToolCallEvents is called once.
    expect(textDeltas).toHaveLength(0);
    expect(promotedCount).toBe(1);
  });
});
