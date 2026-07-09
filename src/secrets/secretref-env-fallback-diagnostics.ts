/** Detects configured SecretRefs that resolve via provider env fallback at runtime. */
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resolveSecretInputRef } from "../config/types.secrets.js";
import { resolveGatewayAuth } from "../gateway/auth-resolve.js";
import { resolveGatewayAuthToken } from "../gateway/auth-token-resolution.js";
import type { SecretResolverWarningCode } from "./runtime-shared.js";

export type SecretRefEnvFallbackDiagnostic = {
  code: string;
  path: string;
  message: string;
};

const RUNTIME_FALLBACK_WARNING_CODES = new Set<SecretResolverWarningCode>([
  "WEB_SEARCH_KEY_UNRESOLVED_FALLBACK_USED",
  "WEB_FETCH_PROVIDER_KEY_UNRESOLVED_FALLBACK_USED",
]);

function dedupeDiagnostics(
  diagnostics: SecretRefEnvFallbackDiagnostic[],
): SecretRefEnvFallbackDiagnostic[] {
  const seen = new Set<string>();
  const out: SecretRefEnvFallbackDiagnostic[] = [];
  for (const entry of diagnostics) {
    const key = `${entry.code}:${entry.path}:${entry.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function isActiveGatewayTokenSurface(cfg: OpenClawConfig, env?: NodeJS.ProcessEnv): boolean {
  const auth = resolveGatewayAuth({
    authConfig: cfg.gateway?.auth,
    tailscaleMode: cfg.gateway?.tailscale?.mode ?? "off",
    env,
  });
  const tokenRef = resolveSecretInputRef({
    value: cfg.gateway?.auth?.token,
    defaults: cfg.secrets?.defaults,
  }).ref;
  const hasInlineToken = typeof auth.token === "string" && auth.token.trim() !== "";
  return (
    auth.mode !== "password" &&
    auth.mode !== "none" &&
    auth.mode !== "trusted-proxy" &&
    (auth.mode !== "token" || !hasInlineToken || Boolean(tokenRef))
  );
}

async function collectGatewayAuthTokenEnvFallbackDiagnostic(params: {
  cfg: OpenClawConfig;
  env: NodeJS.ProcessEnv;
}): Promise<SecretRefEnvFallbackDiagnostic | null> {
  if (!isActiveGatewayTokenSurface(params.cfg, params.env)) {
    return null;
  }
  const tokenRef = resolveSecretInputRef({
    value: params.cfg.gateway?.auth?.token,
    defaults: params.cfg.secrets?.defaults,
  }).ref;
  if (!tokenRef) {
    return null;
  }
  const resolved = await resolveGatewayAuthToken({
    cfg: params.cfg,
    env: params.env,
    unresolvedReasonStyle: "detailed",
    envFallback: "always",
  });
  if (!resolved.secretRefConfigured || resolved.source !== "env" || !resolved.token) {
    return null;
  }
  return {
    code: "GATEWAY_AUTH_TOKEN_SECRETREF_ENV_FALLBACK",
    path: "gateway.auth.token",
    message:
      "gateway.auth.token SecretRef could not be resolved; runtime is using OPENCLAW_GATEWAY_TOKEN env fallback.",
  };
}

/** Collect SecretRef env-fallback diagnostics shared by security audit and doctor. */
export async function collectSecretRefEnvFallbackDiagnostics(params: {
  cfg: OpenClawConfig;
  env?: NodeJS.ProcessEnv;
}): Promise<SecretRefEnvFallbackDiagnostic[]> {
  const env = params.env ?? process.env;
  const diagnostics: SecretRefEnvFallbackDiagnostic[] = [];

  const gatewayFallback = await collectGatewayAuthTokenEnvFallbackDiagnostic({
    cfg: params.cfg,
    env,
  });
  if (gatewayFallback) {
    diagnostics.push(gatewayFallback);
  }

  try {
    const { prepareSecretsRuntimeSnapshot } = await import("./runtime.js");
    const snapshot = await prepareSecretsRuntimeSnapshot({
      config: params.cfg,
      env,
    });
    for (const warning of snapshot.warnings) {
      if (!RUNTIME_FALLBACK_WARNING_CODES.has(warning.code)) {
        continue;
      }
      diagnostics.push({
        code: warning.code,
        path: warning.path,
        message: warning.message,
      });
    }
  } catch {
    // Audit/doctor should stay best-effort when secrets preflight cannot run.
  }

  return dedupeDiagnostics(diagnostics);
}
