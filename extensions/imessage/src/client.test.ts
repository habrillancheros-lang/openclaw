// iMessage tests cover the RPC client lifecycle and child-process stream error handling.
import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMessageRpcClient } from "./client.js";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

// A dead imsg helper can emit an async `error` on any of its stdio streams. On
// a raw EventEmitter an unhandled `error` throws synchronously, which in the
// real gateway surfaces as an uncaughtException and crashes the process (#75438
// covered stdin only). The mock child mirrors that stdio shape so we can assert
// each stream's `error` is caught and routed to failAll.
type MockChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: EventEmitter & {
    write: (line: string, cb?: (err?: Error | null) => void) => boolean;
    end: ReturnType<typeof vi.fn>;
  };
  killed: boolean;
  kill: ReturnType<typeof vi.fn>;
};

function createMockChild(): MockChild {
  const child = new EventEmitter() as MockChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const stdin = new EventEmitter() as MockChild["stdin"];
  // Resolve every write cleanly so the pending request only settles via the
  // stream error path under test.
  stdin.write = (_line, cb) => {
    cb?.(null);
    return true;
  };
  stdin.end = vi.fn();
  child.stdin = stdin;
  child.killed = false;
  child.kill = vi.fn(() => {
    child.killed = true;
    return true;
  });
  return child;
}

describe("IMessageRpcClient.stop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function startClientWithMockChild() {
    const child = createMockChild();
    spawnMock.mockReturnValue(
      child as unknown as childProcess.ChildProcessWithoutNullStreams,
    );
    const client = new IMessageRpcClient();
    // Bypass the test-env guard so we can exercise the lifecycle with a mock child.
    const originalVitest = process.env.VITEST;
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.VITEST = "";
    process.env.NODE_ENV = "production";
    try {
      await client.start();
    } finally {
      process.env.VITEST = originalVitest;
      process.env.NODE_ENV = originalNodeEnv;
    }
    return { client, child };
  }

  it("clears the SIGTERM fallback timer when the child has already exited", async () => {
    const { client, child } = await startClientWithMockChild();
    const stopPromise = client.stop();

    // Simulate the child exiting immediately.
    child.emit("close", 0, null);

    await stopPromise;

    expect(child.stdin.end).toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();

    // The 500ms fallback timer must be cleared as soon as stop settles, not
    // left running until it fires.
    expect(vi.getTimerCount()).toBe(0);

    // Advance time to confirm no timer fires after settlement.
    vi.advanceTimersByTime(600);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends SIGTERM when the child has not exited within 500ms", async () => {
    const { client, child } = await startClientWithMockChild();
    const stopPromise = client.stop();
    vi.advanceTimersByTime(500);
    await stopPromise;

    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });
});

describe("IMessageRpcClient child stream error handling", () => {
  let child: MockChild;

  beforeEach(() => {
    // start() refuses to spawn under a test env; clear the markers so the real
    // spawn/listener wiring runs against the mock child.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VITEST", "");
    child = createMockChild();
    spawnMock.mockReset().mockReturnValue(child);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["stdout", "stderr", "stdin"] as const)(
    "catches a %s stream error and rejects in-flight requests instead of crashing",
    async (streamName) => {
      const { IMessageRpcClient: Client } = await import("./client.js");
      const client = new Client({ cliPath: "imsg" });
      await client.start();

      const pending = client.request("ping", {}, { timeoutMs: 0 });
      // Keep the rejection from surfacing as an unhandled rejection before we
      // assert on it.
      pending.catch(() => {});

      const streamError = new Error(`${streamName} broke`);
      expect(() => child[streamName].emit("error", streamError)).not.toThrow();

      await expect(pending).rejects.toThrow(`${streamName} broke`);
      await expect(client.waitForClose()).resolves.toBeUndefined();
      expect(child.kill).toHaveBeenCalledOnce();
      expect(child.kill).toHaveBeenCalledWith("SIGTERM");

      await client.stop();
    },
  );

  it("settles the client after a real child stdout stream failure", async () => {
    const childProcessMod =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const realChild = childProcessMod.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    spawnMock.mockReturnValueOnce(realChild);
    const { IMessageRpcClient: Client } = await import("./client.js");
    const client = new Client({ cliPath: "imsg" });
    await client.start();

    try {
      const pending = client.request("ping", {}, { timeoutMs: 0 });
      pending.catch(() => {});
      realChild.stdout.destroy(new Error("real stdout failure"));

      await expect(pending).rejects.toThrow("real stdout failure");
      await expect(client.waitForClose()).resolves.toBeUndefined();
      expect(realChild.killed).toBe(true);
    } finally {
      if (!realChild.killed) {
        realChild.kill("SIGTERM");
      }
      await client.stop();
    }
  });
});
