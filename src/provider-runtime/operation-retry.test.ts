// Provider operation retry tests cover retry timing, abort behavior,
// and transient error classification.
import { describe, expect, it, vi } from "vitest";
import {
  executeProviderOperationWithRetry,
  resolveTransientProviderAttempts,
} from "./operation-retry.js";

describe("resolveTransientProviderAttempts", () => {
  it("does not round malformed attempt counts", () => {
    expect(resolveTransientProviderAttempts({ attempts: 1.5 })).toBe(1);
    expect(resolveTransientProviderAttempts({ attempts: Number.NaN })).toBe(1);
    expect(resolveTransientProviderAttempts({ attempts: Number.POSITIVE_INFINITY })).toBe(1);
    expect(resolveTransientProviderAttempts({ attempts: Number.MAX_SAFE_INTEGER + 1 })).toBe(1);
  });

  it("keeps valid attempt counts as integers", () => {
    expect(resolveTransientProviderAttempts({ attempts: 0 })).toBe(1);
    expect(resolveTransientProviderAttempts({ attempts: 3 })).toBe(3);
  });
});

describe("executeProviderOperationWithRetry", () => {
  it("does not turn fractional attempts into an extra execution", async () => {
    const operation = vi.fn(async () => {
      const error = new Error("HTTP 503");
      Object.assign(error, { status: 503 });
      throw error;
    });

    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: {
          attempts: 1.5,
          baseDelayMs: 0,
          maxDelayMs: 0,
        },
      }),
    ).rejects.toThrow("HTTP 503");

    expect(operation).toHaveBeenCalledTimes(1);
  });
});

describe("transient error classification", () => {
  function makeError(code: string) {
    const error = new Error("fetch failed");
    Object.assign(error, { cause: Object.assign(new Error("connect error"), { code }) });
    return error;
  }

  function makeOnceThrower(error: Error) {
    let called = 0;
    return vi.fn(async () => {
      called += 1;
      if (called === 1) {
        throw error;
      }
      return "ok";
    });
  }

  it("retries newly covered transient network error codes", async () => {
    const newlyCovered = ["EPIPE", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND"];
    for (const code of newlyCovered) {
      const operation = makeOnceThrower(makeError(code));
      await expect(
        executeProviderOperationWithRetry({
          provider: "test",
          stage: "read",
          operation,
          retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
        }),
        `${code} should be retried`,
      ).resolves.toBe("ok");
      expect(operation).toHaveBeenCalledTimes(2);
    }
  });

  it("retries EAI_AGAIN (pre-existing code)", async () => {
    const operation = makeOnceThrower(makeError("EAI_AGAIN"));
    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    ).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("does not retry 4xx status errors", async () => {
    const operation = vi.fn(async () => {
      const error = Object.assign(new Error("Bad Request"), { status: 400 });
      throw error;
    });
    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    ).rejects.toThrow("Bad Request");
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("retries 5xx status errors", async () => {
    const operation = makeOnceThrower(Object.assign(new Error("Server Error"), { status: 503 }));
    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    ).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("retries transient codes in the top-level error message", async () => {
    const error = new Error("connect ECONNRESET 127.0.0.1:443");
    const operation = makeOnceThrower(error);
    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    ).resolves.toBe("ok");
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-transient errors", async () => {
    const error = new Error("ENOENT: no such file or directory");
    const operation = vi.fn(async () => {
      throw error;
    });
    await expect(
      executeProviderOperationWithRetry({
        provider: "test",
        stage: "read",
        operation,
        retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 },
      }),
    ).rejects.toThrow("ENOENT");
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
