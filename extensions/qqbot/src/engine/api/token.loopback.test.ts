// Real-behavior proof: the request deadline that TokenManager.doFetchToken now
// forwards to fetchWithSsrFGuard actually aborts a token endpoint that accepts
// the connection but never returns response headers, so a hung QQBot token
// server can no longer block the plugin indefinitely.
import { createServer, type Server } from "node:http";
import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

async function listenLoopbackServer(server: Server): Promise<number> {
  return await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("expected loopback TCP address"));
        return;
      }
      resolve(address.port);
    });
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

describe("qqbot token fetch deadline against a hanging loopback server", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    // Accept the connection but never send response headers.
    server = createServer((_req, res) => {
      res.socket?.setTimeout(0);
    });
    port = await listenLoopbackServer(server);
  });

  afterAll(async () => {
    await closeServer(server);
  });

  it("rejects before the configured timeout instead of hanging", async () => {
    const timeoutMs = 500;
    const start = Date.now();
    await expect(
      fetchWithSsrFGuard({
        url: `http://127.0.0.1:${port}/app/getAppAccessToken`,
        auditContext: "qqbot-token-loopback-proof",
        capture: false,
        policy: { allowedHostnames: ["127.0.0.1"], allowPrivateNetwork: true },
        init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        timeoutMs,
      }),
    ).rejects.toThrow();
    const elapsed = Date.now() - start;
    // Prove the request was cut off near the deadline, not left pending.
    expect(elapsed).toBeLessThan(timeoutMs + 2_000);
    expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - 100);
  });
});
