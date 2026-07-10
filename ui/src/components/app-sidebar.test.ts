/* @vitest-environment jsdom */

import { ContextProvider } from "@lit/context";
import { LitElement } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import type { SessionsListResult } from "../api/types.ts";
import type { RouteId } from "../app-route-paths.ts";
import {
  applicationContext,
  type ApplicationContext,
  type ApplicationGateway,
  type ApplicationGatewaySnapshot,
} from "../app/context.ts";
import type { SessionCapability, SessionState } from "../lib/sessions/index.ts";
import "./app-sidebar.ts";

const PROVIDER_ELEMENT_NAME = "test-app-sidebar-context-provider";

class AppSidebarContextProvider extends LitElement {
  private readonly contextProvider = new ContextProvider(this, {
    context: applicationContext,
  });

  setContext(context: ApplicationContext<RouteId>) {
    this.contextProvider.setValue(context);
  }
}

if (!customElements.get(PROVIDER_ELEMENT_NAME)) {
  customElements.define(PROVIDER_ELEMENT_NAME, AppSidebarContextProvider);
}

type SidebarLifecycleState = HTMLElement & {
  sessionRowsByAgent: Record<string, SessionsListResult["sessions"]>;
  sessionCreatedOrder: Map<string, number>;
  sessionsAgentId: string | null;
  sessionsResult: SessionsListResult | null;
  sessionsAllAgents: boolean;
  allAgentsResult: SessionsListResult | null;
  allAgentsLoading: boolean;
  connected: boolean;
  updateComplete: Promise<boolean>;
  variant: "panel" | "drawer";
};

type LobsterPetElement = HTMLElement & {
  runOutcome: "ok" | "error" | "aborted";
};

