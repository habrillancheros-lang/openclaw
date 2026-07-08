// Line plugin module implements webhook acknowledgement helpers.
import type { MessageAckPolicy } from "openclaw/plugin-sdk/channel-outbound";
import { danger, type RuntimeEnv } from "openclaw/plugin-sdk/runtime-env";

export type LineWebhookAckPolicy = Extract<
  MessageAckPolicy,
  "after_receive_record" | "after_agent_dispatch"
>;

type LineWebhookDispatchAcceptance =
  | { status: "completed" }
  | { status: "failed"; error: unknown }
  | { status: "pending" };

export function normalizeLineWebhookAckPolicy(policy: unknown): LineWebhookAckPolicy {
  return policy === "after_receive_record" || policy === "after_agent_dispatch"
    ? policy
    : "after_agent_dispatch";
}

export function logLineWebhookDispatchError(runtime: RuntimeEnv | undefined, err: unknown): void {
  runtime?.error?.(danger(`line webhook dispatch failed: ${String(err)}`));
}

export async function waitForLineWebhookDispatchAcceptance(
  dispatch: Promise<void>,
): Promise<LineWebhookDispatchAcceptance> {
  return await new Promise<LineWebhookDispatchAcceptance>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: LineWebhookDispatchAcceptance) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      resolve(result);
    };
    // Give startup-time failures one event-loop turn, then ACK while the agent turn continues.
    timer = setTimeout(() => finish({ status: "pending" }), 0);
    dispatch.then(
      () => finish({ status: "completed" }),
      (error: unknown) => finish({ status: "failed", error }),
    );
  });
}
