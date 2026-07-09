// Browser tests cover agent.act.existing session navigation guard plugin behavior.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createExistingSessionAgentSharedModule,
  existingSessionRouteState,
} from "./existing-session.test-support.js";
import { createBrowserRouteApp, createBrowserRouteResponse } from "./test-helpers.js";

const chromeMcpTargetMocks = vi.hoisted(() => ({
  captureDocument: vi.fn(async () => ({
    binding: { uid: "document-root" },
    url: "https://example.com",
  })),
  evaluateDocument: vi.fn(
    async (_binding: unknown, _fn: string, _options: unknown): Promise<unknown> => ({
      kind: "result",
      ready: true,
    }),
  ),
  listTabs: vi.fn(async () => [{ targetId: "7", url: "https://example.com" }]),
  probeUrl: vi.fn(async () => "https://example.com"),
}));

const chromeMcpMocks = vi.hoisted(() => ({
  clickChromeMcpCoords: vi.fn(async () => {}),
  clickChromeMcpElement: vi.fn(async () => {}),
  dragChromeMcpElement: vi.fn(async () => {}),
  evaluateChromeMcpScript: vi.fn(
    async (_params: unknown): Promise<unknown> => "https://example.com",
  ),
  fillChromeMcpElement: vi.fn(async () => {}),
  fillChromeMcpForm: vi.fn(async () => {}),
  hoverChromeMcpElement: vi.fn(async () => {}),
  isChromeMcpDocumentToolError: vi.fn(
    (error: unknown) =>
      error instanceof Error && "documentToolError" in error && error.documentToolError === true,
  ),
  pressChromeMcpKey: vi.fn(async () => {}),
  withChromeMcpTargetSession: vi.fn(
    async (_params: unknown, task: (target: typeof chromeMcpTargetMocks) => Promise<unknown>) =>
      await task(chromeMcpTargetMocks),
  ),
}));

const navigationGuardMocks = vi.hoisted(() => ({
  assertBrowserNavigationAllowed: vi.fn(async () => {}),
  assertBrowserNavigationResultAllowed: vi.fn(
    async (_opts?: { url: string; ssrfPolicy?: unknown }) => {},
  ),
  withBrowserNavigationPolicy: vi.fn((ssrfPolicy?: unknown) => (ssrfPolicy ? { ssrfPolicy } : {})),
}));

vi.mock("../chrome-mcp.js", () => ({
  clickChromeMcpCoords: chromeMcpMocks.clickChromeMcpCoords,
  clickChromeMcpElement: chromeMcpMocks.clickChromeMcpElement,
  closeChromeMcpTab: vi.fn(async () => {}),
  dragChromeMcpElement: chromeMcpMocks.dragChromeMcpElement,
  evaluateChromeMcpScript: chromeMcpMocks.evaluateChromeMcpScript,
  fillChromeMcpElement: chromeMcpMocks.fillChromeMcpElement,
  fillChromeMcpForm: chromeMcpMocks.fillChromeMcpForm,
  hoverChromeMcpElement: chromeMcpMocks.hoverChromeMcpElement,
  isChromeMcpDocumentToolError: chromeMcpMocks.isChromeMcpDocumentToolError,
  pressChromeMcpKey: chromeMcpMocks.pressChromeMcpKey,
  resizeChromeMcpPage: vi.fn(async () => {}),
  withChromeMcpTargetSession: chromeMcpMocks.withChromeMcpTargetSession,
}));

vi.mock("../navigation-guard.js", () => navigationGuardMocks);

vi.mock("./agent.shared.js", () => createExistingSessionAgentSharedModule());

const DEFAULT_SSRF_POLICY = { allowPrivateNetwork: false } as const;

function documentToolError(message: string): Error & { documentToolError: true } {
  return Object.assign(new Error(message), { documentToolError: true as const });
}

const { registerBrowserAgentActRoutes } = await import("./agent.act.js");
const routeState = existingSessionRouteState;

