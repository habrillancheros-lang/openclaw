import fs from "node:fs";
// SQLite row mapping for the web push subscription and VAPID key stores.
// The domain module (push-web.ts) mutates subscription state under an
// async lock; persistence replaces table contents in one transaction.
// VAPID keys are a single-row store keyed by "default".
//
// Legacy JSON files (push/web-push-subscriptions.json, push/vapid-keys.json)
// are imported once on first read and archived with a .migrated suffix.
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import type {
  DB as OpenClawStateKyselyDatabase,
  WebPushSubscriptions,
  WebPushVapidKeys,
} from "../state/openclaw-state-db.generated.js";
import {
  openOpenClawStateDatabase,
  runOpenClawStateWriteTransaction,
  type OpenClawStateDatabaseOptions,
} from "../state/openclaw-state-db.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "./kysely-sync.js";

type WebPushSubscription = {
  subscriptionId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAtMs: number;
  updatedAtMs: number;
};

type VapidKeyPair = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

const VAPID_KEY_ID = "default";

export type WebPushStoreState = {
  subscriptionsByEndpointHash: Record<string, WebPushSubscription>;
};

export function resolveWebPushStateDbOptions(baseDir?: string): OpenClawStateDatabaseOptions {
  return baseDir ? { env: { ...process.env, OPENCLAW_STATE_DIR: baseDir } } : {};
}

function legacyWebPushStatePath(stateDir: string): string {
  return path.join(stateDir, "push", "web-push-subscriptions.json");
}

function legacyVapidKeysPath(stateDir: string): string {
  return path.join(stateDir, "push", "vapid-keys.json");
}

function archiveLegacyFileSync(filePath: string): void {
  // Rename to .migrated. If rename fails (e.g. cross-device, permissions),
  // fall back to copy-then-unlink. If both fail, the file stays in place
  // and the write-once sentinel file prevents re-import on next load.
  try {
    fs.renameSync(filePath, `${filePath}.migrated`);
    return;
  } catch (renameErr: unknown) {
    if ((renameErr as NodeJS.ErrnoException).code === "EXDEV") {
      try {
        fs.copyFileSync(filePath, `${filePath}.migrated`);
        fs.unlinkSync(filePath);
        return;
      } catch {
        // Both rename and copy failed — fall through to sentinel.
      }
    }
  }
  // Write a sentinel file so the next load skips the legacy file.
  try {
    fs.writeFileSync(`${filePath}.import-failed`, "1");
  } catch {
    // Best-effort; worst case the import runs again and archives again.
  }
}

function toSubscriptionRow(endpointHash: string, sub: WebPushSubscription): WebPushSubscriptions {
  return {
    endpoint_hash: endpointHash,
    subscription_id: sub.subscriptionId,
    endpoint: sub.endpoint,
    p256dh: sub.keys.p256dh,
    auth: sub.keys.auth,
    created_at_ms: sub.createdAtMs,
    updated_at_ms: sub.updatedAtMs,
  };
}

