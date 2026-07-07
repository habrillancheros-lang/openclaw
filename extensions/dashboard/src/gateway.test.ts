import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { describe, expect, it, vi } from "vitest";
import { registerDashboardGatewayMethods } from "./gateway.js";
import { DashboardStore } from "./store.js";

type RegisteredMethod = {
  handler: Parameters<OpenClawPluginApi["registerGatewayMethod"]>[1];
  opts: Parameters<OpenClawPluginApi["registerGatewayMethod"]>[2];
};

async function withTempStateDir<T>(run: (stateDir: string) => Promise<T>): Promise<T> {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-dashboard-gateway-"));
  try {
    return await run(stateDir);
  } finally {
    await fs.rm(stateDir, { recursive: true, force: true });
  }
}

function createApi() {
  const methods = new Map<string, RegisteredMethod>();
  const api = {
    registerGatewayMethod: vi.fn(
      (method: string, handler: RegisteredMethod["handler"], opts: RegisteredMethod["opts"]) => {
        methods.set(method, { handler, opts });
      },
    ),
  } as unknown as OpenClawPluginApi;
  return { api, methods };
}

async function callMethod(
  method: RegisteredMethod,
  params: Record<string, unknown>,
  broadcast = vi.fn(),
) {
  const respond = vi.fn();
  await method.handler({
    params,
    respond,
    context: { broadcast },
  } as never);
  return { broadcast, respond, response: respond.mock.calls[0] };
}

/** Call a method as a specific paired-device operator (#101152 identity source). */
async function callMethodAs(
  method: RegisteredMethod,
  deviceId: string | null,
  params: Record<string, unknown>,
  broadcast = vi.fn(),
) {
  const respond = vi.fn();
  await method.handler({
    params,
    respond,
    context: { broadcast },
    client: deviceId ? { connect: { device: { id: deviceId } } } : undefined,
  } as never);
  return { broadcast, respond, response: respond.mock.calls[0] };
}

