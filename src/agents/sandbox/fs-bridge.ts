/**
 * Sandbox filesystem bridge implementation.
 *
 * Resolves container paths to mounted host paths and executes guarded reads, writes, stats, renames, and deletes.
 */
import fs from "node:fs";
import { posix as pathPosix } from "node:path";
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import type {
  SandboxBackendCommandResult,
  SandboxFsBridgeContext,
} from "./backend-handle.types.js";
import { runDockerSandboxShellCommand } from "./docker-backend.js";
import {
  buildPinnedMkdirpPlan,
  buildPinnedRemovePlan,
  buildPinnedRenamePlan,
  buildPinnedWritePlan,
  SANDBOX_WRITE_DIAGNOSTIC_PREFIX,
} from "./fs-bridge-mutation-helper.js";
import { SandboxFsPathGuard } from "./fs-bridge-path-safety.js";
import { buildStatPlan, type SandboxFsCommandPlan } from "./fs-bridge-shell-command-plans.js";
import { parseSandboxStatMtimeMs, parseSandboxStatSize } from "./fs-bridge-stat-parse.js";
import type { SandboxFsBridge, SandboxFsStat, SandboxResolvedPath } from "./fs-bridge.types.js";
import {
  buildSandboxFsMounts,
  resolveSandboxFsPathWithMounts,
  type SandboxResolvedFsPath,
} from "./fs-paths.js";
import type { SandboxWorkspaceAccess } from "./types.js";

type RunCommandOptions = {
  args?: string[];
  stdin?: Buffer | string;
  allowFailure?: boolean;
  signal?: AbortSignal;
};

type SandboxFsWriteDiagnosticPhase =
  | "resolve_path"
  | "ensure_write_access"
  | "assert_path_safety"
  | "resolve_pinned_entry"
  | "pinned_write_command";

type SandboxFsWriteFailureType =
  | "exception"
  | "command_exit"
  | "helper_spawn_failure"
  | "helper_signal_exit"
  | "helper_non_json_failure"
  | "helper_protocol_violation";

type SandboxFsWriteDiagnostic = {
  schema: "openclaw.sandbox.write_diagnostic.v1";
  operation: string;
  boundary: "fs_bridge" | "pinned_mutation_helper";
  phase: string;
  substep?: string;
  failureType?: SandboxFsWriteFailureType;
  sandboxPath?: string;
  parentSandboxPath?: string;
  code?: string;
  errno?: string | number;
  syscall?: string;
  exitCode?: number;
  signal?: string;
  message?: string;
  stderrPreview?: string;
  stdoutPreview?: string;
};

export type { SandboxFsBridge, SandboxFsStat, SandboxResolvedPath } from "./fs-bridge.types.js";

/** Create the filesystem bridge for local Docker-style mounted sandboxes. */
export function createSandboxFsBridge(params: {
  sandbox: SandboxFsBridgeContext;
}): SandboxFsBridge {
  return new SandboxFsBridgeImpl(params.sandbox);
}

class SandboxFsBridgeImpl implements SandboxFsBridge {
  private readonly sandbox: SandboxFsBridgeContext;
  private readonly mounts: ReturnType<typeof buildSandboxFsMounts>;
  private readonly pathGuard: SandboxFsPathGuard;

  constructor(sandbox: SandboxFsBridgeContext) {
    this.sandbox = sandbox;
    this.mounts = buildSandboxFsMounts(sandbox);
    const mountsByContainer = [...this.mounts].toSorted(
      (a, b) => b.containerRoot.length - a.containerRoot.length,
    );
    // Longest mount first keeps nested agent/skill mounts from being claimed by
    // the broader workspace root during symlink and mutation safety checks.
    this.pathGuard = new SandboxFsPathGuard({
      mountsByContainer,
      runCommand: (script, options) => this.runCommand(script, options),
    });
  }

  resolvePath(params: { filePath: string; cwd?: string }): SandboxResolvedPath {
    const target = this.resolveResolvedPath(params);
    return {
      hostPath: target.hostPath,
      relativePath: target.relativePath,
      containerPath: target.containerPath,
    };
  }

