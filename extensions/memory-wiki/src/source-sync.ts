// Memory Wiki plugin module implements source sync behavior.
import type { OpenClawConfig } from "../api.js";
import { syncMemoryWikiBridgeSources, type BridgeMemoryWikiResult } from "./bridge.js";
import {
  refreshMemoryWikiIndexesAfterImport,
  type RefreshMemoryWikiIndexesResult,
} from "./compile.js";
import type { ResolvedMemoryWikiConfig } from "./config.js";
import { resolveArtifactKey } from "./source-path-shared.js";
import { syncMemoryWikiUnsafeLocalSources } from "./unsafe-local.js";

export type MemoryWikiImportedSourceSyncResult = BridgeMemoryWikiResult & {
  indexesRefreshed: boolean;
  indexUpdatedFiles: string[];
  indexRefreshReason: RefreshMemoryWikiIndexesResult["reason"];
};

type SyncMemoryWikiImportedSourcesParams = {
  config: ResolvedMemoryWikiConfig;
  appConfig?: OpenClawConfig;
};

type QueuedImportedSourceSync = {
  syncKey: string;
  params: SyncMemoryWikiImportedSourcesParams;
  phase: "sources" | "indexes";
  promise: Promise<MemoryWikiImportedSourceSyncResult>;
  resolve: (result: MemoryWikiImportedSourceSyncResult) => void;
  reject: (error: unknown) => void;
};

type ImportedSourceSyncQueue = {
  active?: QueuedImportedSourceSync;
  pending: QueuedImportedSourceSync[];
};

const importedSourceSyncQueues = new Map<string, ImportedSourceSyncQueue>();

function resolveImportedSourceSyncKey(
  params: SyncMemoryWikiImportedSourcesParams,
  vaultKey: string,
): string {
  return JSON.stringify({
    vaultPath: vaultKey,
    vaultMode: params.config.vaultMode,
    vault: {
      renderMode: params.config.vault.renderMode,
    },
    bridge: params.config.bridge,
    ingest: params.config.ingest,
    render: params.config.render,
    search: params.config.search,
    context: params.config.context,
    obsidian: params.config.obsidian,
  });
}

// Runtime config is a pinned snapshot, so reference identity changes on reload without serializing secrets.
function matchesQueuedImportedSourceSync(
  request: QueuedImportedSourceSync,
  syncKey: string,
  appConfig: OpenClawConfig | undefined,
): boolean {
  return request.syncKey === syncKey && request.params.appConfig === appConfig;
}

function createQueuedImportedSourceSync(
  syncKey: string,
  params: SyncMemoryWikiImportedSourcesParams,
): QueuedImportedSourceSync {
  let resolve!: (result: MemoryWikiImportedSourceSyncResult) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<MemoryWikiImportedSourceSyncResult>(
    (resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    },
  );
  return { syncKey, params, phase: "sources", promise, resolve, reject };
}

async function syncMemoryWikiImportedSourcesOnce(
  params: SyncMemoryWikiImportedSourcesParams,
  onSourcesSynced: () => void = () => {},
): Promise<MemoryWikiImportedSourceSyncResult> {
  let syncResult: BridgeMemoryWikiResult;
  if (params.config.vaultMode === "bridge") {
    syncResult = await syncMemoryWikiBridgeSources(params);
  } else if (params.config.vaultMode === "unsafe-local") {
    syncResult = await syncMemoryWikiUnsafeLocalSources(params.config);
  } else {
    syncResult = {
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      removedCount: 0,
      artifactCount: 0,
      workspaces: 0,
      pagePaths: [],
    };
  }
  onSourcesSynced();
  const refreshResult = await refreshMemoryWikiIndexesAfterImport({
    config: params.config,
    syncResult,
  });
  return {
    ...syncResult,
    indexesRefreshed: refreshResult.refreshed,
    indexUpdatedFiles: refreshResult.compile?.updatedFiles ?? [],
    indexRefreshReason: refreshResult.reason,
  };
}

async function runQueuedImportedSourceSync(
  vaultKey: string,
  queue: ImportedSourceSyncQueue,
  request: QueuedImportedSourceSync,
): Promise<void> {
  queue.active = request;
  try {
    request.resolve(
      await syncMemoryWikiImportedSourcesOnce(request.params, () => {
        request.phase = "indexes";
      }),
    );
  } catch (error) {
    request.reject(error);
  } finally {
    const next = queue.pending.shift();
    if (next) {
      void runQueuedImportedSourceSync(vaultKey, queue, next);
    } else {
      queue.active = undefined;
      if (importedSourceSyncQueues.get(vaultKey) === queue) {
        importedSourceSyncQueues.delete(vaultKey);
      }
    }
  }
}

export async function syncMemoryWikiImportedSources(
  params: SyncMemoryWikiImportedSourcesParams,
): Promise<MemoryWikiImportedSourceSyncResult> {
  if (params.config.vaultMode !== "bridge") {
    return await syncMemoryWikiImportedSourcesOnce(params);
  }
  const vaultKey = await resolveArtifactKey(params.config.vault.path);
  const syncKey = resolveImportedSourceSyncKey(params, vaultKey);
  const queue = importedSourceSyncQueues.get(vaultKey);
  if (!queue) {
    const nextQueue: ImportedSourceSyncQueue = { pending: [] };
    const request = createQueuedImportedSourceSync(syncKey, params);
    importedSourceSyncQueues.set(vaultKey, nextQueue);
    void runQueuedImportedSourceSync(vaultKey, nextQueue, request);
    return await request.promise;
  }
  if (
    queue.active?.phase === "sources" &&
    matchesQueuedImportedSourceSync(queue.active, syncKey, params.appConfig)
  ) {
    return await queue.active.promise;
  }
  const pending = queue.pending.find((request) =>
    matchesQueuedImportedSourceSync(request, syncKey, params.appConfig),
  );
  if (pending) {
    return await pending.promise;
  }
  const request = createQueuedImportedSourceSync(syncKey, params);
  queue.pending.push(request);
  return await request.promise;
}
