// IMessage RPC client tests cover lifecycle edge cases.
import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMessageRpcClient } from "./client.js";

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof childProcess>("node:child_process");
  return {
    ...actual,
    spawn: vi.fn(),
  };
});

function createMockChild() {
  const stdin =
    new EventEmitter() as unknown as childProcess.ChildProcessWithoutNullStreams["stdin"] & {
      end: ReturnType<typeof vi.fn>;
    };
  stdin.end = vi.fn();

  const child = new EventEmitter() as unknown as childProcess.ChildProcessWithoutNullStreams & {
    stdin: typeof stdin;
    killed: boolean;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdin = stdin;
  child.killed = false;
  child.kill = vi.fn();
  child.stderr = null;
  child.stdout = new EventEmitter() as unknown as typeof child.stdout;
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

    // The 500ms fallback timer must not keep the event loop alive.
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
