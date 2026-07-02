// find tool tests cover custom search operation wiring and result-limit
// normalization for session file discovery.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureTool } from "../../utils/tools-manager.js";
import { createFindToolDefinition, type FindOperations } from "./find.js";

vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
}));

vi.mock("../../utils/tools-manager.js", () => ({
  ensureTool: vi.fn(),
}));

type MockChild = ChildProcessWithoutNullStreams & {
  stdout: PassThrough;
  stderr: PassThrough;
  killMock: ReturnType<typeof vi.fn>;
};

function createChild(): MockChild {
  const kill = vi.fn(() => true);
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill,
    killMock: kill,
  }) as unknown as MockChild;
}

afterEach(() => {
  vi.clearAllMocks();
});

function operations(results: string[]): FindOperations {
  return {
    exists: () => true,
    glob: (_pattern, _cwd, options) => results.slice(0, options.limit),
  };
}

function textContent(
  result: Awaited<ReturnType<ReturnType<typeof createFindToolDefinition>["execute"]>>,
): string {
  const first = result.content[0];
  return first?.type === "text" ? (first.text ?? "") : "";
}

describe("find tool", () => {
  it("clamps non-positive limits before delegating to custom search operations", async () => {
    // Clamp before delegation so custom backends never receive a zero/negative
    // limit that could make real matches disappear.
    const tool = createFindToolDefinition("/workspace", {
      operations: operations(["/workspace/a.ts", "/workspace/b.ts"]),
    });

    const result = await tool.execute(
      "call-1",
      { pattern: "*.ts", limit: -4 },
      undefined,
      undefined,
      {} as never,
    );

    expect(textContent(result)).toBe("a.ts\n\n[1 results limit reached]");
    expect(result.details?.resultLimitReached).toBe(1);
  });

  it("uses the default limit for non-finite values", async () => {
    const tool = createFindToolDefinition("/workspace", {
      operations: operations(["/workspace/a.ts", "/workspace/b.ts"]),
    });

    const result = await tool.execute(
      "call-1",
      { pattern: "*.ts", limit: Number.POSITIVE_INFINITY },
      undefined,
      undefined,
      {} as never,
    );

    expect(textContent(result)).toBe("a.ts\nb.ts");
    expect(result.details).toBeUndefined();
  });
});

describe("find tool stopChild sentinel", () => {
  it("stops child on spawn error and prevents recursive kill via sentinel", async () => {
    // Simulate: fd spawn fails → error event → cleanup() → stopChild kills child.
    // Node then emits close (child exited by kill) → cleanup called again.
    // The stopChildKilling sentinel must prevent a second kill call.
    const child = createChild();
    vi.mocked(spawn).mockReturnValue(child);
    vi.mocked(ensureTool).mockResolvedValue("fd");

    const tool = createFindToolDefinition("/workspace");
    const result = tool.execute("call-1", { pattern: "*.ts" }, undefined, undefined, {} as never);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());

    // Step 1: trigger spawn error → cleanup() → stopChild?.() → kill()
    child.emit("error", new Error("ENOENT"));
    // Verify settle fired → promise rejected
    await expect(result).rejects.toThrow("Failed to run fd");
    // Verify stopChild killed the child exactly once
    expect(child.killMock).toHaveBeenCalledTimes(1);

    // Step 2: Node emits close after kill — sentinel must prevent re-entry
    child.emit("close", null, "SIGTERM");
    // kill was NOT called a second time
    expect(child.killMock).toHaveBeenCalledTimes(1);
  });
});
