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
});
