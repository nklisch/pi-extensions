import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG, type DistillerConfig } from "../src/config.js";
import {
  EXTRACTION_PROMPT,
  parseLearnings,
  runDistillerPass,
  selectDistillationCandidates,
} from "../src/distiller.js";
import { resolveProjectIdentity } from "../src/scope.js";
import { readScopedSummary, retireNote, writeNote } from "../src/store.js";

let root: string;
let sessionsDir: string;
const NOW = new Date("2026-09-04T12:00:00Z").getTime();
const PROJECT = "/repo/project";
const PROJECT_ID = resolveProjectIdentity(PROJECT);
const learning = {
  kind: "pitfall",
  title: "Inspect nested workspace resolution before changing source",
  body: "A nested registry copy can shadow the sibling workspace; inspect require.resolve and remove the stale install before diagnosing source changes.",
  evidence: "packages/host/node_modules",
};
const output = JSON.stringify({ learnings: [learning] });
const empty = JSON.stringify({ learnings: [] });
const config = (overrides: Partial<DistillerConfig> = {}) => ({
  ...DEFAULT_CONFIG.distiller,
  ...overrides,
});
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pocket-root-"));
  sessionsDir = mkdtempSync(join(tmpdir(), "pocket-session-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(sessionsDir, { recursive: true, force: true });
});
function session(id: string, cwd = PROJECT): string {
  const dir = join(sessionsDir, "project");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.jsonl`);
  const entries = [
    { type: "session", version: 3, id, cwd },
    {
      type: "message",
      message: {
        role: "user",
        content:
          "Find the nested workspace resolver error and diagnostic evidence. ".repeat(
            12,
          ),
      },
    },
    {
      type: "message",
      message: {
        role: "assistant",
        provider: "openai-codex",
        model: "gpt-6-astra",
        content: [
          { type: "text", text: "Final verified technical correction." },
        ],
      },
    },
  ];
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n"));
  utimesSync(
    path,
    new Date(NOW - 24 * 3_600_000),
    new Date(NOW - 24 * 3_600_000),
  );
  return path;
}
function revise(path: string): void {
  writeFileSync(
    path,
    `${readFileSync(path, "utf8")}\n${JSON.stringify({ type: "message", message: { role: "user", content: "A later correction invalidates the earlier diagnostic." } })}`,
  );
  utimesSync(
    path,
    new Date(NOW - 12 * 3_600_000),
    new Date(NOW - 12 * 3_600_000),
  );
}
function deps(callModel = vi.fn(async () => output)) {
  return { callModel, log: vi.fn(), now: () => NOW };
}

describe("structured repository learning extraction", () => {
  it("requires descriptive technical JSON and explicitly excludes preferences, policy and status", () => {
    expect(parseLearnings(output)[0]).toEqual(learning);
    expect(parseLearnings(empty)).toEqual([]);
    expect(() => parseLearnings("- a broad decision bullet")).toThrow();
    expect(() =>
      parseLearnings(
        JSON.stringify({ learnings: [{ ...learning, kind: "preference" }] }),
      ),
    ).toThrow("kind");
    expect(() =>
      parseLearnings(
        JSON.stringify({
          learnings: [{ ...learning, body: "The maintainer prefers model X." }],
        }),
      ),
    ).toThrow("preferences");
    expect(() =>
      parseLearnings(JSON.stringify({ learnings: Array(4).fill(learning) })),
    ).toThrow("at most 3");
    expect(() =>
      parseLearnings(
        JSON.stringify({ learnings: [{ ...learning, status: "done" }] }),
      ),
    ).toThrow("fields");
    for (const exclusion of [
      "user preferences",
      "user decisions/policy",
      "delivery history",
      "architecture/subsystem summaries",
      "ordinary documented repository facts",
    ])
      expect(EXTRACTION_PROMPT).toContain(exclusion);
  });

  it("filters foreign and current sessions by id or path before bounded selection", async () => {
    const activePath = session("active");
    session("past");
    session("foreign", "/foreign");
    const byId = await selectDistillationCandidates(
      sessionsDir,
      config(),
      { sessions: {} },
      NOW,
      PROJECT_ID,
      { id: "active" },
    );
    expect(byId.map((item) => item.id)).toEqual(["past"]);
    const byPath = await selectDistillationCandidates(
      sessionsDir,
      config(),
      { sessions: {} },
      NOW,
      PROJECT_ID,
      { path: activePath },
    );
    expect(byPath.map((item) => item.id)).toEqual(["past"]);
    const client = deps();
    await runDistillerPass(
      root,
      sessionsDir,
      config(),
      { ...client, excludeSession: { id: "active", path: activePath } },
      PROJECT_ID,
    );
    expect(client.callModel).toHaveBeenCalledTimes(1);
  });

  it("re-extracts old policy fingerprints, stores useful titles and makes no aggregate model calls", async () => {
    session("old");
    const [candidate] = await selectDistillationCandidates(
      sessionsDir,
      config(),
      { sessions: {} },
      NOW,
      PROJECT_ID,
    );
    writeFileSync(
      join(root, "distilled.json"),
      JSON.stringify({
        sessions: {
          old: {
            revision: candidate.key,
            processedAt: "old",
            extractionPolicy: "broad-memory-0",
          },
        },
        digestFingerprints: { global: "old" },
      }),
    );
    const client = deps();
    const result = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      client,
      PROJECT_ID,
    );
    expect(result.processed).toBe(1);
    expect(client.callModel).toHaveBeenCalledTimes(1);
    expect(readScopedSummary(root, PROJECT_ID)).toContain(learning.title);
    expect(readScopedSummary(root, PROJECT_ID)).not.toContain(
      "Distilled session",
    );
    const state = JSON.parse(
      readFileSync(join(root, "distilled.json"), "utf8"),
    );
    expect(state.sessions.old.extractionPolicy).toBe("repository-learning-1");
    expect(state.digestFingerprints).toBeUndefined();
    expect(existsSync(join(root, "digests"))).toBe(false);
    await runDistillerPass(root, sessionsDir, config(), client, PROJECT_ID);
    expect(client.callModel).toHaveBeenCalledTimes(1);
  });

  it("replaces generated revisions, removes empty extraction, and preserves manual notes", async () => {
    const path = session("source");
    const manual = writeNote(root, {
      kind: "navigation",
      title: "Hidden resolver entry point",
      body: "Search resolveEntry in the compatibility directory.",
      project: PROJECT,
      projectId: PROJECT_ID,
    });
    await runDistillerPass(root, sessionsDir, config(), deps(), PROJECT_ID);
    const first = readdirSync(join(root, "notes")).filter(
      (file) => file !== manual,
    );
    revise(path);
    const result = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      deps(vi.fn(async () => empty)),
      PROJECT_ID,
    );
    expect(result.processed).toBe(1);
    expect(first).toHaveLength(1);
    expect(readdirSync(join(root, "notes"))).toEqual([manual]);
    expect(readScopedSummary(root, PROJECT_ID)).not.toContain(learning.title);
  });

  it("rebuild re-extracts unchanged sessions but retirement excludes the entire source despite paraphrasing", async () => {
    const path = session("source");
    await runDistillerPass(root, sessionsDir, config(), deps(), PROJECT_ID);
    const rebuild = deps();
    await runDistillerPass(
      root,
      sessionsDir,
      config(),
      { ...rebuild, forceExtraction: true },
      PROJECT_ID,
    );
    expect(rebuild.callModel).toHaveBeenCalledTimes(1);
    const file = readdirSync(join(root, "notes"))[0];
    retireNote(root, file, PROJECT_ID);
    revise(path);
    const paraphrase = deps(
      vi.fn(async () =>
        JSON.stringify({
          learnings: [{ ...learning, title: "Completely different title" }],
        }),
      ),
    );
    await runDistillerPass(
      root,
      sessionsDir,
      config(),
      { ...paraphrase, forceExtraction: true },
      PROJECT_ID,
    );
    expect(paraphrase.callModel).not.toHaveBeenCalled();
    expect(readScopedSummary(root, PROJECT_ID)).not.toContain(learning.title);
  });

  it("does not commit malformed, failed or source-changed extraction and retries later", async () => {
    const path = session("source");
    const invalid = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      deps(vi.fn(async () => "not JSON")),
      PROJECT_ID,
    );
    expect(invalid.errors).toHaveLength(1);
    expect(existsSync(join(root, "distilled.json"))).toBe(false);
    const failing = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      deps(
        vi.fn(async () => {
          throw new Error("provider failed");
        }),
      ),
      PROJECT_ID,
    );
    expect(failing.errors[0]).toContain("provider failed");
    const changed = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      deps(
        vi.fn(async () => {
          revise(path);
          return output;
        }),
      ),
      PROJECT_ID,
    );
    expect(changed.errors[0]).toContain("source changed");
    expect(existsSync(join(root, "distilled.json"))).toBe(false);
    expect(
      (await runDistillerPass(root, sessionsDir, config(), deps(), PROJECT_ID))
        .processed,
    ).toBe(1);
  });

  it("contains disabled, unavailable and cancelled passes without late writes", async () => {
    session("source");
    const client = deps();
    expect(
      (
        await runDistillerPass(
          root,
          sessionsDir,
          config({ enabled: false }),
          client,
          PROJECT_ID,
        )
      ).skippedReason,
    ).toBe("distiller disabled");
    expect(
      (
        await runDistillerPass(
          root,
          sessionsDir,
          config(),
          { ...client, callModel: null },
          PROJECT_ID,
        )
      ).skippedReason,
    ).toBe("no distiller model");
    const abort = new AbortController();
    const result = await runDistillerPass(
      root,
      sessionsDir,
      config(),
      {
        ...client,
        signal: abort.signal,
        callModel: async () => {
          abort.abort();
          return output;
        },
      },
      PROJECT_ID,
    );
    expect(result.status).toBe("cancelled");
    expect(readdirSync(join(root, "notes"))).toHaveLength(0);
    expect(existsSync(join(root, "distilled.json"))).toBe(false);
  });
});
