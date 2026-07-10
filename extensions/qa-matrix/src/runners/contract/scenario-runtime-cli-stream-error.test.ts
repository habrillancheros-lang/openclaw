import type { ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolvePreferredOpenClawTmpDir } from "openclaw/plugin-sdk/temp-path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
  children: [] as unknown[],
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  childProcessMocks.spawn.mockImplementation((...args: Parameters<typeof actual.spawn>) => {
    const child = actual.spawn(...args);
    childProcessMocks.children.push(child);
    return child;
  });
  return {
    ...actual,
    spawn: childProcessMocks.spawn,
  };
});

import { startMatrixQaOpenClawCli } from "./scenario-runtime-cli.js";

async function createCliRoot(): Promise<string> {
  const root = await mkdtemp(
    path.join(resolvePreferredOpenClawTmpDir(), "matrix-qa-cli-stream-error-"),
  );
  await mkdir(path.join(root, "dist"));
  await writeFile(path.join(root, "dist", "index.mjs"), "setInterval(() => {}, 1000);\n");
  return root;
}

function latestChild(): ChildProcess {
  const child = childProcessMocks.children.at(-1) as ChildProcess | undefined;
  expect(child).toBeDefined();
  return child as ChildProcess;
}

async function waitForChildClose(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
}

describe("Matrix QA CLI runtime stream errors", () => {
  beforeEach(() => {
    childProcessMocks.children.length = 0;
    childProcessMocks.spawn.mockClear();
  });

  it("rejects when stdout emits a stream error", async () => {
    const root = await createCliRoot();
    let child: ChildProcess | undefined;
    try {
      const session = startMatrixQaOpenClawCli({
        args: ["matrix", "verify", "self"],
        cwd: root,
        env: process.env,
        timeoutMs: 5_000,
      });
      child = latestChild();

      child.stdout?.emit("error", new Error("stdout pipe failed"));

      await expect(session.wait()).rejects.toThrow(/stdout stream error: stdout pipe failed/u);
    } finally {
      await waitForChildClose(child);
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects when stderr emits a stream error", async () => {
    const root = await createCliRoot();
    let child: ChildProcess | undefined;
    try {
      const session = startMatrixQaOpenClawCli({
        args: ["matrix", "verify", "self"],
        cwd: root,
        env: process.env,
        timeoutMs: 5_000,
      });
      child = latestChild();

      child.stderr?.emit("error", new Error("stderr pipe failed"));

      await expect(session.wait()).rejects.toThrow(/stderr stream error: stderr pipe failed/u);
    } finally {
      await waitForChildClose(child);
      await rm(root, { force: true, recursive: true });
    }
  });
});