function createGatewayHarness(client: GatewayBrowserClient) {
  let snapshot: ApplicationGatewaySnapshot = {
    client,
    connected: true,
    reconnecting: false,
    hello: null,
    assistantAgentId: "main",
    sessionKey: "agent:main:main",
    lastError: null,
    lastErrorCode: null,
  };
  const listeners = new Set<(next: ApplicationGatewaySnapshot) => void>();
  const gateway = {
    get snapshot() {
      return snapshot;
    },
    subscribe(listener: (next: ApplicationGatewaySnapshot) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ApplicationGateway;
  return {
    gateway,
    publish(patch: Partial<ApplicationGatewaySnapshot>) {
      snapshot = { ...snapshot, ...patch };
      for (const listener of listeners) {
        listener(snapshot);
      }
    },
  };
}

function createSessionState(agentId: string | null, keys: string[]): SessionState {
  const result = {
    ts: 1,
    path: "",
    count: keys.length,
    defaults: {
      modelProvider: null,
      model: null,
      contextTokens: null,
    },
    sessions: keys.map((key, index) => ({
      key,
      kind: "direct" as const,
      updatedAt: index + 1,
    })),
  } satisfies SessionsListResult;
  return {
    result,
    agentId,
    modelOverrides: {},
    loading: false,
    error: null,
    deletedSessions: [],
  };
}

function createSessionsHarness(agentId: string, keys: string[]) {
  let state = createSessionState(agentId, keys);
  let canonicalListRevision = 1;
  const listeners = new Set<(next: SessionState) => void>();
  const createdListeners = new Set<(key: string) => void>();
  const list = vi.fn(async () => state.result);
  const sessions = {
    get state() {
      return state;
    },
    get canonicalListRevision() {
      return canonicalListRevision;
    },
    subscribe(listener: (next: SessionState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeCreated(listener: (key: string) => void) {
      createdListeners.add(listener);
      return () => createdListeners.delete(listener);
    },
    list,
  } as unknown as SessionCapability;
  const publish = (patch: Partial<SessionState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
  };
  return {
    sessions,
    list,
    publish,
    publishList(patch: Partial<SessionState>) {
      canonicalListRevision += 1;
      publish(patch);
    },
    publishCreated(key: string) {
      for (const listener of createdListeners) {
        listener(key);
      }
    },
  };
}

function createGateway(client: GatewayBrowserClient): ApplicationGateway {
  return createGatewayHarness(client).gateway;
}

function createSessions(agentId: string, keys: string[]): SessionCapability {
  return createSessionsHarness(agentId, keys).sessions;
}

function createContext(
  gateway: ApplicationGateway,
  sessions: SessionCapability,
): ApplicationContext<RouteId> {
  return {
    gateway,
    sessions,
    agents: {
      state: { agentsList: null },
      subscribe: () => () => undefined,
    },
    agentSelection: {
      state: { selectedId: "main" },
      set: () => undefined,
      subscribe: () => () => undefined,
    },
  } as unknown as ApplicationContext<RouteId>;
}

async function mountSidebar(
  gateway: ApplicationGateway,
  sessions: SessionCapability,
  variant: SidebarLifecycleState["variant"] = "panel",
) {
  const provider = document.createElement(PROVIDER_ELEMENT_NAME) as AppSidebarContextProvider;
  const sidebar = document.createElement(
    "openclaw-app-sidebar",
  ) as unknown as SidebarLifecycleState;
  sidebar.variant = variant;
  provider.setContext(createContext(gateway, sessions));
  provider.append(sidebar);
  document.body.append(provider);
  await sidebar.updateComplete;
  return { provider, sidebar };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("AppSidebar lobster outcome wiring", () => {
  it.each([
    ["panel", "failed", "error"],
    ["panel", "killed", "aborted"],
    ["drawer", "failed", "error"],
    ["drawer", "killed", "aborted"],
  ] as const)(
    "passes the %s variant's latest %s session outcome",
    async (variant, status, expectedOutcome) => {
      const client = {} as GatewayBrowserClient;
      const gateway = createGateway(client);
      const sessions = createSessionsHarness("main", ["agent:main:main"]);
      const { sidebar } = await mountSidebar(gateway, sessions.sessions, variant);
      const terminalState = createSessionState("main", ["agent:main:main"]);
      const result = terminalState.result;
      if (!result) {
        throw new Error("expected terminal session result");
      }
      const row = result.sessions[0];
      if (!row) {
        throw new Error("expected terminal session row");
      }

      sessions.publishList({
        result: {
          ...result,
          sessions: [
            {
              ...row,
              status,
              endedAt: 100,
            },
          ],
        },
        agentId: terminalState.agentId,
      });
      await sidebar.updateComplete;

      const pet = sidebar.querySelector<LobsterPetElement>("openclaw-lobster-pet");
      expect(pet?.runOutcome).toBe(expectedOutcome);
    },
  );
});

describe("AppSidebar session source lifecycle", () => {
  it("resets cached rows and creation order when the sessions source changes", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const { provider, sidebar } = await mountSidebar(
      gateway,
      createSessions("first", ["first-a", "first-b"]),
    );

    expect(Object.keys(sidebar.sessionRowsByAgent)).toEqual(["first"]);
    expect([...sidebar.sessionCreatedOrder]).toEqual([
      ["first-a", 0],
      ["first-b", 1],
    ]);

    // The Gateway and its client stay unchanged while the sessions capability is replaced.
    provider.setContext(createContext(gateway, createSessions("second", ["second-b", "second-a"])));
    await sidebar.updateComplete;

    expect(Object.keys(sidebar.sessionRowsByAgent)).toEqual(["second"]);
    expect([...sidebar.sessionCreatedOrder]).toEqual([
      ["second-b", 0],
      ["second-a", 1],
    ]);
    expect(sidebar.sessionsAgentId).toBe("second");
    expect(sidebar.sessionsResult?.sessions.map((row) => row.key)).toEqual([
      "second-b",
      "second-a",
    ]);
  });

  it("preserves the scoped result through a disconnect on the same Gateway client", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGatewayHarness(client);
    const sessions = createSessionsHarness("main", ["main-a", "main-b"]);
    const { sidebar } = await mountSidebar(gateway.gateway, sessions.sessions);
    const cachedResult = sidebar.sessionsResult;

    gateway.publish({ connected: false, reconnecting: true });
    sessions.publish({ result: null, agentId: null, loading: false });
    await sidebar.updateComplete;

    expect(sidebar.sessionsResult).toBe(cachedResult);
    expect(sidebar.sessionsAgentId).toBe("main");
    expect(Object.keys(sidebar.sessionRowsByAgent)).toEqual(["main"]);
    expect([...sidebar.sessionCreatedOrder.keys()]).toEqual(["main-a", "main-b"]);

    gateway.publish({ connected: true, reconnecting: false });
    const partial = createSessionState("main", ["main-a"]);
    sessions.publish({ result: partial.result, agentId: partial.agentId });
    await sidebar.updateComplete;

    expect(sidebar.sessionsResult).toBe(cachedResult);
    expect(sidebar.sessionsResult?.sessions.map((row) => row.key)).toEqual(["main-a", "main-b"]);
    expect(sidebar.sessionRowsByAgent.main?.map((row) => row.key)).toEqual(["main-a", "main-b"]);

    const refreshed = createSessionState("main", ["main-c"]);
    sessions.publishList({ result: refreshed.result, agentId: refreshed.agentId });
    await sidebar.updateComplete;

    expect(sidebar.sessionsResult?.sessions.map((row) => row.key)).toEqual(["main-c"]);
    expect(sidebar.sessionsAgentId).toBe("main");
  });

  it("clears every cached session view when the Gateway client is replaced", async () => {
    const firstClient = {} as GatewayBrowserClient;
    const gateway = createGatewayHarness(firstClient);
    const sessions = createSessionsHarness("main", ["main-a"]);
    const { sidebar } = await mountSidebar(gateway.gateway, sessions.sessions);

    gateway.publish({
      client: {} as GatewayBrowserClient,
      connected: false,
      reconnecting: true,
    });
    await sidebar.updateComplete;

    expect(sidebar.sessionsResult).toBeNull();
    expect(sidebar.sessionsAgentId).toBeNull();
    expect(sidebar.sessionRowsByAgent).toEqual({});
    expect(sidebar.sessionCreatedOrder.size).toBe(0);
  });

  it("clears every cached session view when the Gateway source is replaced", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGatewayHarness(client);
    const sessions = createSessionsHarness("main", ["main-a"]);
    const { provider, sidebar } = await mountSidebar(gateway.gateway, sessions.sessions);

    const replacementGateway = createGatewayHarness(client);
    provider.setContext(createContext(replacementGateway.gateway, sessions.sessions));
    await sidebar.updateComplete;

    expect(sidebar.sessionsResult).toBeNull();
    expect(sidebar.sessionsAgentId).toBeNull();
    expect(sidebar.sessionRowsByAgent).toEqual({});
    expect(sidebar.sessionCreatedOrder.size).toBe(0);
  });
});

describe("AppSidebar session scope", () => {
  function allAgentsResult(childKey: string): SessionsListResult {
    const state = createSessionState(null, []);
    if (!state.result) {
      throw new Error("expected all-agents session result");
    }
    return {
      ...state.result,
      count: 2,
      sessions: [
        { key: "agent:main:main", kind: "direct", updatedAt: 20 },
        {
          key: childKey,
          kind: "direct",
          spawnedBy: "agent:work:main",
          updatedAt: 30,
        },
      ],
    };
  }

  function deferredResult() {
    let resolve!: (result: SessionsListResult | null) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<SessionsListResult | null>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  it("keeps the all-agents result visible during a later scoped canonical refresh", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    const backgroundRefresh = deferredResult();
    sessions.list
      .mockResolvedValueOnce(allAgentsResult("agent:work:subagent:child"))
      .mockImplementationOnce(() => backgroundRefresh.promise);
    const { sidebar } = await mountSidebar(gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    const scopeButton = sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope");
    expect(scopeButton?.getAttribute("aria-pressed")).toBe("false");
    expect(sessions.list).not.toHaveBeenCalled();

    scopeButton?.click();
    await vi.waitFor(() => {
      expect(sessions.list).toHaveBeenCalledWith({});
      expect(scopeButton?.getAttribute("aria-pressed")).toBe("true");
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:child"]'),
      ).not.toBeNull();
    });

    const scopedState = createSessionState("main", ["agent:main:replacement"]);
    sessions.publishList({ result: scopedState.result, agentId: scopedState.agentId });
    await vi.waitFor(() => expect(sessions.list).toHaveBeenCalledTimes(2));

    expect(scopeButton?.getAttribute("aria-pressed")).toBe("true");
    expect(scopeButton?.getAttribute("aria-busy")).toBe("true");
    expect(sidebar.querySelector('[data-session-key="agent:work:subagent:child"]')).not.toBeNull();
    expect(sidebar.querySelector('[data-session-key="agent:main:replacement"]')).toBeNull();

    backgroundRefresh.resolve(allAgentsResult("agent:work:subagent:child"));
    await vi.waitFor(() => expect(scopeButton?.getAttribute("aria-busy")).toBe("false"));

    scopeButton?.click();
    await sidebar.updateComplete;
    expect(scopeButton?.getAttribute("aria-pressed")).toBe("false");
    expect(sidebar.querySelector('[data-session-key="agent:work:subagent:child"]')).toBeNull();
    expect(sidebar.querySelector('[data-session-key="agent:main:replacement"]')).not.toBeNull();
  });

  it("refreshes the local all-agents list after canonical revisions and created events", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    sessions.list
      .mockResolvedValueOnce(allAgentsResult("agent:work:subagent:first"))
      .mockResolvedValueOnce(allAgentsResult("agent:work:subagent:second"))
      .mockResolvedValueOnce(allAgentsResult("agent:work:subagent:third"));
    const { sidebar } = await mountSidebar(gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    const scopeButton = sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope");
    scopeButton?.click();
    await vi.waitFor(() => {
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:first"]'),
      ).not.toBeNull();
    });

    const scopedState = createSessionState("main", ["agent:main:replacement"]);
    sessions.publishList({ result: scopedState.result, agentId: scopedState.agentId });
    await vi.waitFor(() => {
      expect(sessions.list).toHaveBeenCalledTimes(2);
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:second"]'),
      ).not.toBeNull();
    });

    sessions.publishCreated("agent:work:subagent:third");
    await vi.waitFor(() => {
      expect(sessions.list).toHaveBeenCalledTimes(3);
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:third"]'),
      ).not.toBeNull();
    });
    expect(sessions.list).toHaveBeenNthCalledWith(1, {});
    expect(sessions.list).toHaveBeenNthCalledWith(2, {});
    expect(sessions.list).toHaveBeenNthCalledWith(3, {});
  });

  it("queues a forced refresh when a session is created during an unscoped request", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    const initial = deferredResult();
    const createdRefresh = deferredResult();
    sessions.list
      .mockImplementationOnce(() => initial.promise)
      .mockImplementationOnce(() => createdRefresh.promise);
    const { sidebar } = await mountSidebar(gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope")?.click();
    await vi.waitFor(() => expect(sessions.list).toHaveBeenCalledTimes(1));

    sessions.publishCreated("agent:work:subagent:new-child");
    initial.resolve(allAgentsResult("agent:work:subagent:first"));
    await vi.waitFor(() => expect(sessions.list).toHaveBeenCalledTimes(2));

    createdRefresh.resolve(allAgentsResult("agent:work:subagent:new-child"));
    await vi.waitFor(() => {
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:new-child"]'),
      ).not.toBeNull();
    });
  });

  it("keeps canonical visibility while loading and ignores stale unscoped requests", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    const first = deferredResult();
    const second = deferredResult();
    sessions.list
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { sidebar } = await mountSidebar(gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    const scopeButton = sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope");
    scopeButton?.click();
    await sidebar.updateComplete;
    expect(scopeButton?.getAttribute("aria-pressed")).toBe("true");
    expect(scopeButton?.getAttribute("aria-busy")).toBe("true");
    expect(sidebar.querySelector('[data-session-key="agent:work:subagent:first"]')).toBeNull();

    scopeButton?.click();
    scopeButton?.click();
    await sidebar.updateComplete;
    first.resolve(allAgentsResult("agent:work:subagent:first"));
    await Promise.resolve();
    await sidebar.updateComplete;
    expect(sidebar.querySelector('[data-session-key="agent:work:subagent:first"]')).toBeNull();

    second.resolve(allAgentsResult("agent:work:subagent:second"));
    await vi.waitFor(() => {
      expect(
        sidebar.querySelector('[data-session-key="agent:work:subagent:second"]'),
      ).not.toBeNull();
      expect(scopeButton?.getAttribute("aria-busy")).toBe("false");
    });
  });

  it("resets local scope on connection and sessions capability changes", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGatewayHarness(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    sessions.list.mockResolvedValueOnce(allAgentsResult("agent:work:subagent:child"));
    const { provider, sidebar } = await mountSidebar(gateway.gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    const scopeButton = sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope");
    scopeButton?.click();
    await vi.waitFor(() => expect(sidebar.sessionsAllAgents).toBe(true));

    const canonicalResult = sidebar.sessionsResult;
    gateway.publish({ connected: false, reconnecting: true });
    await sidebar.updateComplete;
    expect(sidebar.sessionsAllAgents).toBe(false);
    expect(sidebar.allAgentsResult).toBeNull();
    expect(sidebar.sessionsResult).toBe(canonicalResult);

    gateway.publish({ connected: true, reconnecting: false });
    await sidebar.updateComplete;
    const pending = deferredResult();
    sessions.list.mockImplementationOnce(() => pending.promise);
    scopeButton?.click();
    await sidebar.updateComplete;

    const replacement = createSessionsHarness("other", ["agent:other:main"]);
    provider.setContext(createContext(gateway.gateway, replacement.sessions));
    await sidebar.updateComplete;
    pending.resolve(allAgentsResult("agent:work:subagent:stale"));
    await Promise.resolve();
    await sidebar.updateComplete;

    expect(sidebar.sessionsAllAgents).toBe(false);
    expect(sidebar.allAgentsResult).toBeNull();
    expect(sidebar.querySelector('[data-session-key="agent:work:subagent:stale"]')).toBeNull();
  });

  it("returns to canonical scope when the unscoped request fails", async () => {
    const client = {} as GatewayBrowserClient;
    const gateway = createGateway(client);
    const sessions = createSessionsHarness("main", ["agent:main:main"]);
    const pending = deferredResult();
    sessions.list.mockImplementationOnce(() => pending.promise);
    const { sidebar } = await mountSidebar(gateway, sessions.sessions);
    sidebar.connected = true;
    await sidebar.updateComplete;

    const scopeButton = sidebar.querySelector<HTMLButtonElement>(".sidebar-recent-sessions__scope");
    scopeButton?.click();
    pending.reject(new Error("list failed"));

    await vi.waitFor(() => {
      expect(sidebar.sessionsAllAgents).toBe(false);
      expect(sidebar.allAgentsLoading).toBe(false);
      expect(sidebar.querySelector('[data-session-key="agent:main:main"]')).not.toBeNull();
    });
  });
});
