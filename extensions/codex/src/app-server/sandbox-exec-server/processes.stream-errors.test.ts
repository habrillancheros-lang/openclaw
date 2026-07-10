// Codex tests cover sandbox exec-server child-process stream error handling.
import { EventEmitter } from "node:events";
import { embeddedAgentLog } from "openclaw/plugin-sdk/agent-harness-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { createSandboxContext } from "../sandbox-exec-server.test-helpers.js";
import { startProcess } from "./processes.js";
import type { ManagedProcess, OpenClawExecServer } from "./types.js";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: spawnMock };
});

type FakeChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
  stdin: { end: ReturnType<typeof vi.fn> };
  kill: ReturnType<typeof vi.fn>;
};

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { end: vi.fn() };
  child.kill = vi.fn();
  return child;
}

function fakeSocket(): WebSocket {
  return { readyState: 1, send: vi.fn() } as unknown as WebSocket;
}

function fakeExecServer(): OpenClawExecServer {
  return { sandbox: createSandboxContext({}) } as unknown as OpenClawExecServer;
}

async function startFakeProcess(
  processId: string,
): Promise<{ managed: ManagedProcess; child: FakeChild }> {
  const child = makeFakeChild();
  spawnMock.mockReturnValueOnce(child);
  const processes = new Map<string, ManagedProcess>();
  await startProcess(fakeExecServer(), processes, fakeSocket(), {
    processId,
    argv: ["echo", "hi"],
    cwd: "/workspace",
  });
  const managed = processes.get(processId);
  if (!managed) {
    throw new Error("managed process was not registered");
  }
  return { managed, child };
}

describe("sandbox exec-server child stream error handling", () => {
  afterEach(() => {
    spawnMock.mockReset();
    vi.restoreAllMocks();
  });

  it("terminates the child on a stdout stream error without pre-closing it", async () => {
    const { managed, child } = await startFakeProcess("stdout-fail");

    child.stdout.emit("error", new Error("EPIPE stdout broken"));

    // Failure is recorded and the child is terminated, but the process is not
    // reported closed yet — the real "close" event stays the finalization owner.
    expect(managed.failure).toBe("EPIPE stdout broken");
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(managed.closed).toBe(false);

    // The subsequent close finalizes exactly once.
    child.emit("close", null);
    expect(managed.closed).toBe(true);
  });

  it("logs a warning on a stderr stream error and keeps the process alive", async () => {
    const warnSpy = vi.spyOn(embeddedAgentLog, "warn").mockImplementation(() => undefined);
    const { managed, child } = await startFakeProcess("stderr-fail");

    child.stderr.emit("error", new Error("EPIPE stderr broken"));

    expect(warnSpy).toHaveBeenCalledWith("codex sandbox stderr stream failed", {
      error: expect.any(Error),
    });
    expect(child.kill).not.toHaveBeenCalled();
    expect(managed.closed).toBe(false);
    expect(managed.failure).toBeNull();
  });
});