  async readFile(params: {
    filePath: string;
    cwd?: string;
    signal?: AbortSignal;
  }): Promise<Buffer> {
    const target = this.resolveResolvedPath(params);
    return this.readPinnedFile(target);
  }

  async writeFile(params: {
    filePath: string;
    cwd?: string;
    data: Buffer | string;
    encoding?: BufferEncoding;
    mkdir?: boolean;
    signal?: AbortSignal;
  }): Promise<void> {
    const target = await this.withWriteDiagnosticPhase("resolve_path", params.filePath, () =>
      this.resolveResolvedPath(params),
    );
    await this.withWriteDiagnosticPhase("ensure_write_access", target, () =>
      this.ensureWriteAccess(target, "write files"),
    );
    const writeCheck = {
      target,
      options: { action: "write files", requireWritable: true } as const,
    };
    await this.withWriteDiagnosticPhase("assert_path_safety", target, () =>
      this.pathGuard.assertPathSafety(target, writeCheck.options),
    );
    const buffer = Buffer.isBuffer(params.data)
      ? params.data
      : Buffer.from(params.data, params.encoding ?? "utf8");
    const pinnedWriteTarget = await this.withWriteDiagnosticPhase(
      "resolve_pinned_entry",
      target,
      () => this.pathGuard.resolveAnchoredPinnedEntry(target, "write files"),
    );
    const result = await this.withWriteDiagnosticPhase("pinned_write_command", target, () =>
      this.runCheckedCommand({
        ...buildPinnedWritePlan({
          check: writeCheck,
          pinned: pinnedWriteTarget,
          mkdir: params.mkdir !== false,
        }),
        stdin: buffer,
        allowFailure: true,
        signal: params.signal,
      }),
    );
    if (result.code !== 0) {
      throw buildSandboxFsWriteDiagnosticError({
        phase: "pinned_write_command",
        target,
        code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
      });
    }
  }

