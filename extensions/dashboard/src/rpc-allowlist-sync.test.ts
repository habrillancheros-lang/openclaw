// Keep-in-sync guard: the UI's browser-safe RPC allowlist mirror
// (ui/src/lib/dashboard/bridge.ts RPC_METHOD_ALLOWLIST) must match the canonical
// server allowlist (DATA_READ_RPC_ALLOWLIST) exactly. The mirror exists because
// binding-contract.ts pulls in node:path and must never enter the browser bundle;
// this node-rooted test can import BOTH and fails loudly if they drift.
import { describe, expect, it } from "vitest";
import {
  COMPUTED_OPS as UI_COMPUTED_OPS,
  RPC_METHOD_ALLOWLIST,
  STREAM_EVENT_ALLOWLIST as UI_STREAM_EVENT_ALLOWLIST,
} from "../../../ui/src/lib/dashboard/bridge.ts";
import {
  COMPUTED_OPS,
  DATA_READ_RPC_ALLOWLIST,
  STREAM_EVENT_ALLOWLIST,
} from "./binding-contract.js";

describe("rpc allowlist mirror stays in sync with the server", () => {
  it("UI RPC_METHOD_ALLOWLIST equals the server DATA_READ_RPC_ALLOWLIST", () => {
    expect([...RPC_METHOD_ALLOWLIST]).toEqual([...DATA_READ_RPC_ALLOWLIST]);
  });

  it("UI STREAM_EVENT_ALLOWLIST equals the server STREAM_EVENT_ALLOWLIST", () => {
    expect([...UI_STREAM_EVENT_ALLOWLIST]).toEqual([...STREAM_EVENT_ALLOWLIST]);
  });

  it("UI COMPUTED_OPS equals the server COMPUTED_OPS", () => {
    expect([...UI_COMPUTED_OPS]).toEqual([...COMPUTED_OPS]);
  });
});
