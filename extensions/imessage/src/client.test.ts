// IMessage RPC client tests cover lifecycle edge cases.
import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMessageRpcClient } from "./client.js";

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof childProcess>("node:child_process");
  return {
    ...actual,
    spawn: vi.fn(),
  };
});

type MockStdin = EventEmitter & {
  end: ReturnType<typeof vi.fn>;
};

type MockChild = EventEmitter & {
  stdin: MockStdin;
  stderr: Readable | null;
  stdout: EventEmitter;
  killed: boolean;
  kill: ReturnType<typeof vi.fn>;
};

function createMockChild(): MockChild {
  const stdin = new EventEmitter() as MockStdin;
  stdin.end = vi.fn();

  const child = new EventEmitter() as MockChild;
  child.stdin = stdin;
  child.stderr = null;
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = vi.fn();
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
    vi.mocked(childProcess.spawn).mockReturnValue(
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
