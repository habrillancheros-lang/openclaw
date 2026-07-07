import { describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import {
  computeWorkspaceDiff,
  firstSeenVersion,
  groupDiffByActor,
  loadHistoryList,
  loadHistorySnapshot,
  type DashboardHistorySnapshot,
} from "./history.ts";
import { normalizeWorkspace } from "./index.ts";
import type { DashboardWidget, DashboardWorkspace } from "./types.ts";

function widget(overrides: Partial<DashboardWidget> & { id: string }): DashboardWidget {
  return {
    kind: "builtin:markdown",
    title: overrides.id,
    grid: { x: 0, y: 0, w: 4, h: 2 },
    collapsed: false,
    ...overrides,
  };
}

function workspace(version: number, tabs: DashboardWorkspace["tabs"]): DashboardWorkspace {
  return normalizeWorkspace({
    schemaVersion: 1,
    workspaceVersion: version,
    tabs,
    prefs: { tabOrder: tabs.map((tab) => tab.slug) },
    widgetsRegistry: {},
  });
}

describe("computeWorkspaceDiff", () => {
  it("reports added, removed, moved, and retitled widgets grouped by actor", () => {
    const snapshot = workspace(3, [
      {
        slug: "main",
        title: "Main",
        hidden: false,
        createdBy: "system",
        widgets: [
          widget({ id: "a", title: "Alpha", createdBy: "agent:main" }),
          widget({ id: "b", title: "Bravo", grid: { x: 4, y: 0, w: 4, h: 2 }, createdBy: "user" }),
        ],
      },
      { slug: "ops", title: "Ops", hidden: false, createdBy: "agent:main", widgets: [] },
    ]);
    const current = workspace(6, [
      {
        slug: "main",
        title: "Main",
        hidden: false,
        createdBy: "system",
        widgets: [
          // a: retitled Alpha → Alpha 2
          widget({ id: "a", title: "Alpha 2", createdBy: "agent:main" }),
          // c: added
          widget({ id: "c", title: "Charlie", createdBy: "agent:main" }),
        ],
      },
      {
        slug: "ops",
        title: "Operations", // tab retitled
        hidden: false,
        createdBy: "agent:main",
        // b moved from main → ops
        widgets: [
          widget({ id: "b", title: "Bravo", grid: { x: 4, y: 0, w: 4, h: 2 }, createdBy: "user" }),
        ],
      },
    ]);

    const diff = computeWorkspaceDiff(snapshot, current);
    const kinds = diff.map((entry) => `${entry.kind}:${entry.id}`);
    expect(kinds).toContain("tab-retitled:ops");
    expect(kinds).toContain("widget-added:c");
    expect(kinds).toContain("widget-retitled:a");
    expect(kinds).toContain("widget-moved:b");
    // The move detail names the from→to tabs.
    const moved = diff.find((entry) => entry.kind === "widget-moved" && entry.id === "b");
    expect(moved?.detail).toBe("main → ops");

    const grouped = groupDiffByActor(diff);
    const agentGroup = grouped.find((group) => group.actor === "agent:main");
    expect(agentGroup?.entries.some((entry) => entry.id === "c")).toBe(true);
  });

  it("reports removed widgets and added/removed tabs", () => {
    const snapshot = workspace(2, [
      {
        slug: "main",
        title: "Main",
        hidden: false,
        createdBy: "system",
        widgets: [widget({ id: "a", createdBy: "user" })],
      },
    ]);
    const current = workspace(4, [
      { slug: "main", title: "Main", hidden: false, createdBy: "system", widgets: [] },
      { slug: "extra", title: "Extra", hidden: false, createdBy: "agent:main", widgets: [] },
    ]);
    const diff = computeWorkspaceDiff(snapshot, current);
    expect(diff.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(
      expect.arrayContaining(["tab-added:extra", "widget-removed:a"]),
    );
  });
});

describe("firstSeenVersion", () => {
  const snapAt = (version: number, ids: string[]): DashboardHistorySnapshot => ({
    version,
    workspace: workspace(version, [
      {
        slug: "main",
        title: "Main",
        hidden: false,
        createdBy: "system",
        widgets: ids.map((id) => widget({ id })),
      },
    ]),
  });

  it("returns the earliest version that contains the widget when an older snapshot lacks it", () => {
    const snapshots = [snapAt(1, ["a"]), snapAt(2, ["a", "b"]), snapAt(3, ["a", "b"])];
    // b appears at v2, and v1 (older) lacks it.
    expect(firstSeenVersion("b", snapshots)).toBe(2);
  });

  it("returns undefined when the widget is in the oldest loaded snapshot (predates the ring)", () => {
    const snapshots = [snapAt(1, ["a"]), snapAt(2, ["a"])];
    expect(firstSeenVersion("a", snapshots)).toBeUndefined();
  });

  it("returns undefined when no snapshots are loaded", () => {
    expect(firstSeenVersion("a", [])).toBeUndefined();
  });
});

describe("history RPC loaders", () => {
  it("loadHistoryList maps ring metadata and drops malformed entries", async () => {
    const client = {
      request: vi.fn(async () => ({
        entries: [
          { version: 3, savedAt: "2026-07-08T00:00:00.000Z", bytes: 120 },
          { version: 0, savedAt: "", bytes: 0 },
          { nonsense: true },
        ],
      })),
    } as unknown as GatewayBrowserClient;
    const list = await loadHistoryList(client);
    expect(list).toEqual([{ version: 3, savedAt: "2026-07-08T00:00:00.000Z", bytes: 120 }]);
    expect(client.request).toHaveBeenCalledWith("dashboard.workspace.history.list", {});
  });

  it("loadHistorySnapshot normalizes the returned doc", async () => {
    const client = {
      request: vi.fn(async () => ({
        doc: {
          schemaVersion: 1,
          workspaceVersion: 5,
          tabs: [{ slug: "main", title: "Main", hidden: false, widgets: [] }],
          prefs: { tabOrder: ["main"] },
          widgetsRegistry: {},
        },
      })),
    } as unknown as GatewayBrowserClient;
    const snapshot = await loadHistorySnapshot(client, 5);
    expect(snapshot?.workspaceVersion).toBe(5);
    expect(client.request).toHaveBeenCalledWith("dashboard.workspace.history.get", { version: 5 });
  });
});
