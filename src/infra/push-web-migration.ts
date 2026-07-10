import path from "node:path";
import fs from "node:fs/promises";
import {
  runOpenClawStateWriteTransaction,
  type OpenClawStateDatabaseOptions,
} from "../state/openclaw-state-db.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "./kysely-sync.js";
import { readJsonIfExists } from "./json-files.js";
import type { DB as OpenClawStateKyselyDatabase } from "../state/openclaw-state-db.generated.js";

type LegacyWebPushState = {
  subscriptionsByEndpointHash: Record<
    string,
    {
      subscriptionId: string;
      endpoint: string;
      keys: { p256dh: string; auth: string };
      createdAtMs: number;
      updatedAtMs: number;
    }
  >;
};

type LegacyVapidKeys = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

const VAPID_KEY_ID = "default";

function resolveWebPushStateDbOptions(baseDir?: string): OpenClawStateDatabaseOptions {
  return baseDir ? { env: { ...process.env, OPENCLAW_STATE_DIR: baseDir } } : {};
}

async function archiveLegacyFile(filePath: string): Promise<void> {
  try {
    await fs.rename(filePath, `${filePath}.migrated`);
  } catch {
    // File already gone or not writable — best-effort archive.
  }
}

export async function migrateLegacyWebPushStore(params: {
  stateDir: string;
  baseDir?: string;
}): Promise<{ changes: string[]; warnings: string[] }> {
  const changes: string[] = [];
  const warnings: string[] = [];
  const subscriptionsPath = path.join(params.stateDir, "push", "web-push-subscriptions.json");
  const vapidKeysPath = path.join(params.stateDir, "push", "vapid-keys.json");

  // Import subscriptions
  const legacy = await readJsonIfExists<LegacyWebPushState>(subscriptionsPath);
  if (legacy) {
    const entries = Object.entries(legacy.subscriptionsByEndpointHash ?? {});
    if (entries.length > 0) {
      runOpenClawStateWriteTransaction(({ db }) => {
        const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
        for (const [hash, sub] of entries) {
          const existing = executeSqliteQuerySync(
            db,
            kysely
              .selectFrom("web_push_subscriptions")
              .selectAll()
              .where("endpoint_hash", "=", hash),
          ).rows;
          if (existing.length === 0) {
            executeSqliteQuerySync(
              db,
              kysely.insertInto("web_push_subscriptions").values({
                endpoint_hash: hash,
                subscription_id: sub.subscriptionId,
                endpoint: sub.endpoint,
                p256dh: sub.keys.p256dh,
                auth: sub.keys.auth,
                created_at_ms: sub.createdAtMs,
                updated_at_ms: sub.updatedAtMs,
              }),
            );
          }
        }
      }, resolveWebPushStateDbOptions(params.baseDir));
      changes.push(`Imported ${entries.length} web push subscriptions from legacy JSON`);
    }
    await archiveLegacyFile(subscriptionsPath);
    changes.push("Archived legacy web push subscriptions file");
  }

  // Import VAPID keys
  const vapid = await readJsonIfExists<LegacyVapidKeys>(vapidKeysPath);
  if (vapid?.publicKey && vapid?.privateKey) {
    runOpenClawStateWriteTransaction(({ db }) => {
      const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
      const existing = executeSqliteQuerySync(
        db,
        kysely.selectFrom("web_push_vapid_keys").selectAll().where("key_id", "=", VAPID_KEY_ID),
      ).rows;
      if (existing.length === 0) {
        executeSqliteQuerySync(
          db,
          kysely.insertInto("web_push_vapid_keys").values({
            key_id: VAPID_KEY_ID,
            public_key: vapid.publicKey,
            private_key: vapid.privateKey,
            subject: vapid.subject ?? "https://openclaw.ai",
            updated_at_ms: Date.now(),
          }),
        );
      }
    }, resolveWebPushStateDbOptions(params.baseDir));
    changes.push("Imported VAPID keys from legacy JSON");
    await archiveLegacyFile(vapidKeysPath);
    changes.push("Archived legacy VAPID keys file");
  }

  return { changes, warnings };
}