  private async withWriteDiagnosticPhase<T>(
    phase: SandboxFsWriteDiagnosticPhase,
    targetOrPath: SandboxResolvedFsPath | string,
    fn: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw buildSandboxFsWriteDiagnosticError({
        phase,
        target: typeof targetOrPath === "string" ? null : targetOrPath,
        requestedPath: typeof targetOrPath === "string" ? targetOrPath : undefined,
        error,
      });
    }
  }

  async mkdirp(params: { filePath: string; cwd?: string; signal?: AbortSignal }): Promise<void> {
    const target = this.resolveResolvedPath(params);
    this.ensureWriteAccess(target, "create directories");
    const mkdirCheck = {
      target,
      options: {
        action: "create directories",
        requireWritable: true,
        allowedType: "directory",
      } as const,
    };
    await this.runCheckedCommand({
      ...buildPinnedMkdirpPlan({
        check: mkdirCheck,
        pinned: this.pathGuard.resolvePinnedDirectoryEntry(target, "create directories"),
      }),
      signal: params.signal,
    });
  }

  async remove(params: {
    filePath: string;
    cwd?: string;
    recursive?: boolean;
    force?: boolean;
    signal?: AbortSignal;
  }): Promise<void> {
    const target = this.resolveResolvedPath(params);
    this.ensureWriteAccess(target, "remove files");
    const removeCheck = {
      target,
      options: {
        action: "remove files",
        requireWritable: true,
      } as const,
    };
    await this.runCheckedCommand({
      ...buildPinnedRemovePlan({
        check: removeCheck,
        pinned: this.pathGuard.resolvePinnedEntry(target, "remove files"),
        recursive: params.recursive,
        force: params.force,
      }),
      signal: params.signal,
    });
  }

  async rename(params: {
    from: string;
    to: string;
    cwd?: string;
    signal?: AbortSignal;
  }): Promise<void> {
    const from = this.resolveResolvedPath({ filePath: params.from, cwd: params.cwd });
    const to = this.resolveResolvedPath({ filePath: params.to, cwd: params.cwd });
    this.ensureWriteAccess(from, "rename files");
    this.ensureWriteAccess(to, "rename files");
    const fromCheck = {
      target: from,
      options: {
        action: "rename files",
        requireWritable: true,
      } as const,
    };
    const toCheck = {
      target: to,
      options: {
        action: "rename files",
        requireWritable: true,
      } as const,
    };
    await this.runCheckedCommand({
      ...buildPinnedRenamePlan({
        fromCheck,
        toCheck,
        from: this.pathGuard.resolvePinnedEntry(from, "rename files"),
        to: this.pathGuard.resolvePinnedEntry(to, "rename files"),
      }),
      signal: params.signal,
    });
  }

  async stat(params: {
    filePath: string;
    cwd?: string;
    signal?: AbortSignal;
  }): Promise<SandboxFsStat | null> {
    const target = this.resolveResolvedPath(params);
    const anchoredTarget = await this.pathGuard.resolveAnchoredSandboxEntry(target, "stat files");
    const result = await this.runPlannedCommand(
      buildStatPlan(target, anchoredTarget),
      params.signal,
    );
    if (result.code !== 0) {
      const stderr = result.stderr.toString("utf8");
      if (stderr.includes("No such file or directory")) {
        return null;
      }
      const message = stderr.trim() || `stat failed with code ${result.code}`;
      throw new Error(`stat failed for ${target.containerPath}: ${message}`);
    }
    const text = result.stdout.toString("utf8").trim();
    const [typeRaw, sizeRaw, mtimeRaw] = text.split("|");
    return {
      type: coerceStatType(typeRaw),
      size: parseSandboxStatSize(sizeRaw),
      mtimeMs: parseSandboxStatMtimeMs(mtimeRaw),
    };
  }

  private async runCommand(
    script: string,
    options: RunCommandOptions = {},
  ): Promise<SandboxBackendCommandResult> {
    const backend = this.sandbox.backend;
    if (backend) {
      return await backend.runShellCommand({
        script,
        args: options.args,
        stdin: options.stdin,
        allowFailure: options.allowFailure,
        signal: options.signal,
      });
    }
    return await runDockerSandboxShellCommand({
      containerName: this.sandbox.containerName,
      script,
      args: options.args,
      stdin: options.stdin,
      allowFailure: options.allowFailure,
      signal: options.signal,
    });
  }

  private async readPinnedFile(target: SandboxResolvedFsPath): Promise<Buffer> {
    const opened = await this.pathGuard.openReadableFile(target);
    try {
      return fs.readFileSync(opened.fd);
    } finally {
      fs.closeSync(opened.fd);
    }
  }

  private async runCheckedCommand(
    plan: SandboxFsCommandPlan & { stdin?: Buffer | string; signal?: AbortSignal },
  ): Promise<SandboxBackendCommandResult> {
    await this.pathGuard.assertPathChecks(plan.checks);
    if (plan.recheckBeforeCommand) {
      // Mutations that can create or swap path parents re-run the anchored
      // checks immediately before command execution to close TOCTOU gaps.
      await this.pathGuard.assertPathChecks(plan.checks);
    }
    return await this.runCommand(plan.script, {
      args: plan.args,
      stdin: plan.stdin,
      allowFailure: plan.allowFailure,
      signal: plan.signal,
    });
  }

  private async runPlannedCommand(
    plan: SandboxFsCommandPlan,
    signal?: AbortSignal,
  ): Promise<SandboxBackendCommandResult> {
    return await this.runCheckedCommand({ ...plan, signal });
  }

  private ensureWriteAccess(target: SandboxResolvedFsPath, action: string) {
    if (!allowsWrites(this.sandbox.workspaceAccess) || !target.writable) {
      throw new Error(`Sandbox path is read-only; cannot ${action}: ${target.containerPath}`);
    }
  }

  private resolveResolvedPath(params: { filePath: string; cwd?: string }): SandboxResolvedFsPath {
    return resolveSandboxFsPathWithMounts({
      filePath: params.filePath,
      cwd: params.cwd ?? this.sandbox.workspaceDir,
      defaultWorkspaceRoot: this.sandbox.workspaceDir,
      defaultContainerRoot: this.sandbox.containerWorkdir,
      mounts: this.mounts,
    });
  }
}

