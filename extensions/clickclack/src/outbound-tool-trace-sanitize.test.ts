// ClickClack outbound must strip assistant internal tool-trace scaffolding
// before it reaches the wire (#90684). The sanitizer lives in the single sender
// chokepoint `sendClickClackText`, so these assertions inspect the exact text
// handed to the HTTP client for every delivery kind (channel quote-reply,
// thread reply, direct message) — the same call the inbound reply's custom
// `delivery.deliver` callback funnels through. A hook on `outbound.base` would
// NOT cover that callback, because ClickClack wires no durable route, so the
// core-outbound `sanitizeText` pass is never reached on the reply path.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendClickClackText } from "./outbound.js";
import type { CoreConfig } from "./types.js";

const createChannelMessage = vi.hoisted(() => vi.fn(async () => ({ id: "msg_out" })));
const createThreadReply = vi.hoisted(() => vi.fn(async () => ({ id: "msg_out" })));
const createDirectMessage = vi.hoisted(() => vi.fn(async () => ({ id: "msg_out" })));
const createDirectConversation = vi.hoisted(() => vi.fn(async () => ({ id: "dm_1" })));

vi.mock("./accounts.js", () => ({
  resolveClickClackAccount: () => ({
    baseUrl: "https://clickclack.example",
    token: "test-token",
    workspace: "wsp_1",
  }),
}));

vi.mock("./http-client.js", () => ({
  createClickClackClient: () => ({
    createChannelMessage,
    createThreadReply,
    createDirectMessage,
    createDirectConversation,
  }),
}));

vi.mock("./resolve.js", () => ({
  resolveWorkspaceId: async () => "wsp_1",
  resolveChannelId: async (_client: unknown, _workspaceId: string, id: string) => id,
}));

const cfg = {} as CoreConfig;

describe("clickclack outbound tool-trace sanitization", () => {
  beforeEach(() => {
    createChannelMessage.mockClear();
    createThreadReply.mockClear();
    createDirectMessage.mockClear();
    createDirectConversation.mockClear();
  });

  it("strips a compact tool-trace banner before a channel quote-reply hits the wire", async () => {
    await sendClickClackText({
      cfg,
      to: "channel:general",
      text: "Done.\n⚠️ 🛠️ `search repos (agent)` failed",
      replyToId: "msg_root",
    });

    expect(createChannelMessage).toHaveBeenCalledWith(
      "general",
      "Done.",
      expect.objectContaining({ quotedMessageId: "msg_root" }),
    );
  });

  it("strips the banner before a thread reply hits the wire", async () => {
    await sendClickClackText({
      cfg,
      to: "channel:general",
      text: "Done.\n⚠️ 🛠️ `search repos (agent)` failed",
      threadId: "msg_thread_root",
    });

    expect(createThreadReply).toHaveBeenCalledWith("msg_thread_root", "Done.", expect.anything());
  });

  it("strips leaked XML tool-call scaffolding before a direct message hits the wire", async () => {
    await sendClickClackText({
      cfg,
      to: "dm:usr_1",
      text: '<tool_call>{"name":"exec"}</tool_call>Deploy finished.',
    });

    expect(createDirectMessage).toHaveBeenCalledWith("dm_1", "Deploy finished.", expect.anything());
  });

  it("preserves ordinary assistant prose untouched", async () => {
    await sendClickClackText({
      cfg,
      to: "channel:general",
      text: "The pipeline has 3 open deals.",
    });

    expect(createChannelMessage).toHaveBeenCalledWith(
      "general",
      "The pipeline has 3 open deals.",
      expect.anything(),
    );
  });

  it("suppresses the send when a reply is entirely scaffolding (no empty request)", async () => {
    // ClickClack rejects empty bodies, so an all-scaffolding reply that
    // sanitizes to nothing must skip the transport call and report no message id
    // rather than issue a request the server refuses.
    const result = await sendClickClackText({
      cfg,
      to: "channel:general",
      text: "⚠️ 🛠️ `search repos (agent)` failed",
      replyToId: "msg_root",
    });

    expect(result.messageId).toBeUndefined();
    expect(createChannelMessage).not.toHaveBeenCalled();
    expect(createThreadReply).not.toHaveBeenCalled();
    expect(createDirectMessage).not.toHaveBeenCalled();
  });
});
