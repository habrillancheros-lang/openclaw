// Heartbeat plugin pre-activation resolves external channel plugins at startup
// so the heartbeat hot path can use allowBootstrap: false without dropping delivery.
import { normalizeChatChannelId } from "../../channels/ids.js";
import type { AgentDefaultsConfig } from "../../config/types.agent-defaults.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  isDeliverableMessageChannel,
  normalizeMessageChannel,
} from "../../utils/message-channel.js";
import { resolveHeartbeatIntervalMs } from "../heartbeat-summary.js";
import { resolveOutboundChannelPlugin } from "./channel-resolution.js";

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
 *  entries to match the effective configs resolveHeartbeatAgents schedules.
 *
 *  Skips disabled heartbeat configs (every: "0m") and explicit external targets
 *  without a recipient (no to) because those targets will never be delivered by
 *  the heartbeat runner. */
export function preactivateHeartbeatChannelPlugins(params: {
  cfg: OpenClawConfig;
  heartbeat?: AgentDefaultsConfig["heartbeat"];
}): void {
  const cfg = params.cfg;
  const targets = new Set<string>();

  // Direct heartbeat override (e.g. cron/manual wake) — always preactivate
  // if the target is external and has a recipient. The caller already
  // validated the wake is active, so no interval check is needed.
  if (params.heartbeat) {
    if (isExternalPluginTarget(params.heartbeat.target) && params.heartbeat.to?.trim()) {
      targets.add(params.heartbeat.target);
    }
    for (const target of targets) {
      resolveOutboundChannelPlugin({ channel: target, cfg, allowBootstrap: true });
    }
    return;
  }

  // Config-scan path (startup/reload): only preactivate enabled heartbeat
  // configs with deliverable external-plugin recipients. Mirrors the
  // scheduling loop in updateConfig which skips agents with interval === 0.
  const defaults = cfg.agents?.defaults?.heartbeat;
  const hasExplicitAgents = (cfg.agents?.list ?? []).some((entry) => Boolean(entry?.heartbeat));

  // When any agent has an explicit heartbeat config, resolveHeartbeatAgents
  // schedules only those merged per-agent entries — it does not schedule
  // agents.defaults.heartbeat as a standalone target. Skip the standalone
  // default target in that case so we don't bootstrap a plugin that no
  // scheduled heartbeat will use.
  if (!hasExplicitAgents) {
    if (
      isExternalPluginTarget(defaults?.target) &&
      resolveHeartbeatIntervalMs(cfg, undefined, defaults) &&
      defaults?.to?.trim()
    ) {
      targets.add(defaults.target);
    }
  }

  for (const entry of cfg.agents?.list ?? []) {
    const hb = entry?.heartbeat;
    if (!hb) {
      continue;
    }
    // Effective target and recipient: per-agent override wins, defaults fall back.
    const effectiveTarget = hb.target ?? defaults?.target;
    const effectiveTo = hb.to ?? defaults?.to;
    if (
      isExternalPluginTarget(effectiveTarget) &&
      resolveHeartbeatIntervalMs(cfg, undefined, hb) &&
      effectiveTo?.trim()
    ) {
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
  // Config validation accepts heartbeat targets case-insensitively by
  // lowercasing installed plugin channel ids before membership checks.
  // Normalize before classification so a mixed-case target like
  // "Proof-Channel" that passes validation is not silently skipped.
  // normalizeDeliverableOutboundChannel is intentionally not used here
  // because it preserves unknown plugin ids as deliverable (for
  // external-plugin routing), which would invert the external check.
  const normalized = normalizeMessageChannel(rawTarget);
  if (!normalized || !isDeliverableMessageChannel(normalized)) {
    return false;
  }
  return !normalizeChatChannelId(normalized);
}