function fromSubscriptionRow(row: WebPushSubscriptions): WebPushSubscription {
  return {
    subscriptionId: row.subscription_id,
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function toVapidKeyRow(pair: VapidKeyPair): WebPushVapidKeys {
  return {
    key_id: VAPID_KEY_ID,
    public_key: pair.publicKey,
    private_key: pair.privateKey,
    subject: pair.subject,
    updated_at_ms: Date.now(),
  };
}

function fromVapidKeyRow(row: WebPushVapidKeys): VapidKeyPair {
  return {
    publicKey: row.public_key,
    privateKey: row.private_key,
    subject: row.subject,
  };
}

/** Try to read a JSON file, returning undefined if missing or malformed. */
function tryReadJson(filePath: string): unknown {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function migrateLegacyWebPushSubscriptions(baseDir?: string): void {
  const stateDir = baseDir ?? resolveStateDir();
  const legacyPath = legacyWebPushStatePath(stateDir);
  const sentinelPath = `${legacyPath}.import-failed`;

  // If a sentinel file from a previous failed archive exists, the legacy
  // file has already been imported. Skip to avoid double-import.
  try {
    if (fs.existsSync(sentinelPath)) {
      return;
    }
  } catch {
    // Best-effort existence check.
  }

  const legacy = tryReadJson(legacyPath) as
    | { subscriptionsByEndpointHash: Record<string, WebPushSubscription> }
    | undefined;
  if (!legacy) {
    return;
  }
  const entries = Object.entries(legacy.subscriptionsByEndpointHash ?? {});
  if (entries.length === 0) {
    return;
  }

  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    for (const [hash, sub] of entries) {
      const existing = executeSqliteQuerySync(
        db,
        kysely.selectFrom("web_push_subscriptions").selectAll().where("endpoint_hash", "=", hash),
      ).rows;
      if (existing.length === 0) {
        executeSqliteQuerySync(
          db,
          kysely.insertInto("web_push_subscriptions").values([toSubscriptionRow(hash, sub)]),
        );
      }
    }
  }, resolveWebPushStateDbOptions(baseDir));

  archiveLegacyFileSync(legacyPath);
}

function migrateLegacyVapidKeys(baseDir?: string): void {
  const stateDir = baseDir ?? resolveStateDir();
  const legacyPath = legacyVapidKeysPath(stateDir);
  const sentinelPath = `${legacyPath}.import-failed`;

  try {
    if (fs.existsSync(sentinelPath)) {
      return;
    }
  } catch {
    // Best-effort existence check.
  }

  const legacy = tryReadJson(legacyPath) as VapidKeyPair | undefined;
  if (!legacy?.publicKey || !legacy?.privateKey) {
    return;
  }

  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    const existing = executeSqliteQuerySync(
      db,
      kysely.selectFrom("web_push_vapid_keys").selectAll().where("key_id", "=", VAPID_KEY_ID),
    ).rows;
    if (existing.length === 0) {
      executeSqliteQuerySync(
        db,
        kysely.insertInto("web_push_vapid_keys").values([
          {
            key_id: VAPID_KEY_ID,
            public_key: legacy.publicKey,
            private_key: legacy.privateKey,
            subject: legacy.subject ?? "https://openclaw.ai",
            updated_at_ms: Date.now(),
          },
        ]),
      );
    }
  }, resolveWebPushStateDbOptions(baseDir));

  archiveLegacyFileSync(legacyPath);
}

export function loadWebPushSubscriptionState(baseDir?: string): WebPushStoreState {
  migrateLegacyWebPushSubscriptions(baseDir);
  const { db } = openOpenClawStateDatabase(resolveWebPushStateDbOptions(baseDir));
  const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
  const subscriptionsByEndpointHash: Record<string, WebPushSubscription> = {};
  for (const row of executeSqliteQuerySync(
    db,
    kysely.selectFrom("web_push_subscriptions").selectAll(),
  ).rows) {
    subscriptionsByEndpointHash[row.endpoint_hash] = fromSubscriptionRow(row);
  }
  return { subscriptionsByEndpointHash };
}

export function persistWebPushSubscriptionState(state: WebPushStoreState, baseDir?: string): void {
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    executeSqliteQuerySync(db, kysely.deleteFrom("web_push_subscriptions"));
    const rows = Object.entries(state.subscriptionsByEndpointHash).map(([hash, sub]) =>
      toSubscriptionRow(hash, sub),
    );
    if (rows.length > 0) {
      executeSqliteQuerySync(db, kysely.insertInto("web_push_subscriptions").values(rows));
    }
  }, resolveWebPushStateDbOptions(baseDir));
}

export function loadVapidKeyPair(baseDir?: string): VapidKeyPair | undefined {
  migrateLegacyVapidKeys(baseDir);
  const { db } = openOpenClawStateDatabase(resolveWebPushStateDbOptions(baseDir));
  const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
  const rows = executeSqliteQuerySync(
    db,
    kysely.selectFrom("web_push_vapid_keys").selectAll().where("key_id", "=", VAPID_KEY_ID),
  ).rows;
  return rows.length > 0 ? fromVapidKeyRow(rows[0] as WebPushVapidKeys) : undefined;
}

export function persistVapidKeyPair(pair: VapidKeyPair, baseDir?: string): void {
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    executeSqliteQuerySync(
      db,
      kysely.deleteFrom("web_push_vapid_keys").where("key_id", "=", VAPID_KEY_ID),
    );
    executeSqliteQuerySync(
      db,
      kysely.insertInto("web_push_vapid_keys").values([toVapidKeyRow(pair)]),
    );
  }, resolveWebPushStateDbOptions(baseDir));
}
