import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetBusRateStatesForTest } from "../lib/dashboard/bridge.ts";
import { resetBusForTest } from "../lib/dashboard/bus.ts";
import type { DashboardWidget, WidgetManifestView } from "../lib/dashboard/types.ts";
import {
  attachWidgetBridge,
  loadWidgetManifestView,
  renderCustomWidgetHost,
  widgetAssetUrl,
  type CustomWidgetHostContext,
} from "./dashboard-custom-widget.ts";

function widget(overrides: Partial<DashboardWidget> = {}): DashboardWidget {
  return {
    id: "w_custom",
    kind: "custom:revenue-chart",
    title: "Revenue Chart",
    grid: { x: 0, y: 0, w: 6, h: 4 },
    collapsed: false,
    bindings: { value: { source: "static", value: { revenue: 42 } } },
    ...overrides,
  };
}

function manifest(overrides?: Partial<WidgetManifestView>): WidgetManifestView {
  return {
    name: "revenue-chart",
    bindingIds: ["value"],
    capabilities: ["data:read"],
    ...overrides,
  };
}

function host(overrides?: Partial<CustomWidgetHostContext>): CustomWidgetHostContext {
  return { client: null, basePath: "", sessionKey: "main", ...overrides };
}

function renderToContainer(template: unknown): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  render(template as never, container);
  return container;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  resetBusForTest();
  resetBusRateStatesForTest();
});

describe("widgetAssetUrl", () => {
  it("builds a URL under the plugin route with encoded segments", () => {
    expect(widgetAssetUrl("", "revenue-chart", "index.html")).toBe(
      "/plugins/dashboard/widgets/revenue-chart/index.html",
    );
    expect(widgetAssetUrl("/base", "a b", "assets/app.js")).toBe(
      "/base/plugins/dashboard/widgets/a%20b/assets/app.js",
    );
  });
});

describe("loadWidgetManifestView", () => {
  it("shapes a fetched manifest into the bridge read model", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          bindings: [{ id: "value", source: "static", value: 1 }],
          capabilities: ["data:read", "prompt:send"],
        }),
      })),
    );
    const view = await loadWidgetManifestView("", "revenue-chart");
    expect(view).toEqual({
      name: "revenue-chart",
      bindingIds: ["value"],
      capabilities: ["data:read", "prompt:send"],
    });
  });

  it("returns null on a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    expect(await loadWidgetManifestView("", "revenue-chart")).toBeNull();
  });
});

describe("renderCustomWidgetHost DOM", () => {
  it("renders an iframe whose sandbox is exactly allow-scripts", () => {
    const container = renderToContainer(
      renderCustomWidgetHost({ widget: widget(), manifest: manifest(), context: host() }),
    );
    const iframe = container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    // The sandbox attribute is a CONSTANT — exactly "allow-scripts", nothing else.
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts");
    const tokens = (iframe?.getAttribute("sandbox") ?? "").split(/\s+/).filter(Boolean);
    expect(tokens).toEqual(["allow-scripts"]);
    expect(tokens).not.toContain("allow-same-origin");
    expect(tokens).not.toContain("allow-forms");
    expect(tokens).not.toContain("allow-popups");
    expect(tokens).not.toContain("allow-top-navigation");
  });

  it("sets referrerpolicy=no-referrer and the served src", () => {
    const container = renderToContainer(
      renderCustomWidgetHost({
        widget: widget(),
        manifest: manifest(),
        context: host({ basePath: "/gw" }),
      }),
    );
    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe?.getAttribute("src")).toBe(
      "/gw/plugins/dashboard/widgets/revenue-chart/index.html",
    );
  });
});

