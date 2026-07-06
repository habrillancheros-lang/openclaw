export async function releaseRetainedSessionLockWithTimeout(params: {
  releaseRetainedSessionLock: () => Promise<void>;
  timeoutMs: number;
}): Promise<"released" | "timeout"> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      params.releaseRetainedSessionLock().then(() => "released" as const),
      new Promise<"timeout">((resolve) => {
        timeout = setTimeout(() => resolve("timeout"), params.timeoutMs);
        timeout.unref?.();
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}
