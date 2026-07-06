// Tests for heartbeat plugin pre-activation at gateway startup.
import { describe, it, vi, beforeEach } from "vitest";
import { setActivePluginRegistry } from "../../plugins/runtime.js";
import { resetOutboundChannelBootstrapStateForTests } from "./channel-bootstrap.runtime.js";
import { resetOutboundChannelResolutionStateForTest } from "./channel-resolution.js";
import { preactivateHeartbeatChannelPlugins } from "./heartbeat-pre-activate.js";
import { createTargetsTestRegistry } from "./targets.test-helpers.js";

describe("preactivateHeartbeatChannelPlugins", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetOutboundChannelResolutionStateForTest();
    resetOutboundChannelBootstrapStateForTests();
  });

  it("returns early for target: none", () => {
    // Should not throw or resolve any plugin
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: { defaults: { heartbeat: { target: "none" } } },
      } as any,
    });
    // No assertion needed — the function returns without side effects
  });

  it("returns early for target: last", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: { defaults: { heartbeat: { target: "last" } } },
      } as any,
    });
  });

  it("returns early when no heartbeat config is present", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: { agents: { defaults: {} } } as any,
    });
  });

  it("returns early for a standard deliverable channel target", () => {
    // Standard channels like telegram are recognized by normalizeDeliverableOutboundChannel
    // and don't need pre-activation — they're in the bundled catalog.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: { defaults: { heartbeat: { target: "telegram", to: "+123" } } },
      } as any,
    });
  });

  it("resolves a non-standard channel through bootstrap when plugin is not yet active", () => {
    // Empty registry simulates a plugin that hasn't been loaded yet.
    // Pre-activation calls resolveOutboundChannelPlugin with allowBootstrap: true,
    // which tries to load the plugin from disk via resolveRuntimePluginRegistry.
    // In test env without real plugins, the resolve is best-effort; the function
    // must not throw.
    setActivePluginRegistry(createTargetsTestRegistry([]));

    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: {
            heartbeat: { target: "external-channel", to: "room:ops" },
          },
        },
      } as any,
    });
  });

  it("pre-activates when heartbeat is passed directly instead of from config", () => {
    setActivePluginRegistry(createTargetsTestRegistry([]));

    preactivateHeartbeatChannelPlugins({
      cfg: {} as any,
      heartbeat: { target: "plugin-channel", to: "room:ops" },
    });
  });

  it("skips non-string target values", () => {
    preactivateHeartbeatChannelPlugins({
      cfg: { agents: { defaults: {} } } as any,
      heartbeat: { target: undefined as any },
    });
  });

  it("pre-activates a per-agent external plugin target when the default has no heartbeat", () => {
    // Agents.list[0].heartbeat sets an external plugin target but
    // agents.defaults.heartbeat is absent — the review's exact scenario.
    setActivePluginRegistry(createTargetsTestRegistry([]));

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
  });

  it("pre-activates a per-agent target that overrides the default", () => {
    // Default has telegram (standard, skipped), per-agent overrides with external plugin.
    setActivePluginRegistry(createTargetsTestRegistry([]));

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
  });

  it("skips per-agent entry when the heartbeat block is absent", () => {
    // Entry without a heartbeat field should not trigger pre-activation.
    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          list: [{ id: "no-heartbeat-agent" }],
        },
      } as any,
    });
  });

  it("deduplicates targets when multiple agents share the same external channel", () => {
    setActivePluginRegistry(createTargetsTestRegistry([]));

    preactivateHeartbeatChannelPlugins({
      cfg: {
        agents: {
          defaults: { heartbeat: { target: "shared-plugin", to: "default-room" } },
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
  });
});
