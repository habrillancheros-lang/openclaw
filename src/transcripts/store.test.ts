import fs from "node:fs";
import path from "node:path";
// Tests TranscriptsStore stream cleanup, transcript reading, and SQLite storage.
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createReadStreamMock = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) =>
      createReadStreamMock(...args) ?? actual.createReadStream(...args),
  };
});
import { listOpenFileDescriptorsForPath } from "../../src/infra/open-file-descriptors.test-support.js";
import { cleanupTempDirs, makeTempDir } from "../../test/helpers/temp-dir.js";
import { OPENCLAW_STATE_SCHEMA_SQL } from "../state/openclaw-state-schema.generated.js";
import type { TranscriptSessionDescriptor } from "./provider-types.js";
import { TranscriptsStore } from "./store.js";

const tempRoots: string[] = [];

function makeSession(
  overrides: Partial<TranscriptSessionDescriptor> = {},
): TranscriptSessionDescriptor {
  return {
    sessionId: "test-session-1",
    source: { providerId: "test-provider" },
    startedAt: "2026-07-02T10:00:00.000Z",
    ...overrides,
  };
}

function makeSqliteStore(): { store: TranscriptsStore; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec(OPENCLAW_STATE_SCHEMA_SQL);
  const store = new TranscriptsStore("/unused/root", db);
  return { store, db };
}

// ── File-based tests (existing) ──────────────────────────────────

describe("TranscriptsStore.readUtterancesFromSessionDir (file)", () => {
  afterEach(() => {
    cleanupTempDirs(tempRoots);
  });

  it("returns an empty array when transcript.jsonl is missing", () => {
    const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
    const store = new TranscriptsStore(tmpDir);
    const sessionDir = path.join(tmpDir, "2026-07-01", "missing");
    fs.mkdirSync(sessionDir, { recursive: true });

    const result = store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 10 });

    return expect(result).resolves.toEqual([]);
  });

  it("reads utterances from transcript.jsonl", () => {
    const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
    const store = new TranscriptsStore(tmpDir);
    const sessionDir = path.join(tmpDir, "2026-07-01", "session-1");
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, "transcript.jsonl"),
      [
        JSON.stringify({ text: "hello", sessionId: "session-1" }),
        JSON.stringify({ text: "world", sessionId: "session-1" }),
      ].join("\n") + "\n",
    );

    const result = store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 10 });

    return expect(result).resolves.toEqual([
      expect.objectContaining({ text: "hello" }),
      expect.objectContaining({ text: "world" }),
    ]);
  });

  it("keeps only the tail when utterances exceed maxUtterances", () => {
    const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
    const store = new TranscriptsStore(tmpDir);
    const sessionDir = path.join(tmpDir, "2026-07-01", "session-1");
    fs.mkdirSync(sessionDir, { recursive: true });
    const lines = Array.from({ length: 5 }, (_, i) =>
      JSON.stringify({ text: `line-${i}`, sessionId: "session-1" }),
    );
    fs.writeFileSync(path.join(sessionDir, "transcript.jsonl"), lines.join("\n") + "\n");

    const result = store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 2 });

    return expect(result).resolves.toEqual([
      expect.objectContaining({ text: "line-3" }),
      expect.objectContaining({ text: "line-4" }),
    ]);
  });

  it.runIf(process.platform === "linux")(
    "does not leak file descriptors when JSON.parse throws",
    async () => {
      const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
      const store = new TranscriptsStore(tmpDir);
      const sessionDir = path.join(tmpDir, "2026-07-01", "session-1");
      fs.mkdirSync(sessionDir, { recursive: true });
      const transcriptPath = path.join(sessionDir, "transcript.jsonl");
      fs.writeFileSync(transcriptPath, "not valid json\n");

      const fdsBefore = listOpenFileDescriptorsForPath(sessionDir);
      await expect(
        store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 10 }),
      ).rejects.toThrow();
      const fdsAfter = listOpenFileDescriptorsForPath(sessionDir);

      const leaked = fdsAfter.filter((p) => !fdsBefore.includes(p));
      expect(leaked).toHaveLength(0);
    },
  );

  it.runIf(process.platform === "linux")(
    "does not leak file descriptors in the happy path",
    async () => {
      const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
      const store = new TranscriptsStore(tmpDir);
      const sessionDir = path.join(tmpDir, "2026-07-01", "session-1");
      fs.mkdirSync(sessionDir, { recursive: true });
      const transcriptPath = path.join(sessionDir, "transcript.jsonl");
      fs.writeFileSync(
        transcriptPath,
        JSON.stringify({ text: "hello", sessionId: "session-1" }) + "\n",
      );

      const fdsBefore = listOpenFileDescriptorsForPath(sessionDir);
      await store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 10 });
      const fdsAfter = listOpenFileDescriptorsForPath(sessionDir);

      const leaked = fdsAfter.filter((p) => !fdsBefore.includes(p));
      expect(leaked).toHaveLength(0);
    },
  );

  it("rejects non-ENOENT read stream errors", async () => {
    const tmpDir = makeTempDir(tempRoots, "openclaw-transcript-test-");
    const store = new TranscriptsStore(tmpDir);
    const sessionDir = path.join(tmpDir, "2026-07-01", "session-1");
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, "transcript.jsonl"), "");

    createReadStreamMock.mockImplementation(() => {
      const stream = new PassThrough();
      setTimeout(() => {
        stream.write(JSON.stringify({ text: "hello", sessionId: "session-1" }) + "\n");
        stream.destroy(new Error("read failed"));
      }, 10);
      return stream;
    });

    await expect(
      store.readUtterancesFromSessionDir(sessionDir, { maxUtterances: 10 }),
    ).rejects.toThrow("read failed");
  });
});

