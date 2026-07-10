// Shared execution admission for scheduled, manual, and on-exit cron runs.
import { resolveIntegerOption } from "@openclaw/normalization-core/number-coercion";
import type { CronServiceState } from "./state.js";

function resolveRunConcurrency(state: CronServiceState): number {
  return resolveIntegerOption(state.deps.cronConfig?.maxConcurrentRuns, 1, { min: 1 });
}

function dispatchWaiters(state: CronServiceState): void {
  const admission = state.runAdmission;
  const maxConcurrentRuns = resolveRunConcurrency(state);
  while (admission.active < maxConcurrentRuns) {
    const waiter = admission.waiters.shift();
    if (!waiter) {
      return;
    }
    admission.active += 1;
    let released = false;
    waiter(() => {
      if (released) {
        return;
      }
      released = true;
      admission.active -= 1;
      dispatchWaiters(state);
    });
  }
}

async function acquireCronRunAdmission(state: CronServiceState): Promise<() => void> {
  const admission = state.runAdmission;
  if (admission.waiters.length === 0 && admission.active < resolveRunConcurrency(state)) {
    admission.active += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      admission.active -= 1;
      dispatchWaiters(state);
    };
  }
  return await new Promise<() => void>((resolve) => {
    admission.waiters.push(resolve);
  });
}

/**
 * Apply one service-level cap to every cron execution source. Queue waiters
 * keep their job reservation, then recheck scheduler state before execution.
 */
export async function runWithCronAdmission<T>(
  state: CronServiceState,
  execute: () => Promise<T>,
): Promise<T> {
  const release = await acquireCronRunAdmission(state);
  try {
    return await execute();
  } finally {
    release();
  }
}
