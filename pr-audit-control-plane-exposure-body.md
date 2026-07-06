# PR: feat(security): audit open ingress control-plane tool exposure

**Branch:** `codex/audit-control-plane-exposure`  
**Compare:** https://github.com/openclaw/openclaw/compare/main...hugenshen:codex/audit-control-plane-exposure?expand=1

---

## What Problem This Solves

`gateway` and `cron` are **persistent control-plane write surfaces**:

- `gateway` can apply/patch live config (`config.apply`, `config.patch`, `update.run`)
- `cron` can create scheduled jobs that survive the originating chat/task

`src/security/dangerous-tools.ts` already classifies both as high-risk / owner-only core tools, and public docs recommend denying them on untrusted surfaces. But the security audit had a visibility gap: existing exposure-matrix checks flagged elevated and runtime/filesystem tools on open ingress, not control-plane tools (`gateway`, `cron`).

**Risk:** an operator can run `openclaw security audit`, see exec/runtime warnings, and still miss that open group/DM ingress can reach agents with `gateway` or `cron` enabled.

---

## Why This Change Was Made

Add a new exposure-matrix finding that mirrors the exec/runtime pattern:

1. Detect open inbound policies (`listOpenInboundPolicies`)
2. For each agent scope, resolve effective tool policies
3. If `gateway` and/or `cron` are allowed, emit **`security.exposure.open_groups_with_control_plane_tools`** (critical)

---

## User Impact

- **Runtime:** none
- **Operators:** `openclaw security audit` may now report a new critical finding when open ingress and control-plane tools overlap

---

## Evidence

```sh
pnpm test src/security/audit-trust-model.test.ts
node --import tsx scripts/proof-audit-control-plane-exposure.mjs
```

```
Test Files  1 passed (1)
     Tests  1 passed (1)
```

## Real behavior proof

- **Behavior or issue addressed:** Open ingress could reach `gateway`/`cron` without a dedicated security-audit finding.
- **Real environment tested:** macOS (Darwin), Node.js v22.22.0.
- **Exact steps or command run after this patch:**
  1. `node --import tsx scripts/proof-audit-control-plane-exposure.mjs`
  2. `pnpm test src/security/audit-trust-model.test.ts`
- **Evidence after fix:**

```text
$ node --import tsx scripts/proof-audit-control-plane-exposure.mjs
=== openclaw security audit exposure matrix (programmatic) ===

-- open group + coding profile --
[critical] security.exposure.open_groups_with_control_plane_tools: Open group/DM policy with gateway/cron control-plane tools exposed
Found inbound policy="open" at:
- channels.whatsapp.groupPolicy
Control-plane tool exposure contexts:
- agents.defaults (profile=coding; controlPlane=[cron])

-- open DM + tools.allow gateway --
[critical] security.exposure.open_groups_with_control_plane_tools: Open group/DM policy with gateway/cron control-plane tools exposed
Control-plane tool exposure contexts:
- agents.defaults (profile=none; controlPlane=[gateway])

-- open group + deny gateway/cron --
(no control-plane finding)

ALL PROOF ASSERTIONS PASSED
```

- **Observed result after fix:** Open group with `tools.profile="coding"` emits a critical control-plane finding naming `cron`; open DM with explicit `gateway` allow is flagged; deny list suppresses the finding.
- **What was not tested:** Full `openclaw security audit` CLI against a live config file on disk; proof uses the production exposure-matrix collector directly.

---

## Checklist

- [x] New finding only fires on open inbound policies
- [x] Per-agent scope reporting (`agents.defaults` + `agents.list.*`)
- [x] Critical severity for persistent control-plane exposure
- [x] Regression tests for allow / deny / non-open ingress
- [x] Real behavior proof attached

## AI-assisted disclosure

- [x] AI-assisted (Cursor agent)
- [x] Human-run Real behavior proof from local setup
