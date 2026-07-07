import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import { readRegularFileSync } from "../infra/regular-file.js";

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];
// Ignore files are line-oriented pattern lists; a few MiB is generous headroom
// for monorepos while preventing a malicious or runaway file from OOMing the
// workspace scanner.
const IGNORE_FILE_MAX_BYTES = 4 * 1024 * 1024;

export type IgnoreMatcher = ReturnType<typeof ignore>;

export function toPosixPath(pathValue: string): string {
  return pathValue.split(sep).join("/");
}

/** Adds nested ignore-file rules to a matcher using paths relative to the scan root. */
export function addIgnoreRules(ig: IgnoreMatcher, dir: string, rootDir: string): void {
  const relativeDir = relative(rootDir, dir);
  const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";

  for (const filename of IGNORE_FILE_NAMES) {
    const ignorePath = join(dir, filename);
    if (!existsSync(ignorePath)) {
      continue;
    }
    const content = readIgnoreFileContent(ignorePath);
    if (content === null) {
      continue;
    }
    const patterns = content
      .split(/\r?\n/)
      .map((line) => prefixIgnorePattern(line, prefix))
      .filter((line): line is string => Boolean(line));
    if (patterns.length > 0) {
      ig.add(patterns);
    }
  }
}

function readIgnoreFileContent(ignorePath: string): string | null {
  try {
    const { buffer } = readRegularFileSync({
      filePath: ignorePath,
      maxBytes: IGNORE_FILE_MAX_BYTES,
    });
    return buffer.toString("utf-8");
  } catch {
    // readRegularFileSync rejects symlinks. Preserve the legacy behavior of
    // following symlinks for ignore files by resolving the target and reading
    // it with the same bounded regular-file helper.
    let linkTarget: string | undefined;
    try {
      const stat = lstatSync(ignorePath);
      if (stat.isSymbolicLink()) {
        linkTarget = resolve(join(ignorePath, ".."), readlinkSync(ignorePath));
      }
    } catch {
      return null;
    }
    if (!linkTarget) {
      return null;
    }
    try {
      const { buffer } = readRegularFileSync({
        filePath: linkTarget,
        maxBytes: IGNORE_FILE_MAX_BYTES,
      });
      return buffer.toString("utf-8");
    } catch {
      return null;
    }
  }
}

function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) {
    return null;
  }

  let pattern = line;
  let negated = false;

  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }

  if (pattern.startsWith("/")) {
    pattern = pattern.slice(1);
  }

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}