describe("attachWidgetBridge accept filter (identity, not origin)", () => {
  it("drops a message from a foreign window and accepts one from the iframe window", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const posts: unknown[] = [];
    // Capture posts by stubbing the child's postMessage.
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage = ((message: unknown) => posts.push(message)) as never;
    }
    const detach = attachWidgetBridge({
      iframe,
      widget: widget(),
      manifest: manifest(),
      context: host(),
    });

    // A message whose source is NOT the iframe's contentWindow is ignored.
    const foreign = document.createElement("iframe");
    document.body.appendChild(foreign);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:getData", requestId: "r1", bindingId: "value" },
        source: foreign.contentWindow,
      }),
    );
    // A message from the real iframe window IS handled (static binding → data post).
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:getData", requestId: "r2", bindingId: "value" },
        source: iframe.contentWindow,
      }),
    );
    await vi.waitFor(() => expect(posts.length).toBeGreaterThan(0));
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ type: "dashboard:data", requestId: "r2", bindingId: "value" });
    detach();
  });

  it("removes its window listener on detach", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const posts: unknown[] = [];
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage = ((message: unknown) => posts.push(message)) as never;
    }
    const detach = attachWidgetBridge({
      iframe,
      widget: widget(),
      manifest: manifest(),
      context: host(),
    });
    detach();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:getData", requestId: "r1", bindingId: "value" },
        source: iframe.contentWindow,
      }),
    );
    // Give any (incorrectly still-attached) async handler a tick.
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(posts).toHaveLength(0);
  });
});

describe("attachWidgetBridge pub/sub (tab-scoped, host-brokered)", () => {
  /** Attaches a bridge for one widget on a tab and captures parent→child posts. */
  function attach(params: {
    id: string;
    name: string;
    tabSlug: string;
    capabilities?: WidgetManifestView["capabilities"];
  }) {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const posts: Array<Record<string, unknown>> = [];
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage = ((message: Record<string, unknown>) =>
        posts.push(message)) as never;
    }
    const detach = attachWidgetBridge({
      iframe,
      widget: widget({ id: params.id, kind: `custom:${params.name}` }),
      manifest: manifest({
        name: params.name,
        capabilities: params.capabilities ?? ["bus:pubsub"],
      }),
      context: host({ tabSlug: params.tabSlug }),
    });
    const send = (data: unknown) => {
      window.dispatchEvent(new MessageEvent("message", { data, source: iframe.contentWindow }));
    };
    return { iframe, posts, detach, send };
  }

  const messages = (posts: Array<Record<string, unknown>>) =>
    posts.filter((m) => m.type === "dashboard:message");

  it("delivers a same-tab publish to a same-tab subscriber (filter → chart)", () => {
    const chart = attach({ id: "chart", name: "chart", tabSlug: "t1" });
    const filter = attach({ id: "filter", name: "filter", tabSlug: "t1" });
    chart.send({ v: 1, type: "dashboard:subscribe", channel: "selection" });
    filter.send({
      v: 1,
      type: "dashboard:publish",
      channel: "selection",
      payload: { region: "eu" },
    });
    expect(messages(chart.posts)).toEqual([
      { v: 1, type: "dashboard:message", channel: "selection", payload: { region: "eu" } },
    ]);
    chart.detach();
    filter.detach();
  });

  it("does NOT deliver across tabs (tab A publish never reaches tab B)", () => {
    const chartB = attach({ id: "chartB", name: "chart", tabSlug: "tabB" });
    const filterA = attach({ id: "filterA", name: "filter", tabSlug: "tabA" });
    chartB.send({ v: 1, type: "dashboard:subscribe", channel: "selection" });
    filterA.send({ v: 1, type: "dashboard:publish", channel: "selection", payload: { x: 1 } });
    expect(messages(chartB.posts)).toHaveLength(0);
    chartB.detach();
    filterA.detach();
  });

  it("excludes the publisher from its own broadcast", () => {
    const a = attach({ id: "a", name: "wa", tabSlug: "t1" });
    const b = attach({ id: "b", name: "wb", tabSlug: "t1" });
    a.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    b.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    a.send({ v: 1, type: "dashboard:publish", channel: "c", payload: 1 });
    expect(messages(a.posts)).toHaveLength(0); // publisher excluded
    expect(messages(b.posts)).toHaveLength(1);
    a.detach();
    b.detach();
  });

  it("an ungated widget can neither publish nor receive", () => {
    const chart = attach({ id: "chart", name: "chart", tabSlug: "t1" });
    const ungated = attach({
      id: "ungated",
      name: "ungated",
      tabSlug: "t1",
      capabilities: ["data:read"],
    });
    // Ungated cannot subscribe → never receives.
    ungated.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    chart.send({ v: 1, type: "dashboard:publish", channel: "c", payload: 1 });
    expect(messages(ungated.posts)).toHaveLength(0);
    // Ungated cannot publish → a gated subscriber gets nothing.
    chart.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    ungated.send({ v: 1, type: "dashboard:publish", channel: "c", payload: 2 });
    expect(messages(chart.posts)).toHaveLength(0);
    chart.detach();
    ungated.detach();
  });

  it("detach (unmount) stops all further delivery to that widget", () => {
    const chart = attach({ id: "chart", name: "chart", tabSlug: "t1" });
    const filter = attach({ id: "filter", name: "filter", tabSlug: "t1" });
    chart.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    chart.detach();
    filter.send({ v: 1, type: "dashboard:publish", channel: "c", payload: 1 });
    expect(messages(chart.posts)).toHaveLength(0);
    filter.detach();
  });

  it("ignores a pub/sub message from an unexpected window (identity filter)", () => {
    const chart = attach({ id: "chart", name: "chart", tabSlug: "t1" });
    chart.send({ v: 1, type: "dashboard:subscribe", channel: "c" });
    const foreign = document.createElement("iframe");
    document.body.appendChild(foreign);
    // A publish whose source is NOT chart's contentWindow must be dropped.
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:publish", channel: "c", payload: { spoof: true } },
        source: foreign.contentWindow,
      }),
    );
    expect(messages(chart.posts)).toHaveLength(0);
    chart.detach();
  });
});

