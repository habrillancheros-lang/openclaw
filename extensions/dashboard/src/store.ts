import fs from "node:fs/promises";
import path from "node:path";
import { replaceFileAtomic } from "openclaw/plugin-sdk/security-runtime";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import { DEFAULT_DASHBOARD_WORKSPACE } from "./default-workspace.js";
import { migrateWorkspaceDoc, validateWorkspaceDoc, type WorkspaceDoc } from "./schema.js";

export type DashboardMutationOptions = { actor: string };
export type DashboardMutationResult = { doc: WorkspaceDoc; changed: boolean };

/**
 * Read-only metadata for one undo-ring snapshot (M2 time-travel). `version` is the
 * snapshot's own `workspaceVersion` (the state it represents), NOT the ring
 * filename (which is that version + 1, the mutation that superseded it). Bodies
 * are never included here — callers fetch a full snapshot via `getHistorySnapshot`.
 */
export type DashboardHistoryEntry = { version: number; savedAt: string; bytes: number };

const MAX_WORKSPACE_BYTES = 256 * 1024;
const UNDO_RING_SIZE = 20;

function isNotFoundError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function serializeWorkspaceDoc(doc: WorkspaceDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function assertWorkspaceSize(serialized: string): void {
  if (Buffer.byteLength(serialized, "utf8") > MAX_WORKSPACE_BYTES) {
    throw new Error("workspace document exceeds 256 KB");
  }
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
}

export class DashboardStore {
  readonly stateDir: string;
  readonly dashboardDir: string;
  readonly workspacePath: string;
  readonly undoDir: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: { stateDir?: string } = {}) {
    this.stateDir = options.stateDir ?? resolveStateDir();
    this.dashboardDir = path.join(this.stateDir, "dashboard");
    this.workspacePath = path.join(this.dashboardDir, "workspace.json");
    this.undoDir = path.join(this.dashboardDir, "undo");
  }

  async read(): Promise<WorkspaceDoc> {
    const raw = await readJsonFile(this.workspacePath);
    if (raw === undefined) {
      const seeded = validateWorkspaceDoc(structuredClone(DEFAULT_DASHBOARD_WORKSPACE));
      await this.writeWorkspaceDoc(seeded);
      return seeded;
    }
    const migrated = migrateWorkspaceDoc(raw);
    if (migrated.changed) {
      await this.writeWorkspaceDoc(migrated.doc);
    }
    return migrated.doc;
  }

  async mutate(
    fn: (draft: WorkspaceDoc) => WorkspaceDoc | void | Promise<WorkspaceDoc | void>,
    _options: DashboardMutationOptions,
  ): Promise<DashboardMutationResult> {
    return await this.runExclusive(async () => {
      const current = await this.read();
      const draft = structuredClone(current);
      const returned = await fn(draft);
      const candidate = returned === undefined ? draft : returned;
      candidate.workspaceVersion = current.workspaceVersion + 1;
      const next = validateWorkspaceDoc(candidate);
      const serialized = serializeWorkspaceDoc(next);
      assertWorkspaceSize(serialized);
      await this.writeUndoSnapshot(current, next.workspaceVersion);
      await this.writeWorkspaceSerialized(serialized);
      return { doc: next, changed: true };
    });
  }

  async replace(
    doc: WorkspaceDoc,
    options: DashboardMutationOptions,
  ): Promise<DashboardMutationResult> {
    return await this.mutate(() => structuredClone(doc), options);
  }

  async undo(): Promise<WorkspaceDoc> {
    return await this.runExclusive(async () => {
      const files = await this.listUndoFiles();
      const newest = files.at(-1);
      if (!newest) {
        throw new Error("no dashboard undo snapshot available");
      }
      const snapshotPath = path.join(this.undoDir, newest);
      const snapshot = validateWorkspaceDoc(await readJsonFile(snapshotPath));
      const serialized = serializeWorkspaceDoc(snapshot);
      assertWorkspaceSize(serialized);
      await this.writeWorkspaceSerialized(serialized);
      await fs.rm(snapshotPath, { force: true });
      return snapshot;
    });
  }

  /**
   * List undo-ring snapshots newest-first as metadata only (M2 history.list). Reads
   * the ring but never mutates it, so it needs no exclusive lock. `bytes` is the
   * on-disk serialized size; `savedAt` is the file mtime (when the snapshot was
   * written). Snapshots that fail validation are skipped rather than failing the
   * whole listing.
   */
  async listHistory(): Promise<DashboardHistoryEntry[]> {
    const files = await this.listUndoFiles();
    const entries = await Promise.all(
      files.map(async (fileName): Promise<DashboardHistoryEntry | undefined> => {
        const filePath = path.join(this.undoDir, fileName);
        try {
          const [content, stat] = await Promise.all([
            fs.readFile(filePath, "utf8"),
            fs.stat(filePath),
          ]);
          const doc = validateWorkspaceDoc(JSON.parse(content) as unknown);
          return {
            version: doc.workspaceVersion,
            savedAt: stat.mtime.toISOString(),
            bytes: Buffer.byteLength(content, "utf8"),
          };
        } catch {
          return undefined;
        }
      }),
    );
    return entries
      .filter((entry): entry is DashboardHistoryEntry => entry !== undefined)
      .toSorted((a, b) => b.version - a.version);
  }

  /**
   * Return the full snapshot doc for a ring `version` (M2 history.get), or throw if
   * it is no longer in the ring. Read-only; matches on the snapshot's own
   * `workspaceVersion` so callers never depend on the ring filename offset.
   */
  async getHistorySnapshot(version: number): Promise<WorkspaceDoc> {
    const files = await this.listUndoFiles();
    for (const fileName of files) {
      const raw = await readJsonFile(path.join(this.undoDir, fileName));
      if (raw === undefined) {
        continue;
      }
      const doc = validateWorkspaceDoc(raw);
      if (doc.workspaceVersion === version) {
        return doc;
      }
    }
    throw new Error(`no dashboard history snapshot for version ${version}`);
  }

  private async runExclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    // One gateway process is the only writer; this promise chain serializes
    // all RPC/tool/CLI callers so read-modify-write cycles cannot interleave.
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return await next;
  }

  private async writeWorkspaceDoc(doc: WorkspaceDoc): Promise<void> {
    const serialized = serializeWorkspaceDoc(doc);
    assertWorkspaceSize(serialized);
    await this.writeWorkspaceSerialized(serialized);
  }

  private async writeWorkspaceSerialized(serialized: string): Promise<void> {
    await fs.mkdir(this.dashboardDir, { recursive: true, mode: 0o700 });
    await replaceFileAtomic({
      filePath: this.workspacePath,
      content: serialized,
      mode: 0o600,
      tempPrefix: ".dashboard-workspace",
      throwOnCleanupError: true,
    });
  }

  private async writeUndoSnapshot(doc: WorkspaceDoc, nextWorkspaceVersion: number): Promise<void> {
    await fs.mkdir(this.undoDir, { recursive: true, mode: 0o700 });
    await replaceFileAtomic({
      filePath: path.join(this.undoDir, `${String(nextWorkspaceVersion).padStart(4, "0")}.json`),
      content: serializeWorkspaceDoc(doc),
      mode: 0o600,
      tempPrefix: ".dashboard-undo",
      throwOnCleanupError: true,
    });
    const files = await this.listUndoFiles();
    const evict = files.slice(0, Math.max(0, files.length - UNDO_RING_SIZE));
    await Promise.all(
      evict.map((fileName) => fs.rm(path.join(this.undoDir, fileName), { force: true })),
    );
  }

  private async listUndoFiles(): Promise<string[]> {
    try {
      return (await fs.readdir(this.undoDir))
        .filter((fileName) => /^\d+\.json$/.test(fileName))
        .toSorted();
    } catch (error) {
      if (isNotFoundError(error)) {
        return [];
      }
      throw error;
    }
  }
}
