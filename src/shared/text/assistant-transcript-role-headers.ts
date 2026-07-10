// Helpers for keeping assistant-authored transcript-looking role headers inert.
import { findCodeRegions, isInsideCode } from "./code-regions.js";

const TRANSCRIPT_ROLE_HEADER_QUICK_RE =
  /(?:\b(?:user|assistant|system|developer)\s*\[[^\]\r\n]{1,160}\]|<\s*(?:user|assistant|system|developer)\b[^>\r\n]{0,160}>|\[[^\]\r\n]{4,160}\]\s*(?:user|assistant|system|developer)\s*[:：])/i;
const TRANSCRIPT_ROLE_HEADER_ROLE_RE = /\b(user|assistant|system|developer)\b/i;

type AssistantTranscriptRoleHeaderKind =
  | "role_timestamp_bracket"
  | "timestamp_role_colon"
  | "angle_role_header";

export interface AssistantTranscriptRoleHeaderDetection {
  kind: AssistantTranscriptRoleHeaderKind;
  role?: string;
}

interface AssistantTranscriptRoleHeaderMatch extends AssistantTranscriptRoleHeaderDetection {
  header: string;
  headerStart: number;
  headerEnd: number;
}

const TRANSCRIPT_ROLE_HEADER_PATTERNS: Array<{
  kind: AssistantTranscriptRoleHeaderKind;
  re: RegExp;
}> = [
  {
    kind: "role_timestamp_bracket",
    re: /^([ \t]*(?:>\s*)*)((?:user|assistant|system|developer)\s*\[[^\]\r\n]{1,160}\])(?=\s|$|[:：])/i,
  },
  {
    kind: "timestamp_role_colon",
    re: /^([ \t]*(?:>\s*)*)(\[[^\]\r\n]{4,160}\]\s*(?:user|assistant|system|developer)\s*[:：])(?=\s|$)/i,
  },
  {
    kind: "angle_role_header",
    re: /^([ \t]*(?:>\s*)*)(<\s*(?:user|assistant|system|developer)\b[^>\r\n]{0,160}>)(?=\s|$)/i,
  },
];

function findAssistantTranscriptRoleHeaderAtLineStart(
  line: string,
): AssistantTranscriptRoleHeaderMatch | null {
  for (const pattern of TRANSCRIPT_ROLE_HEADER_PATTERNS) {
    const match = pattern.re.exec(line);
    if (!match?.[2]) {
      continue;
    }
    const prefix = match[1] ?? "";
    const header = match[2];
    const role = TRANSCRIPT_ROLE_HEADER_ROLE_RE.exec(header)?.[1]?.toLowerCase();
    return {
      kind: pattern.kind,
      role,
      header,
      headerStart: prefix.length,
      headerEnd: prefix.length + header.length,
    };
  }
  return null;
}

function isAssistantTranscriptRoleHeaderMatchInCode(
  lineStart: number,
  match: AssistantTranscriptRoleHeaderMatch,
  codeRegions: ReturnType<typeof findCodeRegions>,
): boolean {
  return (
    isInsideCode(lineStart + match.headerStart, codeRegions) ||
    isInsideCode(lineStart + Math.max(match.headerEnd - 1, match.headerStart), codeRegions)
  );
}

export function detectAssistantTranscriptRoleHeaderText(
  text: string,
): AssistantTranscriptRoleHeaderDetection | null {
  if (!TRANSCRIPT_ROLE_HEADER_QUICK_RE.test(text)) {
    return null;
  }

  const codeRegions = findCodeRegions(text);
  let cursor = 0;
  while (cursor < text.length) {
    const nextLf = text.indexOf("\n", cursor);
    const lineEnd = nextLf === -1 ? text.length : nextLf;
    const line = text.slice(cursor, lineEnd);
    const match = findAssistantTranscriptRoleHeaderAtLineStart(line);
    if (match && !isAssistantTranscriptRoleHeaderMatchInCode(cursor, match, codeRegions)) {
      return { kind: match.kind, ...(match.role ? { role: match.role } : {}) };
    }
    cursor = nextLf === -1 ? text.length : nextLf + 1;
  }

  return null;
}

function wrapMarkdownInlineCode(text: string): string {
  const longestBacktickRun = Math.max(
    0,
    ...Array.from(text.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(longestBacktickRun + 1);
  if (text.startsWith("`") || text.endsWith("`")) {
    return `${fence} ${text} ${fence}`;
  }
  return `${fence}${text}${fence}`;
}

export function escapeAssistantTranscriptRoleHeaders(text: string): string {
  if (!TRANSCRIPT_ROLE_HEADER_QUICK_RE.test(text)) {
    return text;
  }

  const codeRegions = findCodeRegions(text);
  let changed = false;
  let cursor = 0;
  let output = "";
  while (cursor < text.length) {
    const nextLf = text.indexOf("\n", cursor);
    const lineEnd = nextLf === -1 ? text.length : nextLf;
    const newlineEnd = nextLf === -1 ? text.length : nextLf + 1;
    const line = text.slice(cursor, lineEnd);
    const newline = text.slice(lineEnd, newlineEnd);
    const match = findAssistantTranscriptRoleHeaderAtLineStart(line);

    if (match && !isAssistantTranscriptRoleHeaderMatchInCode(cursor, match, codeRegions)) {
      changed = true;
      output += `${line.slice(0, match.headerStart)}${wrapMarkdownInlineCode(match.header)}${line.slice(match.headerEnd)}${newline}`;
    } else {
      output += `${line}${newline}`;
    }
    cursor = newlineEnd;
  }

  return changed ? output : text;
}
