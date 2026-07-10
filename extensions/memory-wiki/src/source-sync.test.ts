// Memory Wiki tests cover source sync plugin behavior.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { syncMemoryWikiImportedSources } from "./source-sync.js";

const { syncBridgeMock, syncUnsafeLocalMock, refreshIndexesMock } = vi.hoisted(() => ({
  syncBridgeMock: vi.fn(),
  syncUnsafeLocalMock: vi.fn(),
  refreshIndexesMock: vi.fn(),
}));

vi.mock("./bridge.js", () => ({
  syncMemoryWikiBridgeSources: syncBridgeMock,
}));

vi.mock("./unsafe-local.js", () => ({
  syncMemoryWikiUnsafeLocalSources: syncUnsafeLocalMock,
}));

vi.mock("./compile.js", () => ({
  refreshMemoryWikiIndexesAfterImport: refreshIndexesMock,
}));

const bridgeResult = {
  importedCount: 1,
  updatedCount: 2,
  skippedCount: 3,
  removedCount: 4,
  artifactCount: 10,
  workspaces: 2,
  pagePaths: ["sources/alpha.md"],
};

function createBridgeConfig(): Parameters<typeof syncMemoryWikiImportedSources>[0]["config"] {
  return {
    vaultMode: "bridge",
    vault: {
      path: "/tmp/memory-wiki-source-sync-test",
      renderMode: "native",
      scope: "global",
    },
    obsidian: {
      enabled: false,
      useOfficialCli: false,
      openAfterWrites: false,
    },
    bridge: {
      enabled: true,
      readMemoryArtifacts: true,
      indexDreamReports: true,
      indexDailyNotes: true,
      indexMemoryRoot: true,
      followMemoryEvents: false,
    },
    unsafeLocal: {
      allowPrivateMemoryCoreAccess: false,
      paths: [],
    },
    ingest: {
      autoCompile: true,
      maxConcurrentJobs: 2,
      allowUrlIngest: false,
    },
    search: {
      backend: "local",
      corpus: "wiki",
    },
    context: {
      includeCompiledDigestPrompt: false,
    },
    render: {
      preserveHumanBlocks: true,
      createBacklinks: true,
      createDashboards: true,
    },
  } as Parameters<typeof syncMemoryWikiImportedSources>[0]["config"];
}

