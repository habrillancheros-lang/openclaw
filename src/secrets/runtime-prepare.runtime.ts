/**
 * Lazy runtime facade for preparing a secrets snapshot. Runtime callers import
 * this compact boundary to avoid pulling CLI/configure-only helpers.
 */
import { SecretRefResolutionError } from "./resolve.js";
import type { SecretAssignment } from "./runtime-shared.js";

export { resolveSecretRefValues } from "./resolve.js";
export { collectAuthStoreAssignments } from "./runtime-auth-collectors.js";
export { collectConfigAssignments } from "./runtime-config-collectors.js";
export { applyResolvedAssignments, createResolverContext } from "./runtime-shared.js";
export { resolveRuntimeWebTools } from "./runtime-web-tools.js";

function matchesAssignmentRef(params: {
  assignment: SecretAssignment;
  error: SecretRefResolutionError;
}): boolean {
  const refId = params.assignment.ref.id.trim();
  return (
    params.error.source === params.assignment.ref.source &&
    params.error.provider === params.assignment.ref.provider &&
    params.error.refId === refId
  );
}

/**
 * Optional startup SecretRefs may only degrade when the requested secret value is absent.
 * Validation, provider policy, security checks, and resolved-shape failures must stay fail-closed.
 */
export function isOptionalSecretUnavailableError(params: {
  assignment: SecretAssignment;
  error: unknown;
}): boolean {
  if (!(params.error instanceof SecretRefResolutionError)) {
    return false;
  }
  if (!matchesAssignmentRef({ assignment: params.assignment, error: params.error })) {
    return false;
  }
  switch (params.error.source) {
    case "env":
      return (
        params.error.message === `Environment variable "${params.error.refId}" is missing or empty.`
      );
    case "file":
      return (
        params.error.message.startsWith('JSON pointer segment "') &&
        (params.error.message.endsWith('" does not exist.') ||
          params.error.message.endsWith('" is out of bounds.'))
      );
    case "exec":
      return (
        params.error.message ===
        `Exec provider "${params.error.provider}" response missing id "${params.error.refId}".`
      );
    default:
      return false;
  }
}