function getActPostHandler(
  ssrfPolicy: { allowPrivateNetwork: false } | null = DEFAULT_SSRF_POLICY,
) {
  const { app, postHandlers } = createBrowserRouteApp();
  registerBrowserAgentActRoutes(app, {
    state: () => ({
      resolved: {
        actionTimeoutMs: 60_000,
        evaluateEnabled: true,
        ssrfPolicy: ssrfPolicy ?? undefined,
      },
    }),
  } as never);
  const handler = postHandlers.get("/act");
  expect(handler).toBeTypeOf("function");
  return handler;
}

describe("existing-session interaction navigation guard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const fn of Object.values(chromeMcpMocks)) {
      fn.mockClear();
    }
    for (const fn of Object.values(chromeMcpTargetMocks)) {
      fn.mockReset();
    }
    for (const fn of Object.values(navigationGuardMocks)) {
      fn.mockClear();
    }
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (_opts?: { url: string; ssrfPolicy?: unknown }) => {},
    );
    chromeMcpTargetMocks.captureDocument.mockResolvedValue({
      binding: { uid: "document-root" },
      url: "https://example.com",
    });
    chromeMcpTargetMocks.evaluateDocument.mockResolvedValue({
      kind: "result",
      ready: true,
    });
    chromeMcpTargetMocks.listTabs.mockResolvedValue([
      { targetId: "7", url: "https://example.com" },
    ]);
    chromeMcpTargetMocks.probeUrl.mockResolvedValue("https://example.com");
    chromeMcpMocks.evaluateChromeMcpScript.mockResolvedValue("https://example.com");
    routeState.tab.url = "https://example.com";
    routeState.profileCtx.listTabs.mockReset();
    routeState.profileCtx.listTabs.mockResolvedValue([
      {
        targetId: "7",
        url: "https://example.com",
      },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function runAction(
    body: Record<string, unknown>,
    ssrfPolicy: { allowPrivateNetwork: false } | null = DEFAULT_SSRF_POLICY,
  ) {
    const handler = getActPostHandler(ssrfPolicy);
    const response = createBrowserRouteResponse();
    const pending = handler?.({ params: {}, query: {}, body }, response.res);
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
    return response;
  }

  async function expectActionToReject(body: Record<string, unknown>) {
    await expectActionToThrow(body, "Unable to verify stable post-interaction navigation");
  }

  async function expectActionToThrow(body: Record<string, unknown>, message: string) {
    const handler = getActPostHandler();
    const response = createBrowserRouteResponse();
    const pending = handler?.({ params: {}, query: {}, body }, response.res) ?? Promise.resolve();
    void pending.catch(() => {});
    const completion = (async () => {
      await vi.advanceTimersByTimeAsync(2_000);
      await pending;
    })();

    await expect(completion).rejects.toThrow(message);
  }

  function expectNavigationProbeUrls(urls: string[]) {
    expect(navigationGuardMocks.assertBrowserNavigationResultAllowed).toHaveBeenCalledTimes(
      urls.length,
    );
    for (const [index, url] of urls.entries()) {
      expect(
        navigationGuardMocks.assertBrowserNavigationResultAllowed.mock.calls[index]?.[0]?.url,
      ).toBe(url);
    }
  }

  it("checks navigation after click and key-driven submit paths", async () => {
    const clickResponse = await runAction({ kind: "click", ref: "btn-1" });
    const typeResponse = await runAction({
      kind: "type",
      ref: "field-1",
      text: "hello",
      submit: true,
    });

    expect(clickResponse.statusCode).toBe(200);
    expect(typeResponse.statusCode).toBe(200);
    expect(chromeMcpMocks.clickChromeMcpElement).toHaveBeenCalledOnce();
    expect(chromeMcpMocks.pressChromeMcpKey).toHaveBeenCalledWith(
      expect.objectContaining({ key: "Enter" }),
    );
    expectNavigationProbeUrls(Array.from({ length: 8 }, () => "https://example.com"));
  });

  it("threads one request budget through coordinate actions and navigation probes", async () => {
    const handler = getActPostHandler();
    const response = createBrowserRouteResponse();
    const ctrl = new AbortController();
    const pending = handler?.(
      {
        params: {},
        query: {},
        body: { kind: "clickCoords", x: 20, y: 30 },
        signal: ctrl.signal,
      },
      response.res,
    );

    await vi.runAllTimersAsync();
    await pending;

    const expectedOptions = { signal: ctrl.signal, timeoutMs: 60_000 };
    expect(chromeMcpMocks.clickChromeMcpCoords).toHaveBeenCalledWith(
      expect.objectContaining(expectedOptions),
    );
    for (const [params] of chromeMcpMocks.evaluateChromeMcpScript.mock.calls) {
      expect(params).toEqual(expect.objectContaining(expectedOptions));
    }
    expect(routeState.profileCtx.listTabs).toHaveBeenCalledWith(expectedOptions);
  });

  it("cancels a pending existing-session wait when its request aborts", async () => {
    const handler = getActPostHandler(null);
    const response = createBrowserRouteResponse();
    const ctrl = new AbortController();
    const pending = handler?.(
      {
        params: {},
        query: {},
        body: { kind: "wait", timeMs: 30_000 },
        signal: ctrl.signal,
      },
      response.res,
    );
    void pending?.catch(() => {});

    ctrl.abort(new Error("request cancelled after browser crash"));

    await expect(pending).rejects.toThrow(/aborted|cancelled/i);
    expect(chromeMcpMocks.evaluateChromeMcpScript).not.toHaveBeenCalled();
  });

  it("rechecks the page url after delayed navigation-triggering interactions", async () => {
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce(42 as never)
      .mockResolvedValueOnce("https://example.com" as never)
      .mockResolvedValueOnce("http://169.254.169.254/latest/meta-data/" as never)
      .mockResolvedValueOnce("http://169.254.169.254/latest/meta-data/" as never);

    const response = await runAction({ kind: "evaluate", fn: "() => document.title" });

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledTimes(4);
    expectNavigationProbeUrls([
      "https://example.com",
      "https://example.com",
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254/latest/meta-data/",
    ]);
  });

  it("checks navigation before retrying a wait predicate", async () => {
    const blockedUrl = "http://169.254.169.254/latest/meta-data/";
    let currentUrl = "https://example.com/start";
    let predicateCalls = 0;
    chromeMcpTargetMocks.probeUrl.mockImplementation(async () => currentUrl);
    chromeMcpTargetMocks.captureDocument.mockResolvedValue({
      binding: { uid: "document-1" },
      url: currentUrl,
    });
    chromeMcpTargetMocks.evaluateDocument
      .mockImplementationOnce(async () => {
        predicateCalls += 1;
        currentUrl = blockedUrl;
        return { kind: "result", ready: false };
      })
      .mockRejectedValueOnce(documentToolError("document uid is stale"));
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        if (opts?.url === blockedUrl) {
          throw new Error("blocked wait navigation");
        }
      },
    );

    await expectActionToThrow(
      {
        kind: "wait",
        fn: "() => { window.location.href = 'http://169.254.169.254/latest/meta-data/'; return false; }",
      },
      "blocked wait navigation",
    );

    expect(predicateCalls).toBe(1);
    expect(chromeMcpTargetMocks.captureDocument).toHaveBeenCalledOnce();
  });

  it("policy-checks the post-snapshot URL before evaluating", async () => {
    const blockedUrl = "http://169.254.169.254/latest/meta-data/";
    chromeMcpTargetMocks.captureDocument.mockResolvedValue({
      binding: { uid: "document-1" },
      url: blockedUrl,
    });
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        if (opts?.url === blockedUrl) {
          throw new Error("blocked wait navigation");
        }
      },
    );

    await expectActionToThrow({ kind: "wait", fn: "() => true" }, "blocked wait navigation");

    expect(chromeMcpTargetMocks.captureDocument).toHaveBeenCalledOnce();
    expect(chromeMcpTargetMocks.evaluateDocument).not.toHaveBeenCalled();
  });

  it("rebinds and rechecks policy after a same-url document replacement", async () => {
    chromeMcpTargetMocks.captureDocument
      .mockResolvedValueOnce({ binding: { uid: "document-1" }, url: "https://example.com/start" })
      .mockResolvedValueOnce({ binding: { uid: "document-2" }, url: "https://example.com/start" });
    chromeMcpTargetMocks.evaluateDocument
      .mockRejectedValueOnce(documentToolError("document uid is stale"))
      .mockResolvedValueOnce({ kind: "result", ready: true });

    const response = await runAction({
      kind: "wait",
      fn: "() => true",
    });

    expect(response.statusCode).toBe(200);
    expect(chromeMcpTargetMocks.captureDocument).toHaveBeenCalledTimes(2);
    expect(chromeMcpTargetMocks.evaluateDocument).toHaveBeenCalledTimes(2);
  });

  it("keeps post-wait navigation verification outside the predicate deadline", async () => {
    chromeMcpTargetMocks.evaluateDocument.mockImplementationOnce(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 240);
      });
      return { kind: "result", ready: true };
    });

    const response = await runAction({
      kind: "wait",
      fn: "() => true",
      timeoutMs: 250,
    });

    expect(response.statusCode).toBe(200);
    expect(chromeMcpTargetMocks.probeUrl).toHaveBeenCalled();
  });

  it("preserves infrastructure and predicate errors", async () => {
    chromeMcpTargetMocks.evaluateDocument.mockRejectedValueOnce(
      new Error("Chrome MCP unavailable"),
    );

    await expectActionToThrow({ kind: "wait", fn: "() => true" }, "Chrome MCP unavailable");
    expect(chromeMcpTargetMocks.captureDocument).toHaveBeenCalledOnce();
    expect(chromeMcpTargetMocks.evaluateDocument).toHaveBeenCalledOnce();

    chromeMcpTargetMocks.evaluateDocument.mockResolvedValueOnce({
      kind: "error",
      message: "predicate failed",
    });

    await expectActionToThrow(
      { kind: "wait", fn: "() => { throw new Error('predicate failed'); }" },
      "predicate failed",
    );
  });

  it("reports a blocked navigation before a predicate infrastructure failure", async () => {
    const blockedUrl = "http://169.254.169.254/latest/meta-data/";
    chromeMcpTargetMocks.probeUrl.mockResolvedValueOnce("https://example.com/start");
    chromeMcpTargetMocks.evaluateDocument.mockImplementationOnce(async () => {
      chromeMcpTargetMocks.probeUrl.mockResolvedValue(blockedUrl);
      throw new Error("Chrome MCP timed out");
    });
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        if (opts?.url === blockedUrl) {
          throw new Error("blocked wait navigation");
        }
      },
    );

    await expectActionToThrow(
      { kind: "wait", fn: "async () => await new Promise(() => {})" },
      "blocked wait navigation",
    );
  });

  it("policy-checks URL-only and time-only waits inside the pinned session", async () => {
    const blockedUrl = "http://169.254.169.254/latest/meta-data/";
    chromeMcpTargetMocks.probeUrl
      .mockResolvedValueOnce("https://example.com")
      .mockResolvedValueOnce(blockedUrl);
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        if (opts?.url === blockedUrl) {
          throw new Error("blocked wait navigation");
        }
      },
    );
    await expectActionToThrow({ kind: "wait", url: "**/latest/**" }, "blocked wait navigation");

    const startedAt = Date.now();
    let blockedProbeAt = startedAt;
    chromeMcpTargetMocks.probeUrl
      .mockResolvedValueOnce("https://example.com")
      .mockImplementationOnce(async () => {
        blockedProbeAt = Date.now();
        return blockedUrl;
      });
    await expectActionToThrow({ kind: "wait", timeMs: 25 }, "blocked wait navigation");
    expect(blockedProbeAt - startedAt).toBeGreaterThanOrEqual(25);
    expect(chromeMcpTargetMocks.probeUrl).toHaveBeenCalledTimes(4);
    expect(chromeMcpMocks.withChromeMcpTargetSession).toHaveBeenCalledTimes(2);
  });

  it("normalizes statement-body evaluate sources before Chrome MCP execution", async () => {
    chromeMcpMocks.evaluateChromeMcpScript.mockResolvedValueOnce(42 as never);

    const response = await runAction(
      { kind: "evaluate", fn: "const value = 41; return value + 1;" },
      null,
    );

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledOnce();
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledWith(
      expect.objectContaining({
        fn: "async () => {\nconst value = 41; return value + 1;\n}",
      }),
    );
  });

  it("normalizes ref-scoped statement-body evaluate sources before Chrome MCP execution", async () => {
    chromeMcpMocks.evaluateChromeMcpScript.mockResolvedValueOnce("Ada" as never);

    const response = await runAction(
      { kind: "evaluate", ref: "7", fn: "const text = el.textContent; return text;" },
      null,
    );

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledOnce();
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledWith(
      expect.objectContaining({
        args: ["7"],
        fn: "async (el) => {\nconst text = el.textContent; return text;\n}",
      }),
    );
  });

  it("blocks evaluate before execution when the current tab URL is disallowed", async () => {
    routeState.tab.url = "http://169.254.169.254/latest/meta-data/";
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        const url = opts?.url ?? "";
        if (url.includes("169.254.169.254")) {
          throw new Error("blocked current tab");
        }
      },
    );

    await expectActionToThrow(
      { kind: "evaluate", fn: "() => document.body.innerText" },
      "blocked current tab",
    );
    expect(chromeMcpMocks.evaluateChromeMcpScript).not.toHaveBeenCalled();
    expectNavigationProbeUrls(["http://169.254.169.254/latest/meta-data/"]);
  });

  it("checks URLs for tabs opened during the interaction window", async () => {
    routeState.profileCtx.listTabs
      .mockResolvedValueOnce([
        {
          targetId: "7",
          url: "https://example.com",
        },
      ])
      .mockResolvedValueOnce([
        {
          targetId: "7",
          url: "https://example.com",
        },
        {
          targetId: "9",
          url: "http://169.254.169.254/latest/meta-data/",
        },
      ]);

    const response = await runAction({ kind: "click", ref: "btn-1" });

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.clickChromeMcpElement).toHaveBeenCalledOnce();
    expectNavigationProbeUrls([
      "https://example.com",
      "https://example.com",
      "https://example.com",
      "https://example.com",
      "http://169.254.169.254/latest/meta-data/",
    ]);
  });

  it("fails closed when a newly opened tab URL is blocked", async () => {
    routeState.profileCtx.listTabs
      .mockResolvedValueOnce([
        {
          targetId: "7",
          url: "https://example.com",
        },
      ])
      .mockResolvedValueOnce([
        {
          targetId: "7",
          url: "https://example.com",
        },
        {
          targetId: "9",
          url: "http://169.254.169.254/latest/meta-data/",
        },
      ]);
    navigationGuardMocks.assertBrowserNavigationResultAllowed.mockImplementation(
      async (opts?: { url: string }) => {
        const url = opts?.url ?? "";
        if (url.includes("169.254.169.254")) {
          throw new Error("blocked new tab");
        }
      },
    );

    await expectActionToThrow({ kind: "click", ref: "btn-1" }, "blocked new tab");
    expect(chromeMcpMocks.clickChromeMcpElement).toHaveBeenCalledOnce();
  });

  it("fails closed when location probes never return a usable url", async () => {
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never)
      .mockResolvedValueOnce(undefined as never)
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce("   " as never);

    await expectActionToReject({ kind: "evaluate", fn: "() => 1" });
    expectNavigationProbeUrls(["https://example.com"]);
  });

  it("fails closed when a later post-action probe becomes unreadable", async () => {
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never) // action evaluate
      .mockResolvedValueOnce("https://example.com" as never) // location probe 1
      .mockResolvedValueOnce(undefined as never) // location probe 2 - unreadable
      .mockResolvedValueOnce(undefined as never) // location probe 3 - unreadable
      .mockResolvedValueOnce(undefined as never); // follow-up probe - still unreadable

    await expectActionToReject({ kind: "evaluate", fn: "() => 1" });
    expectNavigationProbeUrls(["https://example.com", "https://example.com"]);
  });

  it("confirms stability via follow-up probe when URL changes on the last loop iteration", async () => {
    // Probe 1 (action evaluate result): returns the action value
    // Location probe 1 (0ms): fails (context churn)
    // Location probe 2 (250ms): reads safe URL A
    // Location probe 3 (500ms): reads safe URL B (late navigation)
    // Follow-up probe (500ms later): reads URL B again → stable, success
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never) // action evaluate result
      .mockRejectedValueOnce(new Error("context churn") as never) // location probe 1 fails
      .mockResolvedValueOnce("https://example.com" as never) // location probe 2: URL A
      .mockResolvedValueOnce("https://safe-redirect.com" as never) // location probe 3: URL B (changed)
      .mockResolvedValueOnce("https://safe-redirect.com" as never); // follow-up: URL B again → stable

    const response = await runAction({ kind: "evaluate", fn: "() => 1" });

    expect(response.statusCode).toBe(200);
    // 1 action call + 5 location probes (3 in loop + 1 failed + 1 follow-up)
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledTimes(5);
    expectNavigationProbeUrls([
      "https://example.com",
      "https://example.com",
      "https://safe-redirect.com",
      "https://safe-redirect.com",
    ]);
  });

  it("keeps probing through the full window before declaring navigation stable", async () => {
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never) // action evaluate result
      .mockResolvedValueOnce("https://example.com" as never) // location probe 1
      .mockResolvedValueOnce("https://example.com" as never) // location probe 2
      .mockResolvedValueOnce("https://safe-redirect.com" as never) // location probe 3
      .mockResolvedValueOnce("https://safe-redirect.com" as never); // follow-up confirms late redirect

    const response = await runAction({ kind: "evaluate", fn: "() => 1" });

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalledTimes(5);
    expectNavigationProbeUrls([
      "https://example.com",
      "https://example.com",
      "https://example.com",
      "https://safe-redirect.com",
      "https://safe-redirect.com",
    ]);
  });

  it("fails closed when follow-up probe sees yet another URL change", async () => {
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never) // action evaluate result
      .mockResolvedValueOnce("https://a.com" as never) // location probe 1
      .mockResolvedValueOnce("https://b.com" as never) // location probe 2: changed
      .mockResolvedValueOnce("https://c.com" as never) // location probe 3: changed again
      .mockResolvedValueOnce("https://d.com" as never); // follow-up: still changing

    await expectActionToReject({ kind: "evaluate", fn: "() => 1" });
  });

  it("fails closed when a probe error follows two stable reads", async () => {
    // Probes 1 + 2 match (sawStableAllowedUrl would be true), probe 3 throws.
    // Guard must NOT return success — the throw invalidates prior stability.
    chromeMcpMocks.evaluateChromeMcpScript
      .mockResolvedValueOnce("result" as never) // action evaluate result
      .mockResolvedValueOnce("https://example.com" as never) // location probe 1
      .mockResolvedValueOnce("https://example.com" as never) // location probe 2 → stable pair
      .mockRejectedValueOnce(new Error("context destroyed") as never) // location probe 3 → error
      .mockRejectedValueOnce(new Error("context destroyed") as never); // follow-up → still errored

    await expectActionToReject({ kind: "evaluate", fn: "() => 1" });
    expectNavigationProbeUrls([
      "https://example.com",
      "https://example.com",
      "https://example.com",
    ]);
  });

  it("skips the guard when no SSRF policy is configured", async () => {
    const response = await runAction({ kind: "press", key: "Enter" }, null);

    expect(response.statusCode).toBe(200);
    expect(chromeMcpMocks.pressChromeMcpKey).toHaveBeenCalledOnce();
    expect(chromeMcpMocks.evaluateChromeMcpScript).not.toHaveBeenCalled();
    expect(routeState.profileCtx.listTabs).not.toHaveBeenCalled();
    expect(navigationGuardMocks.assertBrowserNavigationResultAllowed).not.toHaveBeenCalled();
  });

  it("still probes navigation when the interaction command throws", async () => {
    chromeMcpMocks.clickChromeMcpElement.mockImplementationOnce(() => {
      throw new Error("stale element");
    });

    await expectActionToThrow({ kind: "click", ref: "btn-1" }, "stale element");
    expect(chromeMcpMocks.evaluateChromeMcpScript).toHaveBeenCalled();
    expect(navigationGuardMocks.assertBrowserNavigationResultAllowed).toHaveBeenCalled();
  });
});
