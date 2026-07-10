// SQLite row mapping for the web push subscription and VAPID key stores.
// The domain module (push-web.ts) mutates subscription state under an
// async lock; persistence replaces table contents in one transaction.
// VAPID keys are a single-row store keyed by "default".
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

function toSubscriptionRow(
  endpointHash: string,
  sub: WebPushSubscription,
): WebPushSubscriptions {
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

export function loadWebPushSubscriptionState(baseDir?: string): WebPushStoreState {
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

export function persistWebPushSubscriptionState(
  state: WebPushStoreState,
  baseDir?: string,
): void {
  runOpenClawStateWriteTransaction(({ db }) => {
    const kysely = getNodeSqliteKysely<OpenClawStateKyselyDatabase>(db);
    executeSqliteQuerySync(db, kysely.deleteFrom("web_push_subscriptions"));
    const rows = Object.entries(state.subscriptionsByEndpointHash).map(
      ([hash, sub]) => toSubscriptionRow(hash, sub),
    );
    if (rows.length > 0) {
      executeSqliteQuerySync(db, kysely.insertInto("web_push_subscriptions").values(rows));
    }
  }, resolveWebPushStateDbOptions(baseDir));
}

export function loadVapidKeyPair(baseDir?: string): VapidKeyPair | undefined {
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
