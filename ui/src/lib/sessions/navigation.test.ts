import { describe, expect, it } from "vitest";
import type { GatewaySessionRow, SessionsListResult } from "../../api/types.ts";
import { resolveSessionNavigation } from "./navigation.ts";

function sessionsResult(sessions: GatewaySessionRow[]): SessionsListResult {
  return {
    ts: 1,
    path: "(multiple)",
    count: sessions.length,
    defaults: { modelProvider: null, model: null, contextTokens: null },
    sessions,
  };
}

describe("resolveSessionNavigation", () => {
  it("keeps the selected session in its sorted slot instead of hoisting it", () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({
      key: `agent:main:recent-${index}`,
      kind: "direct" as const,
      updatedAt: 100 - index,
    }));
    const navigation = resolveSessionNavigation({
      result: sessionsResult(rows),
      resultAgentId: "main",
      sessionKey: "agent:main:recent-3",
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual(rows.map((row) => row.key));
    expect(navigation.activeRowKey).toBe("agent:main:recent-3");
  });

  it("uses the caller's sort order before applying the recent-session projection", () => {
    const navigation = resolveSessionNavigation({
      result: sessionsResult([
        { key: "agent:main:session-c", kind: "direct", updatedAt: 300 },
        { key: "agent:main:session-a", kind: "direct", updatedAt: 100 },
        { key: "agent:main:session-b", kind: "direct", updatedAt: 200 },
      ]),
      resultAgentId: "main",
      sessionKey: "agent:main:session-b",
      compareSessions: (a, b) => a.key.localeCompare(b.key),
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual([
      "agent:main:session-a",
      "agent:main:session-b",
      "agent:main:session-c",
    ]);
    expect(navigation.activeRowKey).toBe("agent:main:session-b");
  });

  it("keeps a deep-linked session ahead of every returned active row", () => {
    const navigation = resolveSessionNavigation({
      result: sessionsResult(
        Array.from({ length: 11 }, (_, index) => ({
          key: `agent:main:recent-${index}`,
          kind: "direct",
          updatedAt: 100 - index,
        })),
      ),
      resultAgentId: "main",
      sessionKey: "agent:main:oldest",
    });

    expect(navigation.visibleSessions).toHaveLength(12);
    expect(navigation.visibleSessions[0]).toMatchObject({
      key: "agent:main:oldest",
      kind: "direct",
      updatedAt: null,
    });
    expect(navigation.activeRowKey).toBe("agent:main:oldest");
    expect(navigation.visibleSessions.slice(1).map((row) => row.key)).toEqual(
      Array.from({ length: 11 }, (_, index) => `agent:main:recent-${index}`),
    );
  });

  it("keeps the selected session in place in a long list", () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      key: `agent:main:recent-${index}`,
      kind: "direct" as const,
      updatedAt: 100 - index,
    }));
    const navigation = resolveSessionNavigation({
      result: sessionsResult(rows),
      resultAgentId: "main",
      sessionKey: "agent:main:recent-11",
    });

    expect(navigation.visibleSessions[11]).toBe(rows[11]);
    expect(navigation.visibleSessions).toHaveLength(12);
    expect(navigation.activeRowKey).toBe("agent:main:recent-11");
  });

  it("keeps every pinned session when many sessions are pinned", () => {
    const pinnedSessions = Array.from({ length: 10 }, (_, index) => ({
      key: `agent:main:pinned-${index}`,
      kind: "direct" as const,
      pinned: true,
      updatedAt: 100 - index,
    }));
    const navigation = resolveSessionNavigation({
      result: sessionsResult([
        { key: "agent:main:recent", kind: "direct", updatedAt: 1_000 },
        ...pinnedSessions,
      ]),
      resultAgentId: "main",
      sessionKey: "unknown",
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual([
      ...pinnedSessions.map((row) => row.key),
      "agent:main:recent",
    ]);
  });

  it("keeps every active chat in addition to pinned sessions", () => {
    const pinnedSessions = Array.from({ length: 3 }, (_, index) => ({
      key: `agent:main:pinned-${index}`,
      kind: "direct" as const,
      pinned: true,
      updatedAt: 100 - index,
    }));
    const recentSessions = Array.from({ length: 10 }, (_, index) => ({
      key: `agent:main:recent-${index}`,
      kind: "direct" as const,
      updatedAt: 1_000 - index,
    }));
    const navigation = resolveSessionNavigation({
      result: sessionsResult([...recentSessions, ...pinnedSessions]),
      resultAgentId: "main",
      sessionKey: "unknown",
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual([
      ...pinnedSessions.map((row) => row.key),
      ...recentSessions.map((row) => row.key),
    ]);
    expect(navigation.activeRowKey).toBeNull();
  });

  it("keeps the default view scoped and excludes child or spawned rows", () => {
    const navigation = resolveSessionNavigation({
      result: sessionsResult([
        { key: "agent:main:dashboard", kind: "direct", updatedAt: 30 },
        { key: "agent:main:subagent:local-child", kind: "direct", updatedAt: 50 },
        { key: "agent:work:dashboard", kind: "direct", updatedAt: 20 },
        {
          key: "agent:work:spawned-worker",
          kind: "direct",
          spawnedBy: "agent:work:dashboard",
          updatedAt: 40,
        },
      ]),
      resultAgentId: "main",
      sessionKey: "agent:main:dashboard",
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual(["agent:main:dashboard"]);
  });

  it("includes cross-agent direct, subagent-key, and spawned rows without widening exclusions", () => {
    const navigation = resolveSessionNavigation({
      result: sessionsResult([
        { key: "agent:main:main", kind: "direct", updatedAt: 60 },
        { key: "agent:work:main", kind: "direct", updatedAt: 90 },
        { key: "agent:work:subagent:key-child", kind: "direct", updatedAt: 80 },
        {
          key: "agent:work:spawned-worker",
          kind: "direct",
          spawnedBy: "agent:work:main",
          updatedAt: 70,
        },
        { key: "agent:work:archived", kind: "direct", archived: true, updatedAt: 100 },
        { key: "global", kind: "global", updatedAt: 120 },
        { key: "unknown", kind: "unknown", updatedAt: 110 },
        { key: "agent:main:cron:nightly", kind: "cron", updatedAt: 105 },
        { key: "agent:main:cron:legacy", kind: "direct", updatedAt: 95 },
      ]),
      resultAgentId: null,
      sessionKey: "agent:main:main",
      allAgents: true,
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual([
      "agent:work:main",
      "agent:work:subagent:key-child",
      "agent:work:spawned-worker",
      "agent:main:main",
    ]);
  });

  it("preserves selected-row visibility and caller sorting in all-agents mode", () => {
    const navigation = resolveSessionNavigation({
      result: sessionsResult([
        { key: "agent:work:zeta", kind: "direct", updatedAt: 30 },
        {
          key: "agent:work:subagent:selected",
          kind: "direct",
          archived: true,
          spawnedBy: "agent:work:zeta",
          updatedAt: 10,
        },
        { key: "agent:main:alpha", kind: "direct", updatedAt: 20 },
      ]),
      resultAgentId: null,
      sessionKey: "agent:work:subagent:selected",
      allAgents: true,
      compareSessions: (a, b) => a.key.localeCompare(b.key),
    });

    expect(navigation.visibleSessions.map((row) => row.key)).toEqual([
      "agent:main:alpha",
      "agent:work:subagent:selected",
      "agent:work:zeta",
    ]);
    expect(navigation.selectedSession?.key).toBe("agent:work:subagent:selected");
    expect(navigation.activeRowKey).toBe("agent:work:subagent:selected");
  });
});