describe("attachWidgetBridge rpc allowlist re-check", () => {
  it("denies a non-allowlisted rpc binding at resolve time WITHOUT calling the gateway", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const posts: unknown[] = [];
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage = ((message: unknown) => posts.push(message)) as never;
    }
    // A widget whose declared binding names a method NOT in the allowlist. Even
    // though the write-time schema should have rejected it, the parent must not
    // call the gateway on the widget's behalf.
    const request = vi.fn(async () => ({ leaked: true }));
    const detach = attachWidgetBridge({
      iframe,
      widget: widget({ bindings: { value: { source: "rpc", method: "sessions.delete" } } }),
      manifest: manifest(),
      context: host({ client: { request } as never }),
    });
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:getData", requestId: "r1", bindingId: "value" },
        source: iframe.contentWindow,
      }),
    );
    await vi.waitFor(() => expect(posts.length).toBeGreaterThan(0));
    expect(posts[0]).toMatchObject({
      type: "dashboard:error",
      code: "binding_denied",
      requestId: "r1",
    });
    expect(request).not.toHaveBeenCalled();
    detach();
  });

  it("allows an allowlisted rpc binding to resolve through the gateway", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const posts: unknown[] = [];
    if (iframe.contentWindow) {
      iframe.contentWindow.postMessage = ((message: unknown) => posts.push(message)) as never;
    }
    const request = vi.fn(async () => ({ sessions: [] }));
    const detach = attachWidgetBridge({
      iframe,
      widget: widget({ bindings: { value: { source: "rpc", method: "sessions.list" } } }),
      manifest: manifest(),
      context: host({ client: { request } as never }),
    });
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { v: 1, type: "dashboard:getData", requestId: "r1", bindingId: "value" },
        source: iframe.contentWindow,
      }),
    );
    await vi.waitFor(() => expect(posts.length).toBeGreaterThan(0));
    expect(posts[0]).toMatchObject({ type: "dashboard:data", requestId: "r1" });
    expect(request).toHaveBeenCalledWith("sessions.list", {});
    detach();
  });
});
