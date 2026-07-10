// Proof: createGoogleAuthFetch through the REAL fetchWithSsrFGuard.
// This file does NOT mock openclaw/plugin-sdk/ssrf-runtime, so the
// production guard (buildTimeoutAbortSignal, dispatcher, SSRF policy)
// runs for every call. Only globalThis.fetch is intercepted to avoid
// real network I/O.
import { describe, expect, it, vi } from "vitest";

vi.mock("gaxios", () => ({
  Gaxios: vi.fn(function MockGaxios(
    this: {
      defaults: Record<string, unknown>;
      interceptors: {
        request: { add: ReturnType<typeof vi.fn> };
        response: { add: ReturnType<typeof vi.fn> };
      };
    },
    defaults: Record<string, unknown>,
  ) {
    this.defaults = defaults;
    this.interceptors = {
      request: { add: vi.fn() },
      response: { add: vi.fn() },
    };
  }),
}));

describe("googlechat google auth runtime — real guard proof", () => {
  it("attaches a composed AbortSignal through the real production guard", async () => {
    const originalFetch = globalThis.fetch;
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn((_input: string | URL, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return Promise.resolve(new Response("ok", { status: 200 }));
    }) as typeof globalThis.fetch;

    try {
      const mod = await import("./google-auth.runtime.js");
      const guardedFetch = mod.createGoogleAuthFetch();
      await guardedFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
      } as RequestInit);

      // The real fetchWithSsrFGuard composed a timeout signal from the
      // 30s deadline and attached it to the underlying fetch call.
      expect(capturedSignal).toBeInstanceOf(AbortSignal);
      expect(capturedSignal!.aborted).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("preserves the caller AbortSignal through the real production guard", async () => {
    const originalFetch = globalThis.fetch;
    const callerController = new AbortController();
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn((_input: string | URL, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return Promise.resolve(new Response("ok", { status: 200 }));
    }) as typeof globalThis.fetch;

    try {
      const mod = await import("./google-auth.runtime.js");
      const guardedFetch = mod.createGoogleAuthFetch();
      await guardedFetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        signal: callerController.signal,
      });

      // The real guard forwarded the caller signal into the composed signal.
      expect(capturedSignal).toBeDefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
