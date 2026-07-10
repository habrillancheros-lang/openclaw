import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_DASHBOARD_WORKSPACE } from "./default-workspace.js";
import type { DashboardTab, WorkspaceDoc } from "./schema.js";
import { DashboardStore, filterWorkspaceForOperator, isTabVisibleToOperator } from "./store.js";

async function withTempStateDir<T>(run: (stateDir: string) => Promise<T>): Promise<T> {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-dashboard-"));
  try {
    return await run(stateDir);
  } finally {
    await fs.rm(stateDir, { recursive: true, force: true });
  }
}

async function readJsonFile(filePath: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("DashboardStore", () => {
  it("seeds workspace.json on first read", async () => {
    await withTempStateDir(async (stateDir) => {
      const store = new DashboardStore({ stateDir });

      const doc = await store.read();

      expect(doc.tabs[0]).toMatchObject({
        slug: "main",
        title: "Overview",
        createdBy: "system",
      });
      expect(doc.workspaceVersion).toBe(1);
      expect(await readJsonFile(store.workspacePath)).toEqual(doc);
    });
  });

  it("keeps a 20-entry undo ring and restores the newest snapshot", async () => {
    await withTempStateDir(async (stateDir) => {
      const store = new DashboardStore({ stateDir });
      await store.read();

      for (let index = 1; index <= 21; index += 1) {
        await store.mutate(
          (draft) => {
            draft.tabs[0]!.title = `Overview ${index}`;
          },
          { actor: "user" },
        );
      }

      const undoFiles = (await fs.readdir(store.undoDir)).toSorted();
      expect(undoFiles).toHaveLength(20);
      const snapshotTitles = await Promise.all(
        undoFiles.map(async (fileName) => {
          const snapshot = (await readJsonFile(path.join(store.undoDir, fileName))) as {
            tabs: Array<{ title: string }>;
          };
          return snapshot.tabs[0]?.title;
        }),
      );
      expect(snapshotTitles).not.toContain("Overview");
      expect(snapshotTitles).toContain("Overview 20");

      const restored = await store.undo();

      expect(restored.tabs[0]?.title).toBe("Overview 20");
      expect(await readJsonFile(store.workspacePath)).toEqual(restored);
    });
  });

  it("rejects oversized mutations without changing the document on disk", async () => {
    await withTempStateDir(async (stateDir) => {
      const store = new DashboardStore({ stateDir });
      const before = await store.read();

      await expect(
        store.mutate(
          (draft) => {
            draft.tabs[0]!.widgets[0]!.props = { text: "x".repeat(300_000) };
          },
          { actor: "user" },
        ),
      ).rejects.toThrow("workspace document exceeds 256 KB");

      expect(await readJsonFile(store.workspacePath)).toEqual(before);
      expect(fsSync.existsSync(store.undoDir)).toBe(false);
    });
  });

  it("serializes concurrent mutations through the process mutex", async () => {
    await withTempStateDir(async (stateDir) => {
      const store = new DashboardStore({ stateDir });
      await store.read();
      const firstGate = deferred();
      const order: string[] = [];

      const first = store.mutate(
        async (draft) => {
          order.push("first:start");
          await firstGate.promise;
          draft.tabs[0]!.title = "First";
          order.push("first:end");
        },
        { actor: "user" },
      );
      await viWaitFor(() => expect(order).toEqual(["first:start"]));

      const second = store.mutate(
        (draft) => {
          order.push("second");
          draft.tabs[0]!.title = `${draft.tabs[0]!.title} Second`;
        },
        { actor: "user" },
      );

      await Promise.resolve();
      expect(order).toEqual(["first:start"]);
      firstGate.resolve();
      await Promise.all([first, second]);

      expect(order).toEqual(["first:start", "first:end", "second"]);
      expect((await store.read()).tabs[0]?.title).toBe("First Second");
    });
  });
});

function docWithTabs(): WorkspaceDoc {
  const doc = structuredClone(DEFAULT_DASHBOARD_WORKSPACE) as WorkspaceDoc;
  doc.tabs = [
    { slug: "shared", title: "Shared", hidden: false, createdBy: "user", widgets: [] },
    {
      slug: "a-private",
      title: "A private",
      hidden: false,
      createdBy: "user",
      visibility: "private",
      owner: "device:a",
      widgets: [],
    },
    {
      slug: "b-private",
      title: "B private",
      hidden: false,
      createdBy: "user",
      visibility: "private",
      owner: "device:b",
      widgets: [],
    },
  ];
  doc.prefs = { tabOrder: ["shared", "a-private", "b-private"] };
  return doc;
}

describe("filterWorkspaceForOperator (#101152)", () => {
  it("hides another operator's private tab and prunes tabOrder", () => {
    const filtered = filterWorkspaceForOperator(docWithTabs(), "device:a");
    expect(filtered.tabs.map((tab) => tab.slug)).toEqual(["shared", "a-private"]);
    expect(filtered.prefs.tabOrder).toEqual(["shared", "a-private"]);
  });

  it("shows an operator only their own private tab plus shared tabs", () => {
    const filtered = filterWorkspaceForOperator(docWithTabs(), "device:b");
    expect(filtered.tabs.map((tab) => tab.slug)).toEqual(["shared", "b-private"]);
  });

  it("fail-closed: an unidentified operator sees no private tabs", () => {
    const filtered = filterWorkspaceForOperator(docWithTabs(), null);
    expect(filtered.tabs.map((tab) => tab.slug)).toEqual(["shared"]);
    expect(filtered.prefs.tabOrder).toEqual(["shared"]);
  });

  it("returns the same reference when nothing is filtered", () => {
    const doc = structuredClone(DEFAULT_DASHBOARD_WORKSPACE) as WorkspaceDoc;
    expect(filterWorkspaceForOperator(doc, null)).toBe(doc);
  });

  it("isTabVisibleToOperator treats shared/unmarked tabs as public", () => {
    const shared: DashboardTab = {
      slug: "s",
      title: "S",
      hidden: false,
      createdBy: "user",
      widgets: [],
    };
    expect(isTabVisibleToOperator(shared, null)).toBe(true);
    const priv: DashboardTab = { ...shared, visibility: "private", owner: "device:a" };
    expect(isTabVisibleToOperator(priv, "device:a")).toBe(true);
    expect(isTabVisibleToOperator(priv, "device:z")).toBe(false);
  });
});

async function viWaitFor(assertion: () => void): Promise<void> {
  const deadline = Date.now() + 1000;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
    }
  }
}