// ── SQLite tests ─────────────────────────────────────────────────

describe("TranscriptsStore (SQLite)", () => {
  let store: TranscriptsStore;
  let db: DatabaseSync;

  beforeEach(() => {
    const created = makeSqliteStore();
    store = created.store;
    db = created.db;
  });

  describe("writeSession + readSession", () => {
    it("persists and retrieves session metadata", async () => {
      const session = makeSession({ title: "Standup" });
      await store.writeSession(session);

      const result = await store.readSession(session.sessionId);
      expect(result).toBeDefined();
      expect(result?.sessionId).toBe(session.sessionId);
      expect(result?.title).toBe("Standup");
      expect(result?.source.providerId).toBe("test-provider");
    });

    it("returns undefined for unknown sessionId", async () => {
      const result = await store.readSession("nonexistent");
      expect(result).toBeUndefined();
    });

    it("updates existing session on second write", async () => {
      const session = makeSession({ title: "First" });
      await store.writeSession(session);
      await store.writeSession({ ...session, title: "Second" });

      const result = await store.readSession(session.sessionId);
      expect(result?.title).toBe("Second");
    });

    it("round-trips full source locator fields", async () => {
      const session = makeSession({
        title: "Locator Test",
        source: {
          providerId: "discord",
          accountId: "acct-1",
          guildId: "guild-2",
          channelId: "chan-3",
          meetingUrl: "https://meet.example.com/abc",
          threadTs: "12345.678",
          fileId: "file-xyz",
        },
      });
      await store.writeSession(session);

      const result = await store.readSession(session.sessionId);
      expect(result?.source.providerId).toBe("discord");
      expect(result?.source.accountId).toBe("acct-1");
      expect(result?.source.guildId).toBe("guild-2");
      expect(result?.source.channelId).toBe("chan-3");
      expect(result?.source.meetingUrl).toBe("https://meet.example.com/abc");
      expect(result?.source.threadTs).toBe("12345.678");
      expect(result?.source.fileId).toBe("file-xyz");
    });
  });

  describe("readSessionEntry", () => {
    it("returns session and a computed sessionDir", async () => {
      const session = makeSession({ sessionId: "sess-dir-test" });
      await store.writeSession(session);

      const entry = await store.readSessionEntry("sess-dir-test");
      expect(entry).toBeDefined();
      expect(entry?.session.sessionId).toBe("sess-dir-test");
      expect(entry?.sessionDir).toBeTruthy();
      expect(entry?.sessionDir).toContain("sess-dir-test");
    });

    it("returns undefined for unknown sessionId", async () => {
      const entry = await store.readSessionEntry("nope");
      expect(entry).toBeUndefined();
    });
  });

  describe("appendUtteranceForSession + readUtterancesForSession", () => {
    it("appends and reads utterances", async () => {
      const session = makeSession();
      await store.writeSession(session);
      await store.appendUtteranceForSession(session, {
        text: "Hello world",
        speaker: { label: "Alice" },
        final: true,
      });
      await store.appendUtteranceForSession(session, {
        text: "Nice to meet you",
        speaker: { label: "Bob" },
        final: true,
      });

      const utterances = await store.readUtterancesForSession(session);
      expect(utterances).toHaveLength(2);
      expect(utterances[0]?.text).toBe("Hello world");
      expect(utterances[0]?.speaker?.label).toBe("Alice");
      expect(utterances[1]?.text).toBe("Nice to meet you");
      expect(utterances[1]?.speaker?.label).toBe("Bob");
    });

    it("respects maxUtterances tail mode", async () => {
      const session = makeSession();
      await store.writeSession(session);
      for (let i = 0; i < 10; i++) {
        await store.appendUtteranceForSession(session, {
          text: `line-${i}`,
          final: true,
        });
      }

      const tail = await store.readUtterancesForSession(session, { maxUtterances: 3 });
      expect(tail).toHaveLength(3);
      expect(tail[0]?.text).toBe("line-7");
      expect(tail[2]?.text).toBe("line-9");
    });

    it("returns empty array for session with no utterances", async () => {
      const session = makeSession();
      await store.writeSession(session);

      const utterances = await store.readUtterancesForSession(session);
      expect(utterances).toEqual([]);
    });
  });

  describe("updateStopped", () => {
    it("sets stoppedAt on a session", async () => {
      const session = makeSession();
      await store.writeSession(session);
      await store.updateStopped(session.sessionId, "2026-07-02T11:00:00.000Z");

      const result = await store.readSession(session.sessionId);
      expect(result?.stoppedAt).toBe("2026-07-02T11:00:00.000Z");
    });

    it("is a no-op for unknown sessionId", async () => {
      await expect(
        store.updateStopped("nonexistent", "2026-07-02T11:00:00.000Z"),
      ).resolves.toBeUndefined();
    });

    it("supports date-qualified selectors", async () => {
      const session = makeSession({ sessionId: "dup-id", startedAt: "2026-07-02T10:00:00.000Z" });
      await store.writeSession(session);
      await store.updateStopped("2026-07-02/dup-id", "2026-07-02T11:00:00.000Z");

      const result = await store.readSession("dup-id");
      expect(result?.stoppedAt).toBe("2026-07-02T11:00:00.000Z");
    });

    it("updates only the most recent session with duplicate ids", async () => {
      await store.writeSession(makeSession({ sessionId: "dup-id", startedAt: "2026-07-01T10:00:00.000Z" }));
      await store.writeSession(makeSession({ sessionId: "dup-id", startedAt: "2026-07-02T10:00:00.000Z" }));
      await store.updateStopped("dup-id", "2026-07-02T11:00:00.000Z");

      const result = await store.readSession("dup-id");
      expect(result?.startedAt).toBe("2026-07-02T10:00:00.000Z");
      expect(result?.stoppedAt).toBe("2026-07-02T11:00:00.000Z");
    });
  });

  describe("writeSummaryToDir", () => {
    it("reads utterances from a dated directory path in SQLite mode", async () => {
      const session = makeSession({ sessionId: "dated-read" });
      await store.writeSession(session);
      await store.appendUtteranceForSession(session, { text: "hello", final: true });
      await store.appendUtteranceForSession(session, { text: "world", final: true });

      const sessionDir = store.sessionDir(session);
      const utterances = await store.readUtterancesFromSessionDir(sessionDir);
      expect(utterances).toHaveLength(2);
      expect(utterances[0]?.text).toBe("hello");
    });

    it("writes summary.json and summary.md to filesystem", async () => {
      const tmpDir = makeTempDir(tempRoots, "openclaw-summary-");
      const fileStore = new TranscriptsStore(tmpDir, db);
      const session = makeSession({ sessionId: "summary-test" });
      await fileStore.writeSession(session);

      const summary = {
        sessionId: "summary-test",
        title: "Test Summary",
        generatedAt: "2026-07-02T12:00:00.000Z",
        overview: "An overview.",
        transcript: [],
        decisions: [],
        actionItems: [],
        risks: [],
        utteranceCount: 0,
      };
      const mdPath = await fileStore.writeSummaryToDir(summary, tmpDir);

      // JSON written to disk
      const jsonPath = path.join(tmpDir, "summary.json");
      expect(fs.existsSync(jsonPath)).toBe(true);
      const jsonContent = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
      expect(jsonContent.title).toBe("Test Summary");

      // Markdown written to disk
      expect(fs.existsSync(mdPath)).toBe(true);
      const mdContent = fs.readFileSync(mdPath, "utf8");
      expect(mdContent).toContain("# Test Summary");

      cleanupTempDirs(tempRoots);
    });
  });
});
