// Tests for heartbeat plugin pre-activation at gateway startup.
import { describe, it, vi, beforeEach, expect } from "vitest";
import { preactivateHeartbeatChannelPlugins } from "./heartbeat-pre-activate.js";

const KNOWN_CHANNELS = new Set(["telegram", "discord", "whatsapp"]);

const mocks = vi.hoisted(() => ({
  normalizeChatChannelId: vi.fn(),
  isDeliverableMessageChannel: vi.fn(),
  normalizeMessageChannel: vi.fn(),
  resolveOutboundChannelPlugin: vi.fn(),
}));

vi.mock("../../channels/ids.js", () => ({
  normalizeChatChannelId: mocks.normalizeChatChannelId,
}));

vi.mock("../../utils/message-channel.js", () => ({
  isDeliverableMessageChannel: mocks.isDeliverableMessageChannel,
  normalizeMessageChannel: mocks.normalizeMessageChannel,
}));

vi.mock("./channel-resolution.js", () => ({
  resolveOutboundChannelPlugin: mocks.resolveOutboundChannelPlugin,
}));

describe("preactivateHeartbeatChannelPlugins", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Reflects the real contract: any non-empty normalized lowercase string
    // that is not the internal channel is deliverable, including unknown
    // external plugin ids preserved by normalizeMessageChannel.
    mocks.isDeliverableMessageChannel.mockImplementation((value: string) => {
      return typeof value === "string" && value.trim().length > 0;
    });
    // normalizeMessageChannel lowercases the raw channel id so mixed-case
    // external plugin targets are correctly classified. This mirrors the
    // production contract in normalizeMessageChannel which calls
    // normalizeOptionalLowercaseString.
    mocks.normalizeMessageChannel.mockImplementation((value?: string | null) => {
      if (!value) {
        return undefined;
      }
      return value.trim().toLowerCase();
    });
    // Only built-in channel ids are recognized by the bundled catalog;
    // external plugin channel ids return null so isExternalPluginTarget
    // correctly classifies them as needing preactivation.
    mocks.normalizeChatChannelId.mockImplementation((value?: string | null) => {
      const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
      return KNOWN_CHANNELS.has(normalized) ? normalized : null;
    });
    mocks.resolveOutboundChannelPlugin.mockReturnValue(undefined);
  });

  it("does not resolve any plugin for target: none", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: { defaults: { heartbeat: { target: "none" } } },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("does not resolve any plugin for target: last", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: { defaults: { heartbeat: { target: "last" } } },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("does not resolve any plugin when no heartbeat config is present", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: { agents: { defaults: {} } } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("does not resolve plugin for a standard deliverable channel target", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: { heartbeat: { target: "telegram", to: "+123" } },
        },
      } as any,
    });
    // Standard channels are in the bundled catalog — no bootstrap needed.
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("resolves an external plugin target with allowBootstrap: true", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "external-channel", to: "room:ops" },
          },
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "external-channel",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("pre-activates when heartbeat is passed directly instead of from config", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {} as any,
      heartbeat: { target: "plugin-channel", to: "room:ops" },
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "plugin-channel",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("pre-activates a merged targeted wake override that inherited to from agent config", () => {
    // Regression: targeted wakes merge the requesting heartbeat onto the
    // configured heartbeat (mergeRequestedHeartbeat: true). A raw override
    // like { target: "external-wake" } without `to` inherits `to` from the
    // agent's configured heartbeat. The merged effective heartbeat must be
    // preactivated — otherwise the no-bootstrap delivery resolver misses the
    // external plugin and drops delivery.
    preactivateHeartbeatChannelPlugins({
      cfg: {} as any,
      heartbeat: { target: "external-wake", to: "room:from-config" },
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "external-wake",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("skips non-string target values", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: { agents: { defaults: {} } } as any,
      heartbeat: { target: undefined as any },
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("pre-activates a per-agent external plugin target when the default has no heartbeat", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          list: [
            {
              id: "custom-agent",
              heartbeat: { target: "per-agent-plugin", to: "room:ops" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "per-agent-plugin",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("pre-activates a per-agent target that overrides the default", () => {
    // Default has telegram (standard, skipped), per-agent overrides with external.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: { heartbeat: { target: "telegram", to: "+123" } },
          list: [
            {
              id: "custom-agent",
              heartbeat: { target: "custom-channel", to: "room:ops" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "custom-channel",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("skips per-agent entry when the heartbeat block is absent", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          list: [{ id: "no-heartbeat-agent" }],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("deduplicates targets when multiple agents share the same external channel", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "shared-plugin", to: "default-room" },
          },
          list: [
            {
              id: "agent-a",
              heartbeat: { target: "shared-plugin", to: "room-a" },
            },
            {
              id: "agent-b",
              heartbeat: { target: "shared-plugin", to: "room-b" },
            },
          ],
        },
      } as any,
    });
    // Three config entries share the same external channel — one resolve call.
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "shared-plugin",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("skips the default external target when explicit per-agent heartbeats override scheduling", () => {
    // When any agent has an explicit heartbeat, the scheduler runs only the
    // per-agent merged configs — it does not schedule defaults as a standalone
    // target. Preactivation must match that: default "plugin-a" is skipped.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "plugin-a", to: "default-room" },
          },
          list: [
            {
              id: "agent-1",
              heartbeat: { target: "plugin-b", to: "room-b" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "plugin-b",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("does not pre-activate standard channels with a heartbeat override", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {} as any,
      heartbeat: { target: "discord", to: "channel:general" },
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("skips the default heartbeat when every is 0m (disabled)", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "external-channel", to: "room:ops", every: "0m" },
          },
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("skips a per-agent heartbeat when every is 0m (disabled)", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          list: [
            {
              id: "disabled-agent",
              heartbeat: { target: "external-channel", to: "room:ops", every: "0m" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("skips the default target when it has no recipient", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "external-channel" },
          },
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("pre-activates a per-agent target that inherits to from defaults", () => {
    // Per-agent overrides only target; to is inherited from defaults.
    // The default target itself is not preactivated because the explicit
    // per-agent heartbeat takes over scheduling.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "default-plugin", to: "room:default" },
          },
          list: [
            {
              id: "inherits-to-agent",
              heartbeat: { target: "agent-plugin" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "agent-plugin",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("skips a per-agent external target when it has no recipient", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          list: [
            {
              id: "agent-no-to",
              heartbeat: { target: "external-channel" },
            },
          ],
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("skips a heartbeat override when it has no recipient", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {} as any,
      heartbeat: { target: "external-channel" },
    });
    expect(mocks.resolveOutboundChannelPlugin).not.toHaveBeenCalled();
  });

  it("skips the default external target when a per-agent heartbeat overrides it", () => {
    // Regression: when explicit per-agent heartbeats exist, the scheduler
    // runs only the per-agent merged configs. The default external target
    // must not be bootstrapped if no scheduled heartbeat uses it.
    // Here agent "override-agent" uses heartbeat.config background-channel
    // while the default "unused-external-plugin" is overridden and unused.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: {
              target: "unused-external-plugin",
              to: "room:default",
            },
          },
          list: [
            {
              id: "override-agent",
              heartbeat: {
                target: "background-channel",
                to: "room:agent",
              },
            },
          ],
        },
      } as any,
    });
    // Only the per-agent target is preactivated; the unused default is skipped.
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "background-channel",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("pre-activates only per-agent targets that override a disabled default", () => {
    // Per-agent overrides both target AND every, so it is independently enabled
    // even though the default heartbeat is disabled.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "external-default", to: "room:default", every: "0m" },
          },
          list: [
            {
              id: "enabled-agent",
              heartbeat: {
                target: "external-agent",
                to: "room:agent",
                every: "15m",
              },
            },
          ],
        },
      } as any,
    });
    // Only the per-agent target with its own enabled interval should be resolved.
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "external-agent",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });

  it("pre-activates a mixed-case external plugin target", () => {
    // Regression: config validation lowercases installed plugin channel ids
    // before membership checks, so a mixed-case target like "Proof-Channel"
    // passes validation. isExternalPluginTarget must normalize before
    // deliverability classification so the target is not silently skipped.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "Proof-Channel", to: "room:ops" },
          },
        },
      } as any,
    });
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledTimes(1);
    expect(mocks.resolveOutboundChannelPlugin).toHaveBeenCalledWith({
      channel: "Proof-Channel",
      cfg: expect.anything(),
      allowBootstrap: true,
    });
  });
});