describe("syncMemoryWikiImportedSources", () => {
  beforeEach(() => {
    syncBridgeMock.mockReset();
    syncUnsafeLocalMock.mockReset();
    refreshIndexesMock.mockReset();
    syncBridgeMock.mockResolvedValue(bridgeResult);
    syncUnsafeLocalMock.mockResolvedValue({
      ...bridgeResult,
      workspaces: 0,
    });
    refreshIndexesMock.mockResolvedValue({
      refreshed: true,
      reason: "import-changed",
      compile: { updatedFiles: ["index.md", "sources/index.md"] },
    });
  });

  it("routes bridge mode through bridge sync and merges refresh results", async () => {
    const config = createBridgeConfig();
    const appConfig = { agents: { list: [{ id: "main", default: true }] } } as Parameters<
      typeof syncMemoryWikiImportedSources
    >[0]["appConfig"];

    const result = await syncMemoryWikiImportedSources({ config, appConfig });

    expect(syncBridgeMock).toHaveBeenCalledWith({ config, appConfig });
    expect(syncUnsafeLocalMock).not.toHaveBeenCalled();
    expect(refreshIndexesMock).toHaveBeenCalledWith({
      config,
      syncResult: bridgeResult,
    });
    expect(result).toEqual({
      ...bridgeResult,
      indexesRefreshed: true,
      indexRefreshReason: "import-changed",
      indexUpdatedFiles: ["index.md", "sources/index.md"],
    });
  });

  it("coalesces concurrent bridge sync and index refresh for the same vault", async () => {
    const config = createBridgeConfig();
    const appConfig = { agents: { list: [{ id: "main", default: true }] } } as Parameters<
      typeof syncMemoryWikiImportedSources
    >[0]["appConfig"];
    let resolveBridge!: (value: typeof bridgeResult) => void;
    syncBridgeMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveBridge = resolve;
      }),
    );

    const first = syncMemoryWikiImportedSources({ config, appConfig });
    const second = syncMemoryWikiImportedSources({ config, appConfig });

    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(1));
    expect(refreshIndexesMock).not.toHaveBeenCalled();

    resolveBridge(bridgeResult);
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(refreshIndexesMock).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual({
      ...bridgeResult,
      indexesRefreshed: true,
      indexRefreshReason: "import-changed",
      indexUpdatedFiles: ["index.md", "sources/index.md"],
    });
    expect(secondResult).toEqual(firstResult);
  });

  it.runIf(process.platform !== "win32")(
    "coalesces bridge syncs that address the same vault through a path alias",
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "memory-wiki-source-sync-alias-"));
      const vaultPath = path.join(root, "vault");
      const aliasPath = path.join(root, "vault-alias");
      await fs.mkdir(vaultPath);
      await fs.symlink(vaultPath, aliasPath);
      try {
        const config = createBridgeConfig();
        const canonicalConfig = { ...config, vault: { ...config.vault, path: vaultPath } };
        const aliasConfig = { ...config, vault: { ...config.vault, path: aliasPath } };
        const appConfig = { agents: { list: [{ id: "main", default: true }] } } as Parameters<
          typeof syncMemoryWikiImportedSources
        >[0]["appConfig"];
        let resolveBridge!: (value: typeof bridgeResult) => void;
        syncBridgeMock
          .mockReturnValueOnce(
            new Promise((resolve) => {
              resolveBridge = resolve;
            }),
          )
          .mockResolvedValueOnce({ ...bridgeResult, pagePaths: ["sources/duplicate.md"] });

        const first = syncMemoryWikiImportedSources({ config: canonicalConfig, appConfig });
        await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(1));
        const second = syncMemoryWikiImportedSources({ config: aliasConfig, appConfig });
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });

        expect(syncBridgeMock).toHaveBeenCalledTimes(1);
        resolveBridge(bridgeResult);
        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(secondResult).toEqual(firstResult);
        expect(syncBridgeMock).toHaveBeenCalledTimes(1);
        expect(refreshIndexesMock).toHaveBeenCalledTimes(1);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    },
  );

  it("queues a trailing bridge sync when a request arrives during index refresh", async () => {
    const config = createBridgeConfig();
    const appConfig = { agents: { list: [{ id: "main", default: true }] } } as Parameters<
      typeof syncMemoryWikiImportedSources
    >[0]["appConfig"];
    const firstBridgeResult = { ...bridgeResult, pagePaths: ["sources/old.md"] };
    const secondBridgeResult = { ...bridgeResult, pagePaths: ["sources/new.md"] };
    let resolveFirstRefresh!: (value: {
      refreshed: boolean;
      reason: string;
      compile: { updatedFiles: string[] };
    }) => void;
    syncBridgeMock
      .mockResolvedValueOnce(firstBridgeResult)
      .mockResolvedValueOnce(secondBridgeResult);
    refreshIndexesMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstRefresh = resolve;
        }),
      )
      .mockResolvedValueOnce({
        refreshed: true,
        reason: "import-changed",
        compile: { updatedFiles: ["index.md", "sources/index.md"] },
      });

    const first = syncMemoryWikiImportedSources({ config, appConfig });
    await vi.waitFor(() => expect(refreshIndexesMock).toHaveBeenCalledTimes(1));
    const second = syncMemoryWikiImportedSources({ config, appConfig });

    expect(syncBridgeMock).toHaveBeenCalledTimes(1);
    resolveFirstRefresh({
      refreshed: true,
      reason: "import-changed",
      compile: { updatedFiles: ["index.md", "sources/index.md"] },
    });
    const firstResult = await first;
    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(2));
    const secondResult = await second;

    expect(firstResult.pagePaths).toEqual(["sources/old.md"]);
    expect(secondResult.pagePaths).toEqual(["sources/new.md"]);
    expect(refreshIndexesMock).toHaveBeenCalledTimes(2);
  });

  it("serializes concurrent bridge syncs for the same vault when configs differ", async () => {
    const config = createBridgeConfig();
    const firstAppConfig = {
      agents: {
        defaults: { workspace: "/tmp/memory-wiki-source-sync-workspace-a" },
        list: [{ id: "main", default: true }],
      },
    } as Parameters<typeof syncMemoryWikiImportedSources>[0]["appConfig"];
    const secondAppConfig = {
      agents: {
        defaults: { workspace: "/tmp/memory-wiki-source-sync-workspace-b" },
        list: [{ id: "main", default: true }],
      },
    } as Parameters<typeof syncMemoryWikiImportedSources>[0]["appConfig"];
    const firstBridgeResult = { ...bridgeResult, pagePaths: ["sources/a.md"] };
    const secondBridgeResult = { ...bridgeResult, pagePaths: ["sources/b.md"] };
    let resolveFirstBridge!: (value: typeof firstBridgeResult) => void;
    let resolveSecondBridge!: (value: typeof secondBridgeResult) => void;
    syncBridgeMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstBridge = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecondBridge = resolve;
        }),
      );

    const first = syncMemoryWikiImportedSources({ config, appConfig: firstAppConfig });
    const second = syncMemoryWikiImportedSources({ config, appConfig: secondAppConfig });

    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(1));
    expect(syncBridgeMock).toHaveBeenCalledWith({ config, appConfig: firstAppConfig });

    resolveFirstBridge(firstBridgeResult);
    const firstResult = await first;
    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(2));
    expect(syncBridgeMock).toHaveBeenNthCalledWith(2, { config, appConfig: secondAppConfig });

    resolveSecondBridge(secondBridgeResult);
    const secondResult = await second;

    expect(refreshIndexesMock).toHaveBeenCalledTimes(2);
    expect(firstResult.pagePaths).toEqual(["sources/a.md"]);
    expect(secondResult.pagePaths).toEqual(["sources/b.md"]);
  });

  it("serializes bridge syncs when provider-visible app config differs", async () => {
    const config = createBridgeConfig();
    const firstAppConfig = {
      agents: { list: [{ id: "main", default: true }] },
      update: { channel: "stable" },
    } as Parameters<typeof syncMemoryWikiImportedSources>[0]["appConfig"];
    const secondAppConfig = {
      agents: { list: [{ id: "main", default: true }] },
      update: { channel: "beta" },
    } as Parameters<typeof syncMemoryWikiImportedSources>[0]["appConfig"];
    const firstBridgeResult = { ...bridgeResult, pagePaths: ["sources/stable.md"] };
    const secondBridgeResult = { ...bridgeResult, pagePaths: ["sources/beta.md"] };
    let resolveFirstBridge!: (value: typeof firstBridgeResult) => void;
    syncBridgeMock
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirstBridge = resolve;
        }),
      )
      .mockResolvedValueOnce(secondBridgeResult);

    const first = syncMemoryWikiImportedSources({ config, appConfig: firstAppConfig });
    const second = syncMemoryWikiImportedSources({ config, appConfig: secondAppConfig });

    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(1));
    resolveFirstBridge(firstBridgeResult);
    const firstResult = await first;
    await vi.waitFor(() => expect(syncBridgeMock).toHaveBeenCalledTimes(2));
    const secondResult = await second;

    expect(firstResult.pagePaths).toEqual(["sources/stable.md"]);
    expect(secondResult.pagePaths).toEqual(["sources/beta.md"]);
    expect(syncBridgeMock).toHaveBeenNthCalledWith(2, { config, appConfig: secondAppConfig });
  });

  it("routes unsafe-local mode through unsafe-local sync", async () => {
    const unsafeLocalResult = {
      ...bridgeResult,
      importedCount: 2,
      workspaces: 0,
      pagePaths: ["sources/private.md"],
    };
    syncUnsafeLocalMock.mockResolvedValueOnce(unsafeLocalResult);
    refreshIndexesMock.mockResolvedValueOnce({
      refreshed: false,
      reason: "auto-compile-disabled",
    });
    const config = { vaultMode: "unsafe-local" } as Parameters<
      typeof syncMemoryWikiImportedSources
    >[0]["config"];

    const result = await syncMemoryWikiImportedSources({ config });

    expect(syncUnsafeLocalMock).toHaveBeenCalledWith(config);
    expect(syncBridgeMock).not.toHaveBeenCalled();
    expect(refreshIndexesMock).toHaveBeenCalledWith({
      config,
      syncResult: unsafeLocalResult,
    });
    expect(result).toEqual({
      ...unsafeLocalResult,
      indexesRefreshed: false,
      indexRefreshReason: "auto-compile-disabled",
      indexUpdatedFiles: [],
    });
  });

  it("returns a no-op sync result outside imported-source modes", async () => {
    const config = { vaultMode: "isolated" } as Parameters<
      typeof syncMemoryWikiImportedSources
    >[0]["config"];

    const result = await syncMemoryWikiImportedSources({ config });

    expect(syncBridgeMock).not.toHaveBeenCalled();
    expect(syncUnsafeLocalMock).not.toHaveBeenCalled();
    expect(refreshIndexesMock).toHaveBeenCalledWith({
      config,
      syncResult: {
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        removedCount: 0,
        artifactCount: 0,
        workspaces: 0,
        pagePaths: [],
      },
    });
    expect(result).toEqual({
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      removedCount: 0,
      artifactCount: 0,
      workspaces: 0,
      pagePaths: [],
      indexesRefreshed: true,
      indexRefreshReason: "import-changed",
      indexUpdatedFiles: ["index.md", "sources/index.md"],
    });
  });
});