function allowsWrites(access: SandboxWorkspaceAccess): boolean {
  return access === "rw";
}

function buildSandboxFsWriteDiagnosticError(params: {
  phase: SandboxFsWriteDiagnosticPhase;
  target: SandboxResolvedFsPath | null;
  requestedPath?: string;
  error?: unknown;
  code?: number;
  stdout?: Buffer;
  stderr?: Buffer;
}): Error {
  const details = extractWriteErrorDetails(params.error);
  const helperDiagnostic =
    params.phase === "pinned_write_command"
      ? parsePinnedWriteHelperDiagnostic(params.stderr)
      : undefined;
  const sandboxPath = params.target?.containerPath ?? sanitizeSandboxPath(params.requestedPath);
  const parentPath = sandboxPath ? pathPosix.dirname(sandboxPath) : undefined;
  const failureType =
    helperDiagnostic?.failureType ??
    classifyWriteFailure({
      phase: params.phase,
      error: params.error,
      code: params.code,
      stderr: params.stderr,
    });
  const diagnostic = compactWriteDiagnostic({
    ...(helperDiagnostic ?? {
      schema: "openclaw.sandbox.write_diagnostic.v1",
      operation: "fsBridge.writeFile",
      boundary: "fs_bridge",
      phase: params.phase,
    }),
    failureType,
    sandboxPath,
    parentSandboxPath: parentPath,
    exitCode: params.code,
    code: helperDiagnostic?.code ?? details.code,
    errno: helperDiagnostic?.errno ?? details.errno,
    syscall: helperDiagnostic?.syscall ?? details.syscall,
    signal: details.signal,
    message: helperDiagnostic?.message ?? details.message,
    stderrPreview: helperDiagnostic?.stderrPreview ?? summarizeSandboxOutput(params.stderr),
    stdoutPreview: summarizeSandboxOutput(params.stdout),
  });
  const parts = [
    "Sandbox fsBridge write failed",
    `schema=${diagnostic.schema}`,
    `operation=${diagnostic.operation}`,
    `boundary=${diagnostic.boundary}`,
    `phase=${diagnostic.phase}`,
  ];
  if (diagnostic.substep) {
    parts.push(`substep=${diagnostic.substep}`);
  }
  if (diagnostic.failureType) {
    parts.push(`failureType=${diagnostic.failureType}`);
  }
  if (sandboxPath) {
    parts.push(`sandboxPath=${sandboxPath}`);
  }
  if (parentPath) {
    parts.push(`parentSandboxPath=${parentPath}`);
  }
  if (diagnostic.exitCode !== undefined) {
    parts.push(`exitCode=${diagnostic.exitCode}`);
  }
  if (diagnostic.signal !== undefined) {
    parts.push(`signal=${diagnostic.signal}`);
  }
  if (diagnostic.code !== undefined) {
    parts.push(`code=${diagnostic.code}`);
  }
  if (diagnostic.errno !== undefined) {
    parts.push(`errno=${diagnostic.errno}`);
  }
  if (diagnostic.syscall !== undefined) {
    parts.push(`syscall=${diagnostic.syscall}`);
  }
  if (diagnostic.message) {
    parts.push(`message=${diagnostic.message}`);
  }
  if (diagnostic.stderrPreview) {
    parts.push(`stderrPreview=${diagnostic.stderrPreview}`);
  }
  if (diagnostic.stdoutPreview) {
    parts.push(`stdoutPreview=${diagnostic.stdoutPreview}`);
  }
  return Object.assign(new Error(parts.join(" ")), { sandboxWriteDiagnostic: diagnostic });
}

