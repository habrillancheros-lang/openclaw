/**
 * Strip lightweight markdown formatting from text while preserving readable
 * plain-text structure for TTS and channel fallbacks.
 */
export function stripMarkdown(text: string): string {
  let result = text;

  // Strip fenced code block markers (``` and ~~~ fences with optional info
  // string) but keep the content inside, matching how Telegram's API strips
  // HTML tags from code blocks and returns only the visible text.
  // Info strings may contain non-word characters (e.g. "c++", "c#", ".tsx").
  // Both opening and closing fences must be at line start (with optional
  // leading whitespace) so that inline ```literal``` text is not stripped.
  result = result.replace(/(?<=^|\n)[ \t]*```[^\n]*\n([\s\S]*?)\n[ \t]*```/g, "$1");
  result = result.replace(/(?<=^|\n)[ \t]*~~~[^\n]*\n([\s\S]*?)\n[ \t]*~~~/g, "$1");

  result = result.replace(/\*\*(.+?)\*\*/g, "$1");
  result = result.replace(/__(.+?)__/g, "$1");

  result = result.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, "$1");
  result = result.replace(/(?<![\p{L}\p{N}])_(?!_)(.+?)(?<!_)_(?![\p{L}\p{N}])/gu, "$1");

  result = result.replace(/~~(.+?)~~/g, "$1");
  result = result.replace(/^#{1,6}\s+(.+)$/gm, "$1");
  result = result.replace(/^>\s?(.*)$/gm, "$1");
  result = result.replace(/^[-*_]{3,}$/gm, "");
  result = result.replace(/`([^`]+)`/g, "$1");
  result = result.replace(/\n{3,}/g, "\n\n");

  return result.trim();
}
