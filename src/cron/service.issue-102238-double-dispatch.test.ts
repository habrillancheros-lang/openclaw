/**
 * Regression test for issue #102238: disable→re-enable cycle during an in-flight run
 * must NOT dispatch a second concurrent execution.
 *
 * Drives the real scheduler code paths (ops.run → ops.update → timer.onTimer)
 * against a persisted store so the full reservation, recompute, and due-job
 * selection pipeline is exercised.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCronJobActive, isCronJobActive } from "./active-jobs.js";
import { run, update } from "./service/ops.js";
import { createCronServiceState } from "./service/state.js";
import { onTimer } from "./service/timer.js";
import { loadCronStore, saveCronStore } from "./store.js";
import type { CronJob } from "./types.js";

const noopLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function createAtJob(nowMs: number, overrides: Partial<CronJob> = {}): CronJob {
  // Schedule 1 minute in the past so it is immediately due.
  const atMs = nowMs - 60_000;
  const { state, ...rest } = overrides;
  return {
    id: "issue-102238",
    name: "issue-102238",
    enabled: true,
    createdAtMs: nowMs - 3_600_000,
    updatedAtMs: nowMs,
    schedule: { kind: "at", at: new Date(atMs).toISOString() },
    sessionTarget: "isolated",
    wakeMode: "next-heartbeat",
    payload: { kind: "agentTurn", message: "repro #102238" },
    delivery: { mode: "none" },
    state: state ? { ...state, nextRunAtMs: atMs } : { nextRunAtMs: atMs },
    ...rest,
  };
}

describe("issue #102238 — disable/enable double dispatch", () => {
  let fixtureDir: string;
  let storePath: string;
  let dispatchCount: number;
  let maxConcurrentInFlight: number;
  let releaseRun: () => void;
  let runInFlight: Promise<void>;

  beforeEach(async () => {
    dispatchCount = 0;
    maxConcurrentInFlight = 0;
    fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-cron-102238-"));
    storePath = path.join(fixtureDir, "cron", "jobs.json");
    await fs.mkdir(path.dirname(storePath), { recursive: true });

    let innerRelease: () => void;
    runInFlight = new Promise<void>((r) => {
      innerRelease = r;
    });
    releaseRun = innerRelease!;
  });

  afterEach(async () => {
    clearCronJobActive("issue-102238");
    await fs.rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
    vi.clearAllMocks();
  });

  it("does NOT dispatch a second concurrent run after disable→re-enable while in-flight", async () => {
    const now = Date.parse("2026-07-09T12:00:00.000Z");
    const job = createAtJob(now);

    // ── Seed the store ──
    await saveCronStore(storePath, { version: 1, jobs: [job] });

    // ── Build service state ──
    // Track how many times runIsolatedAgentJob is called and max concurrency.
    const inFlightCount = { value: 0 };
    const state = createCronServiceState({
      cronEnabled: true,
      storePath,
      log: noopLogger,
      nowMs: () => now,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeat: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => {
        inFlightCount.value += 1;
        dispatchCount += 1;
        maxConcurrentInFlight = Math.max(maxConcurrentInFlight, inFlightCount.value);
        await runInFlight;
        inFlightCount.value -= 1;
        return { status: "ok" as const, summary: "done" };
      }),
    });
    state.store = (await loadCronStore(storePath)) as typeof state.store;

    console.log("");

    // ── Step 1: Manual force run (hangs on deferred runIsolatedAgentJob) ──
    const runPromise = run(state, "issue-102238", "force");
    await new Promise((r) => {
      setTimeout(r, 50);
    });

    // ── Check: one dispatch in flight ──
    console.log("--- while first run in flight (after manual force run) ---");
    console.log(`dispatches=${dispatchCount}`);
    const s1 = (await loadCronStore(storePath)).jobs[0]!;
    console.log(`runningAtMs=${s1.state.runningAtMs}`);
    console.log(`nextRunAtMs=${s1.state.nextRunAtMs}`);
    console.log(`activeRegistrySaysRunning=${isCronJobActive("issue-102238")}`);
    expect(dispatchCount).toBe(1);
    expect(maxConcurrentInFlight).toBe(1);
    expect(isCronJobActive("issue-102238")).toBe(true);
    expect(typeof s1.state.runningAtMs).toBe("number");

    // ── Step 2: Disable while run is in flight ──
    await update(state, "issue-102238", { enabled: false });

    // ── Step 3: Re-enable ──
    await update(state, "issue-102238", { enabled: true });

    // ── Check: runningAtMs preserved; nextRunAtMs past-due ──
    console.log("--- after update disable then update enable (still mid-run) ---");
    const s3 = (await loadCronStore(storePath)).jobs[0]!;
    console.log(`runningAtMs=${s3.state.runningAtMs}`);
    console.log(`nextRunAtMs=${s3.state.nextRunAtMs}`);
    console.log(
      `nextRunAtMsIsPastDue=${typeof s3.state.nextRunAtMs === "number" && s3.state.nextRunAtMs <= now}`,
    );
    console.log(`activeRegistrySaysRunning=${isCronJobActive("issue-102238")}`);
    expect(typeof s3.state.runningAtMs).toBe("number");
    expect(s3.enabled).toBe(true);
    expect(typeof s3.state.nextRunAtMs).toBe("number");

    // ── Step 4: Drive one scheduler tick ──
    await onTimer(state);

    // ── Core check: NO second dispatch ──
    console.log("--- after one scheduler tick (onTimer) ---");
    console.log(`dispatches=${dispatchCount}`);
    console.log(`maxConcurrentInFlight=${maxConcurrentInFlight}`);
    expect(dispatchCount).toBe(1);
    expect(maxConcurrentInFlight).toBe(1);

    // ── Release original run ──
    releaseRun();
    await runPromise;

    // ── Assert: final state consistent ──
    const s4 = (await loadCronStore(storePath)).jobs[0]!;
    expect(s4.state.runningAtMs).toBeUndefined();
    expect(typeof s4.state.lastRunAtMs).toBe("number");
    expect(typeof s4.state.lastStatus).toBe("string");
    expect(isCronJobActive("issue-102238")).toBe(false);
    console.log("--- after original run completes ---");
    console.log(`runningAtMs=${s4.state.runningAtMs}`);
    console.log(`lastRunAtMs=${s4.state.lastRunAtMs}`);
    console.log(`lastStatus=${s4.state.lastStatus}`);
    console.log(`maxConcurrentInFlight=${maxConcurrentInFlight}`);
    console.log("");
  });
});