describe("dashboard gateway methods", () => {
  it("registers all L1 methods with read/write scopes", () => {
    const { api, methods } = createApi();
    registerDashboardGatewayMethods({
      api,
      store: new DashboardStore({ stateDir: "/tmp/unused" }),
    });

    expect([...methods.keys()]).toEqual([
      "dashboard.workspace.get",
      "dashboard.tab.create",
      "dashboard.tab.update",
      "dashboard.tab.delete",
      "dashboard.tab.reorder",
      "dashboard.widget.add",
      "dashboard.widget.update",
      "dashboard.widget.move",
      "dashboard.widget.remove",
      "dashboard.widget.setLayout",
      "dashboard.widget.approve",
      "dashboard.workspace.replace",
      "dashboard.workspace.undo",
      "dashboard.data.read",
      "dashboard.presence.ping",
    ]);
    expect(methods.get("dashboard.workspace.get")?.opts).toEqual({ scope: "operator.read" });
    expect(methods.get("dashboard.data.read")?.opts).toEqual({ scope: "operator.read" });
    // Presence is a read-scope method — it must never grant a new write privilege.
    expect(methods.get("dashboard.presence.ping")?.opts).toEqual({ scope: "operator.read" });
    const readMethods = new Set([
      "dashboard.workspace.get",
      "dashboard.data.read",
      "dashboard.presence.ping",
    ]);
    for (const [name, method] of methods) {
      if (readMethods.has(name)) {
        continue;
      }
      expect(method.opts).toEqual({ scope: "operator.write" });
    }
  });

  it("presence.ping broadcasts identity + tab only, with no state (#101153)", async () => {
    await withTempStateDir(async (stateDir) => {
      const { api, methods } = createApi();
      registerDashboardGatewayMethods({ api, store: new DashboardStore({ stateDir }) });
      const broadcast = vi.fn();

      const ping = await callMethodAs(
        methods.get("dashboard.presence.ping")!,
        "device-a",
        { tabSlug: "ops" },
        broadcast,
      );

      expect(ping.response?.[0]).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(1);
      const [event, payload] = broadcast.mock.calls[0]!;
      expect(event).toBe("plugin.dashboard.presence");
      // Payload keys are EXACTLY operator/tabSlug/at — no doc/widgets/state leak.
      expect(Object.keys(payload as object).toSorted()).toEqual(["at", "operator", "tabSlug"]);
      expect(payload).toMatchObject({ operator: "device:device-a", tabSlug: "ops" });
      expect(typeof (payload as { at: unknown }).at).toBe("number");
    });
  });

  it("returns the workspace without broadcasting and broadcasts successful writes", async () => {
    await withTempStateDir(async (stateDir) => {
      const { api, methods } = createApi();
      registerDashboardGatewayMethods({ api, store: new DashboardStore({ stateDir }) });
      const broadcast = vi.fn();

      const read = await callMethod(methods.get("dashboard.workspace.get")!, {}, broadcast);
      expect(read.response?.[0]).toBe(true);
      expect(read.response?.[1]).toMatchObject({ workspaceVersion: 1 });
      expect(broadcast).not.toHaveBeenCalled();

      const created = await callMethod(
        methods.get("dashboard.tab.create")!,
        { title: "Finance Ops", actor: "agent:main" },
        broadcast,
      );

      expect(created.response?.[0]).toBe(true);
      expect(created.response?.[1]).toMatchObject({
        doc: {
          workspaceVersion: 2,
          tabs: expect.arrayContaining([expect.objectContaining({ slug: "finance-ops" })]),
        },
        workspaceVersion: 2,
      });
      expect(broadcast).toHaveBeenCalledWith("plugin.dashboard.changed", {
        workspaceVersion: 2,
        changedTabSlug: "finance-ops",
        actor: "agent:main",
      });
    });
  });

  it("enforces private-tab visibility server-side across operators (#101152)", async () => {
    await withTempStateDir(async (stateDir) => {
      const { api, methods } = createApi();
      registerDashboardGatewayMethods({ api, store: new DashboardStore({ stateDir }) });

      // Operator A creates a shared tab and a private tab.
      await callMethodAs(methods.get("dashboard.tab.create")!, "device-a", {
        slug: "team",
        title: "Team",
      });
      const createdPrivate = await callMethodAs(methods.get("dashboard.tab.create")!, "device-a", {
        slug: "secrets",
        title: "Secrets",
        visibility: "private",
      });
      // The creator's own mutation response includes the private tab, stamped owner.
      const createdTabs = createdPrivate.response?.[1]?.doc.tabs as Array<{
        slug: string;
        owner?: string;
      }>;
      expect(createdTabs.find((tab) => tab.slug === "secrets")).toMatchObject({
        visibility: "private",
        owner: "device:device-a",
      });

      // Operator A sees the private tab.
      const asA = await callMethodAs(methods.get("dashboard.workspace.get")!, "device-a", {});
      const docForA = asA.response?.[1]?.doc as { tabs: Array<{ slug: string }> };
      const slugsForA = docForA.tabs.map((t) => t.slug);
      expect(slugsForA).toContain("secrets");
      expect(slugsForA).toContain("team");

      // Operator B must NOT receive the private tab over the wire — nor in tabOrder.
      const asB = await callMethodAs(methods.get("dashboard.workspace.get")!, "device-b", {});
      const docForB = asB.response?.[1]?.doc as {
        tabs: Array<{ slug: string }>;
        prefs: { tabOrder: string[] };
      };
      expect(docForB.tabs.map((t) => t.slug)).not.toContain("secrets");
      expect(docForB.tabs.map((t) => t.slug)).toContain("team");
      expect(docForB.prefs.tabOrder).not.toContain("secrets");
      // Hard guarantee: the private tab is nowhere in the serialized payload.
      expect(JSON.stringify(asB.response?.[1])).not.toContain("secrets");

      // An unidentified operator (no device) is fail-closed out of the private tab.
      const anon = await callMethod(methods.get("dashboard.workspace.get")!, {});
      const docForAnon = anon.response?.[1]?.doc as { tabs: Array<{ slug: string }> };
      expect(docForAnon.tabs.map((t) => t.slug)).not.toContain("secrets");
    });
  });

  it("rejects unknown params and bad shapes without broadcasting", async () => {
    await withTempStateDir(async (stateDir) => {
      const { api, methods } = createApi();
      registerDashboardGatewayMethods({ api, store: new DashboardStore({ stateDir }) });
      const broadcast = vi.fn();

      const response = await callMethod(
        methods.get("dashboard.tab.create")!,
        { title: "Bad", unexpected: true },
        broadcast,
      );

      expect(response.response?.[0]).toBe(false);
      expect(response.response?.[2]?.message).toContain("unexpected param");
      expect(broadcast).not.toHaveBeenCalled();
    });
  });

  it("applies widget, workspace replace, undo, and data read methods", async () => {
    await withTempStateDir(async (stateDir) => {
      const { api, methods } = createApi();
      registerDashboardGatewayMethods({
        api,
        store: new DashboardStore({ stateDir }),
      });
      const broadcast = vi.fn();

      await callMethod(
        methods.get("dashboard.tab.create")!,
        { slug: "ops", title: "Ops" },
        broadcast,
      );
      await callMethod(
        methods.get("dashboard.widget.add")!,
        {
          tab: "ops",
          widget: {
            kind: "builtin:markdown",
            title: "Notes",
            grid: { x: 0, y: 0, w: 4, h: 2 },
          },
        },
        broadcast,
      );
      const updated = await callMethod(
        methods.get("dashboard.widget.update")!,
        { tab: "ops", id: "notes", patch: { collapsed: true } },
        broadcast,
      );
      expect(
        updated.response?.[1]?.doc.tabs.find((tab: { slug: string }) => tab.slug === "ops"),
      ).toMatchObject({
        widgets: [expect.objectContaining({ id: "notes", collapsed: true })],
      });

      await callMethod(
        methods.get("dashboard.widget.move")!,
        { tab: "ops", id: "notes", grid: { x: 4, y: 0, w: 4, h: 2 } },
        broadcast,
      );
      const ambiguousMove = await callMethod(
        methods.get("dashboard.widget.move")!,
        { tab: "ops", id: "notes", grid: { x: 0, y: 0, w: 4, h: 2 }, toTab: "main" },
        broadcast,
      );
      expect(ambiguousMove.response?.[0]).toBe(false);
      expect(ambiguousMove.response?.[2]?.message).toContain("not both");
      await callMethod(
        methods.get("dashboard.widget.setLayout")!,
        { tab: "ops", layout: [{ id: "notes", grid: { x: 0, y: 3, w: 6, h: 3 } }] },
        broadcast,
      );
      await callMethod(
        methods.get("dashboard.widget.approve")!,
        { name: "custom-chart", decision: "approved" },
        broadcast,
      );
      const data = await callMethod(
        methods.get("dashboard.data.read")!,
        { binding: { source: "static", value: { ok: true } } },
        broadcast,
      );
      expect(data.response?.[1]).toEqual({ data: { ok: true } });
      const rpcData = await callMethod(
        methods.get("dashboard.data.read")!,
        { binding: { source: "rpc", method: "sessions.list" } },
        broadcast,
      );
      expect(rpcData.response?.[0]).toBe(false);
      expect(rpcData.response?.[2]).toMatchObject({ code: "binding_client_resolved" });

      const beforeReplace = await callMethod(
        methods.get("dashboard.workspace.get")!,
        {},
        broadcast,
      );
      const replacement = structuredClone(beforeReplace.response?.[1]?.doc);
      replacement.tabs = [replacement.tabs.find((tab: { slug: string }) => tab.slug === "ops")];
      replacement.prefs.tabOrder = ["ops"];
      await callMethod(
        methods.get("dashboard.workspace.replace")!,
        { doc: replacement },
        broadcast,
      );

      const undo = await callMethod(methods.get("dashboard.workspace.undo")!, {}, broadcast);
      expect(undo.response?.[0]).toBe(true);
      expect(
        undo.response?.[1]?.doc.tabs.some((tab: { slug: string }) => tab.slug === "main"),
      ).toBe(true);
      expect(broadcast).toHaveBeenCalledTimes(8);
    });
  });
});
