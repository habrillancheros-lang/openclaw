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
 *  wake loop. Pre-activation ensures every effective heartbeat target the runner
 *  can schedule is already in the active registry before the first tick runs.
 *
 *  Covers both agents.defaults.heartbeat and per-agent agents.list[].heartbeat
 *  entries to match the effective configs resolveHeartbeatAgents schedules. */
export function preactivateHeartbeatChannelPlugins(params: {
  cfg: OpenClawConfig;
  heartbeat?: AgentDefaultsConfig["heartbeat"];
}): void {
  const cfg = params.cfg;
  const defaults = cfg.agents?.defaults?.heartbeat;
  const targets = new Set<string>();

  // Collect the default heartbeat target (or a direct override passed by caller).
  const effectiveDefault = params.heartbeat ?? defaults;
  if (isExternalPluginTarget(effectiveDefault?.target)) {
    targets.add(effectiveDefault.target);
  }

  // Collect per-agent heartbeat targets from agents.list entries. Per-agent
  // heartbeat blocks merge over defaults (see resolveHeartbeatConfig in the
  // runner), so we must pre-activate targets that appear in any effective
  // heartbeat config the runner can schedule.
  for (const entry of cfg.agents?.list ?? []) {
    const perAgentHeartbeat = entry?.heartbeat;
    if (!perAgentHeartbeat) {
      continue;
    }
    // Effective target: per-agent override wins, defaults fall back.
    // This mirrors resolveHeartbeatConfig: { ...defaults, ...overrides }.
    const effectiveTarget = perAgentHeartbeat.target ?? defaults?.target;
    if (isExternalPluginTarget(effectiveTarget)) {
      targets.add(effectiveTarget);
    }
  }

  for (const target of targets) {
    resolveOutboundChannelPlugin({
      channel: target,
      cfg,
      allowBootstrap: true,
    });
  }
}

function isExternalPluginTarget(rawTarget: unknown): rawTarget is string {
  if (!rawTarget || rawTarget === "none" || rawTarget === "last") {
    return false;
  }
  if (typeof rawTarget !== "string") {
    return false;
  }
  // Standard deliverable channels (telegram, discord, etc.) are already in the
  // bundled channel catalog and do not need bootstrap pre-activation.
  const normalized = normalizeDeliverableOutboundChannel(rawTarget);
  return !normalized;
}
