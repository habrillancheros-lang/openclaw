// Telegram ingress worker handle tests cover lifecycle edge cases.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TelegramIngressWorkerCommand } from "./telegram-ingress-worker.js";

const workerMocks = vi.hoisted(() => {
  const instances: Array<
    EventEmitter & { terminate: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> }
  > = [];
  const Worker = vi.fn();
  return { instances, Worker };
});

vi.mock("node:worker_threads", () => ({
  Worker: workerMocks.Worker,
}));

describe("createTelegramIngressWorker stop", () => {
  beforeEach(async () => {
    workerMocks.instances.length = 0;
    workerMocks.Worker.mockImplementation(function MockWorker(this: unknown) {
      const worker = new EventEmitter() as EventEmitter & {
        terminate: ReturnType<typeof vi.fn>;
        postMessage: ReturnType<typeof vi.fn>;
      };
      worker.terminate = vi.fn(async () => {
        worker.emit("exit", 0);
      });
      worker.postMessage = vi.fn((message: TelegramIngressWorkerCommand) => {
        if (message.type === "stop") {
          worker.emit("exit", 0);
        }
      });
      workerMocks.instances.push(worker);
      return worker;
    });
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function loadFactory() {
    const { createTelegramIngressWorker } = await import("./telegram-ingress-worker.js");
    return createTelegramIngressWorker;
  }

  it("is idempotent and does not post a second stop message", async () => {
    const createTelegramIngressWorker = await loadFactory();
    const handle = createTelegramIngressWorker({
      token: "test:token",
      accountId: "acct",
      initialUpdateId: null,
      spoolDir: "/tmp/test",
    });

    const stop1 = handle.stop();
    const stop2 = handle.stop();
    await Promise.all([stop1, stop2]);

    const worker = workerMocks.instances[0];
    expect(worker).toBeDefined();
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "stop" } satisfies TelegramIngressWorkerCommand),
    );
  });

  it("does not leak unhandled rejections when terminate rejects", async () => {
    const createTelegramIngressWorker = await loadFactory();
    const handle = createTelegramIngressWorker({
      token: "test:token",
      accountId: "acct",
      initialUpdateId: null,
      spoolDir: "/tmp/test",
    });

    const worker = workerMocks.instances[0];
    worker.terminate.mockRejectedValueOnce(new Error("already terminated"));

    // The stop timeout is 15s; simulate it firing immediately.
    vi.useFakeTimers();
    const stopPromise = handle.stop();
    vi.advanceTimersByTime(15_000);
    await stopPromise;
    vi.useRealTimers();

    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});