function extractWriteErrorDetails(error: unknown): {
  code?: string;
  errno?: string | number;
  syscall?: string;
  signal?: string;
  message?: string;
} {
  if (error === undefined || error === null) {
    return {};
  }
  if (!isRecord(error)) {
    if (typeof error === "string") {
      return { message: sanitizeDiagnosticMessage(error) };
    }
    if (typeof error === "number" || typeof error === "boolean" || typeof error === "bigint") {
      return { message: sanitizeDiagnosticMessage(error.toString()) };
    }
    if (typeof error === "symbol") {
      const description = error.description ? `Symbol(${error.description})` : "Symbol()";
      return { message: sanitizeDiagnosticMessage(description) };
    }
    if (typeof error === "function") {
      return { message: sanitizeDiagnosticMessage(`[function ${error.name || "anonymous"}]`) };
    }
    return { message: "Unknown non-object write error" };
  }
  const code = error.code;
  const errno = error.errno;
  const syscall = error.syscall;
  const signal = error.signal;
  const message = error.message;
  return {
    code: typeof code === "string" ? code : undefined,
    errno: typeof errno === "string" || typeof errno === "number" ? errno : undefined,
    syscall: typeof syscall === "string" ? syscall : undefined,
    signal: typeof signal === "string" ? signal : undefined,
    message: typeof message === "string" ? sanitizeDiagnosticMessage(message) : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeSandboxPath(value?: string): string | undefined {
  if (!value) {
    return undefined;
  }
  if (value === "/workspace" || value.startsWith("/workspace/")) {
    return value;
  }
  if (value.startsWith("/")) {
    return "<sandbox-absolute-path>";
  }
  return "<sandbox-relative-path>";
}

function sanitizeDiagnosticMessage(value: string): string {
  const scrubbed = value
    .split(/\r?\n/, 1)[0]
    .replaceAll(/(?:^|[\s"'`(])\/[^\s"'`)]+/g, redactNonWorkspacePathMatch)
    .replaceAll(
      /\b[A-Z_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY)[A-Z_]*\s*=\s*[^\s"'`]+/gi,
      "<secret-assignment>",
    )
    .replaceAll(/\bauthorization\s*:\s*bearer\s+\S+/gi, "Authorization: <redacted-bearer>")
    .replaceAll(/\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer <redacted-token>")
    .replaceAll(/\bsk-[A-Za-z0-9_-]{8,}/gi, "<redacted-token>")
    .replaceAll(/\*\*\* (?:Begin|End|Update|Add|Delete) (?:Patch|File):?[^\n]*/g, "<patch-marker>");
  if (scrubbed.includes("*** Begin Patch") || scrubbed.includes("*** Update File:")) {
    return "write diagnostic redacted";
  }
  return scrubbed.slice(0, 300);
}

function redactNonWorkspacePathMatch(match: string): string {
  const leading = match.match(/^[\s"'`(]+/)?.[0] ?? "";
  const pathValue = leading ? match.slice(leading.length) : match;
  if (pathValue === "/workspace" || pathValue.startsWith("/workspace/")) {
    return match;
  }
  return `${leading}<host-path>`;
}

function summarizeSandboxOutput(value?: Buffer): string | undefined {
  if (!value?.length) {
    return undefined;
  }
  return sanitizeDiagnosticMessage(value.toString("utf8").trim()).slice(0, 500);
}

function classifyWriteFailure(params: {
  phase: SandboxFsWriteDiagnosticPhase;
  error?: unknown;
  code?: number;
  stderr?: Buffer;
}): SandboxFsWriteFailureType {
  if (params.phase !== "pinned_write_command") {
    return "exception";
  }
  const details = extractWriteErrorDetails(params.error);
  if (details.signal || details.message === "Aborted") {
    return "helper_signal_exit";
  }
  if (details.code === "ENOENT" || details.code === "EACCES" || details.code === "INVALID_CONFIG") {
    return "helper_spawn_failure";
  }
  if (params.code !== undefined && params.code !== 0) {
    const parsed = parsePinnedWriteHelperDiagnostic(params.stderr);
    return parsed?.failureType ?? "helper_non_json_failure";
  }
  return "command_exit";
}

function parsePinnedWriteHelperDiagnostic(stderr?: Buffer): SandboxFsWriteDiagnostic | undefined {
  if (!stderr?.length) {
    return undefined;
  }
  const lines = stderr.toString("utf8").split(/\r?\n/);
  const framed = lines.filter((line) => line.startsWith(SANDBOX_WRITE_DIAGNOSTIC_PREFIX));
  if (framed.length === 0) {
    return undefined;
  }
  if (framed.length > 1) {
    return {
      schema: "openclaw.sandbox.write_diagnostic.v1",
      operation: "write_atomic",
      boundary: "pinned_mutation_helper",
      phase: "pinned_write_command",
      failureType: "helper_protocol_violation",
      stderrPreview: summarizeSandboxOutput(stderr),
    };
  }
  try {
    const parsed = JSON.parse(framed[0].slice(SANDBOX_WRITE_DIAGNOSTIC_PREFIX.length)) as unknown;
    if (!isRecord(parsed) || parsed.schema !== "openclaw.sandbox.write_diagnostic.v1") {
      return {
        schema: "openclaw.sandbox.write_diagnostic.v1",
        operation: "write_atomic",
        boundary: "pinned_mutation_helper",
        phase: "pinned_write_command",
        failureType: "helper_protocol_violation",
        stderrPreview: summarizeSandboxOutput(stderr),
      };
    }
    const diagnostic = compactWriteDiagnostic({
      schema: "openclaw.sandbox.write_diagnostic.v1",
      operation: readDiagnosticString(parsed.operation, "write_atomic"),
      boundary:
        parsed.boundary === "pinned_mutation_helper" ? "pinned_mutation_helper" : "fs_bridge",
      phase: readDiagnosticString(parsed.phase, "pinned_write_command"),
      substep: readOptionalDiagnosticString(parsed.substep),
      failureType: readFailureType(parsed.failureType) ?? "exception",
      code: readOptionalDiagnosticString(parsed.code),
      errno: readOptionalErrno(parsed.errno),
      syscall: readOptionalDiagnosticString(parsed.syscall),
      message: readOptionalDiagnosticString(parsed.message),
      stderrPreview: summarizeUnframedSandboxOutput(stderr),
    });
    return diagnostic;
  } catch {
    return {
      schema: "openclaw.sandbox.write_diagnostic.v1",
      operation: "write_atomic",
      boundary: "pinned_mutation_helper",
      phase: "pinned_write_command",
      failureType: "helper_protocol_violation",
      stderrPreview: summarizeSandboxOutput(stderr),
    };
  }
}

function summarizeUnframedSandboxOutput(stderr: Buffer): string | undefined {
  const preview = stderr
    .toString("utf8")
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(SANDBOX_WRITE_DIAGNOSTIC_PREFIX))
    .join("\n")
    .trim();
  return preview ? sanitizeDiagnosticMessage(preview).slice(0, 500) : undefined;
}

function compactWriteDiagnostic(diagnostic: SandboxFsWriteDiagnostic): SandboxFsWriteDiagnostic {
  return Object.fromEntries(
    Object.entries(diagnostic).filter(([, value]) => value !== undefined && value !== ""),
  ) as SandboxFsWriteDiagnostic;
}

function readDiagnosticString(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? sanitizeDiagnosticMessage(value) : fallback;
}

function readOptionalDiagnosticString(value: unknown): string | undefined {
  return typeof value === "string" && value ? sanitizeDiagnosticMessage(value) : undefined;
}

function readOptionalErrno(value: unknown): string | number | undefined {
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

function readFailureType(value: unknown): SandboxFsWriteFailureType | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  if (
    [
      "exception",
      "command_exit",
      "helper_spawn_failure",
      "helper_signal_exit",
      "helper_non_json_failure",
      "helper_protocol_violation",
    ].includes(value)
  ) {
    return value as SandboxFsWriteFailureType;
  }
  return undefined;
}

function coerceStatType(typeRaw?: string): "file" | "directory" | "other" {
  if (!typeRaw) {
    return "other";
  }
  const normalized = normalizeOptionalLowercaseString(typeRaw) ?? "";
  if (normalized.includes("directory")) {
    return "directory";
  }
  if (normalized.includes("file")) {
    return "file";
  }
  return "other";
}
