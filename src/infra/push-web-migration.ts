import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";
import type { DB as OpenClawStateKyselyDatabase } from "../state/openclaw-state-db.generated.js";
import { runOpenClawStateWriteTransaction } from "../state/openclaw-state-db.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "./kysely-sync.js";

function readJsonSync(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8")) as T;
  } catch {
    return undefined;
  }
}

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
const WEB_PUSH_SUBDIR = "push";

function migrateWebPushSubscriptions(
  stateDir: string,
  archived: string[],
  warnings: string[],
): void {
  const subscriptionsPath = path.join(stateDir, WEB_PUSH_SUBDIR, "web-push-subscriptions.json");
  const legacy = readJsonSync(subscriptionsPath) as LegacyWebPushState | undefined;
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
      if (existing.length > 0) {
        continue;
      }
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
  });

  try {
    fs.renameSync(subscriptionsPath, `${subscriptionsPath}.migrated`);
    archived.push(`web-push-subscriptions.json`);
  } catch {
    warnings.push(
      `Unable to archive ${subscriptionsPath}; subscription data has been imported into SQLite`,
    );
  }
}

function migrateVapidKeys(stateDir: string, archived: string[], warnings: string[]): void {
  const vapidPath = path.join(stateDir, WEB_PUSH_SUBDIR, "vapid-keys.json");
  const legacy = readJsonSync(vapidPath) as LegacyVapidKeys | undefined;
  if (!legacy?.publicKey || !legacy?.privateKey) {
    return;
  }

  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    const existing = executeSqliteQuerySync(
      db,
      kysely.selectFrom("web_push_vapid_keys").selectAll().where("key_id", "=", VAPID_KEY_ID),
    ).rows;
    if (existing.length > 0) {
      return;
    }
    executeSqliteQuerySync(
      db,
      kysely.insertInto("web_push_vapid_keys").values({
        key_id: VAPID_KEY_ID,
        public_key: legacy.publicKey,
        private_key: legacy.privateKey,
        subject: legacy.subject ?? "https://openclaw.ai",
        updated_at_ms: Date.now(),
      }),
    );
  });

  try {
    fs.renameSync(vapidPath, `${vapidPath}.migrated`);
    archived.push(`vapid-keys.json`);
  } catch {
    warnings.push(`Unable to archive ${vapidPath}; VAPID keys have been imported into SQLite`);
  }
}

export function migrateLegacyWebPushStore(params?: {
  log?: { info: (msg: string) => void; warn: (msg: string) => void };
}): void {
  const stateDir = resolveStateDir();
  const archived: string[] = [];
  const warnings: string[] = [];

  migrateWebPushSubscriptions(stateDir, archived, warnings);
  migrateVapidKeys(stateDir, archived, warnings);

  if (archived.length > 0) {
    params?.log?.info(`Web push store migrated: ${archived.join(", ")}`);
  }
  for (const warning of warnings) {
    params?.log?.warn(warning);
  }
}
