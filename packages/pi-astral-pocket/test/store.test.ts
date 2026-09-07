import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureLayout,
  EXTRACTION_POLICY_VERSION,
  generatedNoteFile,
  readScopedSummary,
  replaceGeneratedNotes,
  retiredSessionIds,
  retireNote,
  searchPocket,
  writeNote,
  type NoteInput,
} from "../src/store.js";

let root: string;
const PROJECT = "/repo";
const input = (overrides: Partial<NoteInput> = {}): NoteInput => ({
  kind: "pitfall",
  title: "Find the registry shadow copy",
  body: "When the workspace resolves stale code, inspect nested node_modules before changing source.",
  project: PROJECT,
  projectId: PROJECT,
  ...overrides,
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pocket-store-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function legacy(file: string, body: string, metadata = ""): void {
  ensureLayout(root);
  writeFileSync(
    join(root, "notes", file),
    `---\nproject: ${PROJECT}\nproject_id: ${PROJECT}\nscope: project\n${metadata}---\n\n# Legacy fluid description\n\n${body}\n`,
  );
}
const source = {
  sessionId: "session",
  sourcePath: "/sessions/session.jsonl",
  sourceUpdatedAt: "2026-09-01T00:00:00Z",
  sourceSize: 123,
  sourceRevision: "1:123",
};

describe("canonical learning store", () => {
  it("writes versioned project-only learning and registry, never aggregate summaries", () => {
    const file = writeNote(
      root,
      input({ evidence: "packages/example/src/loader.ts: resolveModule" }),
    );
    const text = readFileSync(join(root, "notes", file), "utf8");
    expect(text).toContain("learning_version: 1");
    expect(text).toContain("kind: pitfall");
    expect(text).toContain("scope: project");
    expect(readFileSync(join(root, "POCKET.md"), "utf8")).toContain(file);
    expect(existsSync(join(root, "SUMMARY.md"))).toBe(false);
    expect(existsSync(join(root, "digests"))).toBe(false);
    expect(() =>
      writeNote(root, { ...input(), scope: "global" } as unknown as NoteInput),
    ).toThrow("project-only");
  });

  it("keeps legacy fluid reference-only descriptions out even beside newer eligible learning", () => {
    legacy(
      "fluid.md",
      "Fluid is reference-only; do not use it in live delivery.",
    );
    writeNote(
      root,
      input({
        title: "Locate fluid fixture parsing",
        kind: "navigation",
        body: "The tricky fixture parser lives in src/fixtures/parse.ts; search parseFixture rather than fluid.",
      }),
    );
    const summary = readScopedSummary(root, PROJECT);
    expect(summary).toContain("Locate fluid fixture parsing");
    expect(summary).not.toContain("reference-only");
    expect(searchPocket(root, "fluid", PROJECT, 10)).toHaveLength(1);
    expect(searchPocket(root, "fluid", PROJECT, 10, false, "all")).toHaveLength(
      1,
    );
    const history = searchPocket(
      root,
      "reference-only",
      PROJECT,
      10,
      false,
      "current",
      true,
    );
    expect(history[0]).toMatchObject({
      historical: true,
      noteFile: "fluid.md",
    });
  });

  it("filters legacy generated, global, foreign and unsupported kinds before the result limit", () => {
    writeNote(root, input({ title: "Current signal", body: "needle active" }));
    writeNote(
      root,
      input({
        title: "Foreign signal",
        body: "needle foreign",
        project: "/foreign",
        projectId: "/foreign",
      }),
    );
    legacy("global.md", "needle global", "scope: global\n");
    // Replace scope rather than relying on duplicate frontmatter interpretation.
    const globalPath = join(root, "notes", "global.md");
    writeFileSync(
      globalPath,
      readFileSync(globalPath, "utf8").replace("scope: project\n", ""),
    );
    legacy(
      "old-extraction.md",
      "needle old extraction",
      "learning_version: 1\nkind: pitfall\nsource: distilled\n",
    );
    legacy(
      "preference.md",
      "needle preference",
      "learning_version: 1\nkind: preference\n",
    );
    expect(searchPocket(root, "needle", PROJECT, 1)[0]?.title).toBe(
      "Current signal",
    );
    expect(
      searchPocket(root, "needle", PROJECT, 10, false, "all"),
    ).toHaveLength(2);
    expect(
      searchPocket(root, "needle", PROJECT, 10, false, "current", true),
    ).toHaveLength(4);
    const summary = readScopedSummary(root, PROJECT);
    expect(summary).not.toContain("foreign");
    expect(summary).not.toContain("old extraction");
    expect(summary).not.toContain("preference");
  });

  it("enforces whole-card input limits and rejects obvious preference payloads", () => {
    expect(() => writeNote(root, input({ body: "x".repeat(1601) }))).toThrow(
      "body",
    );
    expect(() => writeNote(root, input({ title: "x".repeat(161) }))).toThrow(
      "title",
    );
    expect(() =>
      writeNote(root, input({ title: "bad\nkind: preference" })),
    ).toThrow("single line");
    expect(() =>
      writeNote(root, input({ body: "The user prefers concise responses." })),
    ).toThrow("preferences");
    expect(() =>
      writeNote(root, {
        ...input(),
        kind: "preference",
      } as unknown as NoteInput),
    ).toThrow("kind");
  });

  it("renders only complete source-linked cards, skips oversized cards, and considers older manual notes beyond 200 inputs", () => {
    ensureLayout(root);
    for (let i = 0; i < 205; i++) {
      legacy(
        `auto-${i}.md`,
        "x".repeat(1500),
        `learning_version: 1\nkind: pitfall\nsource: distilled\nextraction_policy: ${EXTRACTION_POLICY_VERSION}\nupdated: 2030-01-01T00:00:00Z\n`,
      );
    }
    const old = writeNote(
      root,
      input({
        title: "Old but useful navigation",
        kind: "navigation",
        body: "Search hiddenEntry in src/entry.ts for the actual route.",
      }),
      new Date("2020-01-01"),
    );
    const summary = readScopedSummary(root, PROJECT, 600);
    expect(summary.length).toBeLessThanOrEqual(600);
    expect(summary).toContain("2020-01-01 · navigation");
    expect(summary).toContain(`[source](notes/${old})`);
    expect(summary).toContain("actual route.");
    expect(summary).toContain("205 active learning(s) skipped");
    expect(summary).not.toContain("xxx");
    expect(readScopedSummary(root, PROJECT).length).toBeLessThanOrEqual(6000);
    expect(readScopedSummary(root, PROJECT, 10)).toBe("");
  });

  it("updates manual notes, retires superseded learning, and forbids mutation path escapes or foreign updates", () => {
    const first = writeNote(root, input());
    const updated = writeNote(
      root,
      input({ body: "Revised technical clue." }),
      undefined,
      { replace: first },
    );
    expect(updated).toBe(first);
    const next = writeNote(
      root,
      input({ title: "Replacement technical clue" }),
      undefined,
      { supersedes: [first] },
    );
    expect(readScopedSummary(root, PROJECT)).not.toContain(
      "Revised technical clue.",
    );
    expect(searchPocket(root, "Revised", PROJECT, 10)).toHaveLength(0);
    expect(
      searchPocket(root, "Revised", PROJECT, 10, false, "current", true)[0]
        ?.retired,
    ).toBe(true);
    expect(() => retireNote(root, "../config.md", PROJECT)).toThrow("filename");
    expect(() => retireNote(root, next, "/foreign")).toThrow(
      "current repository",
    );
    expect(() =>
      writeNote(root, input(), undefined, { replace: "../escape.md" }),
    ).toThrow("filename");
  });

  it("replaces a stable generated set, preserves manual notes, and never resurrects a retired source under paraphrased titles", () => {
    const manual = writeNote(root, input());
    const first = replaceGeneratedNotes(
      root,
      [input({ title: "Generated clue" }), input({ title: "Surviving clue" })],
      source,
    );
    expect(first[0]).toBe(generatedNoteFile(source.sessionId, 0));
    expect(readFileSync(join(root, "notes", first[0]), "utf8")).toContain(
      `extraction_policy: ${EXTRACTION_POLICY_VERSION}`,
    );
    const revision = replaceGeneratedNotes(
      root,
      [input({ title: "Generated clue", body: "Updated diagnostic." })],
      { ...source, sourceRevision: "2:124" },
    );
    expect(revision[0]).toBe(first[0]);
    expect(existsSync(join(root, "notes", first[1]))).toBe(false);
    expect(existsSync(join(root, "notes", manual))).toBe(true);
    retireNote(root, revision[0], PROJECT);
    replaceGeneratedNotes(
      root,
      [
        input({
          title: "Entirely paraphrased diagnostic",
          body: "A new phrasing of the old fact.",
        }),
      ],
      source,
    );
    expect(retiredSessionIds(root).has(source.sessionId)).toBe(true);
    expect(readScopedSummary(root, PROJECT)).not.toContain("paraphrased");
    expect(readScopedSummary(root, PROJECT)).not.toContain(
      "Updated diagnostic",
    );
    expect(() =>
      writeNote(root, input(), undefined, { replace: revision[0] }),
    ).toThrow("generated");
  });

  it("excludes learning sourced from the current session in recall including explicit history", () => {
    replaceGeneratedNotes(
      root,
      [input({ body: "current-session needle" })],
      source,
    );
    for (const exclude of [
      { id: source.sessionId },
      { path: source.sourcePath },
    ]) {
      expect(
        searchPocket(root, "needle", PROJECT, 10, false, "all", true, exclude),
      ).toHaveLength(0);
    }
    expect(searchPocket(root, "needle", PROJECT, 10)).toHaveLength(1);
  });

  it("searches complete content but returns honestly bounded excerpts", () => {
    writeNote(
      root,
      input({
        title: "Long diagnostic clue",
        body: `begin ${"x".repeat(1400)} needle end`,
      }),
    );
    const short = searchPocket(root, "needle", PROJECT, 10)[0];
    const larger = searchPocket(root, "needle", PROJECT, 10, true)[0];
    expect(short.excerpt).toContain("needle");
    expect(larger.excerpt.length).toBeGreaterThan(short.excerpt.length);
    expect(searchPocket(root, "needle absent", PROJECT, 10)).toHaveLength(0);
  });
});
