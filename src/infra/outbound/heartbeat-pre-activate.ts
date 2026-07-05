// Heartbeat plugin pre-activation resolves external channel plugins at startup
// so the heartbeat hot path can use allowBootstrap: false without dropping delivery.
import type { AgentDefaultsConfig } from "../../config/types.agent-defaults.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  normalizeDeliverableOutboundChannel,
  resolveOutboundChannelPlugin,
} from "./channel-resolution.js";

/** Resolves heartbeat channel plugins once at startup so the wake hot path can
 *  skip bootstrap without losing delivery for external plugin channels.
 *
 *  Heartbeat delivery target resolution intentionally avoids plugin bootstrap
 *  on the hot path (allowBootstrap: false, allowBundledFallback: false) because
 *  resolveRuntimePluginRegistry scans all installed plugins and can stall the
 *  wake loop. Pre-activation ensures any plugin-channel heartbeat target is
 *  already in the active registry before the first heartbeat tick runs. */
export function preactivateHeartbeatChannelPlugins(params: {
  cfg: OpenClawConfig;
  heartbeat?: AgentDefaultsConfig["heartbeat"];
}): void {
  const heartbeat = params.heartbeat ?? params.cfg.agents?.defaults?.heartbeat;
  const rawTarget = heartbeat?.target;
  if (!rawTarget || rawTarget === "none" || rawTarget === "last") {
    return;
  }
  if (typeof rawTarget !== "string") {
    return;
  }
  // Standard deliverable channels (telegram, discord, etc.) are already in the
  // bundled channel catalog and do not need bootstrap pre-activation.
  const normalized = normalizeDeliverableOutboundChannel(rawTarget);
  if (normalized) {
    return;
  }
  // Non-standard channel id — likely an external plugin channel. Resolve once
  // with bootstrap enabled so the plugin is loaded into the active registry
  // before the heartbeat wake loop starts.
  resolveOutboundChannelPlugin({
    channel: rawTarget,
    cfg: params.cfg,
    allowBootstrap: true,
  });
}
