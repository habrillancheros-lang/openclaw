import { beforeEach, describe, expect, it } from "vitest";
import {
  getEmbeddedSessionPromptState,
  markEmbeddedSessionToolAccessPolicySnapshotRequired,
  markToolAccessPolicySnapshotSent,
  shouldEmitToolAccessPolicySnapshot,
  testing,
} from "./session-prompt-state.js";

describe("embedded session tool-access policy prompt state", () => {
  beforeEach(() => testing.reset());

  it("emits once for an unchanged policy and continuation route", () => {
    const state = getEmbeddedSessionPromptState("session-1").toolAccessPolicy;

    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-a",
        routeKey: "openclaw:openai:gpt-5.6-sol",
      }),
    ).toBe(true);

    markToolAccessPolicySnapshotSent(state, {
      policyVersion: "tap-a",
      routeKey: "openclaw:openai:gpt-5.6-sol",
    });

    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-a",
        routeKey: "openclaw:openai:gpt-5.6-sol",
      }),
    ).toBe(false);
  });

  it("resends for policy, route, explicit rebuild, and compaction changes", () => {
    const state = getEmbeddedSessionPromptState("session-2").toolAccessPolicy;
    markToolAccessPolicySnapshotSent(state, {
      policyVersion: "tap-a",
      routeKey: "openclaw:openai:gpt-5.6-sol",
    });

    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-b",
        routeKey: "openclaw:openai:gpt-5.6-sol",
      }),
    ).toBe(true);
    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-a",
        routeKey: "codex:openai:gpt-5.6-sol",
      }),
    ).toBe(true);
    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-a",
        routeKey: "openclaw:openai:gpt-5.6-sol",
        forceSnapshot: true,
      }),
    ).toBe(true);

    markEmbeddedSessionToolAccessPolicySnapshotRequired(["session-2"]);
    expect(
      shouldEmitToolAccessPolicySnapshot(state, {
        policyVersion: "tap-a",
        routeKey: "openclaw:openai:gpt-5.6-sol",
      }),
    ).toBe(true);
  });

  it("requires a full snapshot after process-local reconstruction", () => {
    const beforeReset = getEmbeddedSessionPromptState("session-3").toolAccessPolicy;
    markToolAccessPolicySnapshotSent(beforeReset, {
      policyVersion: "tap-a",
      routeKey: "openclaw:openai:gpt-5.6-sol",
    });
    testing.reset();

    const reconstructed = getEmbeddedSessionPromptState("session-3").toolAccessPolicy;
    expect(
      shouldEmitToolAccessPolicySnapshot(reconstructed, {
        policyVersion: "tap-a",
        routeKey: "openclaw:openai:gpt-5.6-sol",
      }),
    ).toBe(true);
  });
});
