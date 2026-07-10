import { describe, expect, it, vi } from "vitest";
import { releaseRetainedSessionLockWithTimeout } from "./attempt.release-lock-timeout.js";

describe("releaseRetainedSessionLockWithTimeout", () => {
  it("clears the teardown timeout after a normal release", async () => {
    vi.useFakeTimers();
    try {
      const releaseRetainedSessionLock = vi.fn(async () => {});

      await expect(
        releaseRetainedSessionLockWithTimeout({ releaseRetainedSessionLock, timeoutMs: 30_000 }),
      ).resolves.toBe("released");

      expect(releaseRetainedSessionLock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns timeout when retained lock release does not settle", async () => {
    vi.useFakeTimers();
    try {
      const releaseRetainedSessionLock = vi.fn(
        () =>
          new Promise<void>(() => {
            // Intentionally never settles.
          }),
      );
      const release = releaseRetainedSessionLockWithTimeout({
        releaseRetainedSessionLock,
        timeoutMs: 30_000,
      });

      await vi.advanceTimersByTimeAsync(30_000);

      await expect(release).resolves.toBe("timeout");
      expect(releaseRetainedSessionLock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
