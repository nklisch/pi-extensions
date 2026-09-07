import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveProjectIdentity } from "./scope.js";
import { isExcludedSession, type SessionExclusion } from "./sessions.js";

export const LEARNING_VERSION = 1;
export const EXTRACTION_POLICY_VERSION = "repository-learning-1";
export const MAX_TITLE_CHARS = 160;
export const MAX_BODY_CHARS = 1_600;
export const MAX_EVIDENCE_CHARS = 500;
export type LearningKind = "navigation" | "pitfall";
export type NoteScope = "project" | "global";
export interface NoteInput {
  kind: LearningKind;
  title: string;
  body: string;
  evidence?: string;
  keywords?: string[];
  project: string;
  projectId?: string;
  scope?: "project";
  source?: "agent" | "distilled";
}
export interface GeneratedSource {
  sessionId: string;
  sourcePath: string;
  sourceUpdatedAt: string;
  sourceSize: number;
  sourceRevision: string;
}
interface StoredNote {
  fileName: string;
  title: string;
  text: string;
  body: string;
  project: string;
  projectId: string;
  scope: NoteScope | "unknown";
  source: string;
  created: string;
  updated: string;
  kind: string;
  version: string;
  retired: boolean;
  evidence: string;
  policy: string;
  sessionId: string;
  sourcePath: string;
}
export function defaultAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}
export function pocketRoot(agentDir = defaultAgentDir()): string {
  return join(agentDir, "astral-pocket");
}
export function notesDir(root: string): string {
  return join(root, "notes");
}
function atomicWrite(path: string, contents: string): void {
  const temporary = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, contents, "utf8");
  renameSync(temporary, path);
}
export function ensureLayout(root: string): void {
  mkdirSync(notesDir(root), { recursive: true });
  if (!existsSync(join(root, "POCKET.md"))) rebuildDerivedStore(root);
}
function field(text: string, name: string): string {
  const frontmatter =
    text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
  return (
    frontmatter.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1]?.trim() ?? ""
  );
}
function readStoredNotes(root: string): StoredNote[] {
  if (!existsSync(notesDir(root))) return [];
  const notes: StoredNote[] = [];
  for (const fileName of readdirSync(notesDir(root)).filter((name) =>
    name.endsWith(".md"),
  )) {
    try {
      const text = readFileSync(join(notesDir(root), fileName), "utf8");
      const content = text
        .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
        .trim();
      const project = field(text, "project");
      const declaredScope = field(text, "scope");
      const scope =
        declaredScope === "global"
          ? "global"
          : declaredScope === "project" ||
              (!declaredScope && project && project !== "unknown")
            ? "project"
            : "unknown";
      notes.push({
        fileName,
        text,
        title: content.match(/^# (.+)$/m)?.[1] ?? fileName,
        body: content.replace(/^# .+\r?\n+/, "").trim(),
        project,
        projectId:
          field(text, "project_id") ||
          (scope === "project" && project
            ? resolveProjectIdentity(project)
            : ""),
        scope,
        source: field(text, "source") || "legacy",
        created: field(text, "created"),
        updated: field(text, "updated") || field(text, "created"),
        kind: field(text, "kind"),
        version: field(text, "learning_version"),
        retired: field(text, "retired") === "true",
        evidence: field(text, "evidence"),
        policy: field(text, "extraction_policy"),
        sessionId: field(text, "session_id"),
        sourcePath: field(text, "source_path"),
      });
    } catch {
      /* One unreadable note must not hide the remaining canonical files. */
    }
  }
  return notes.sort(
    (a, b) =>
      b.updated.localeCompare(a.updated) ||
      a.fileName.localeCompare(b.fileName),
  );
}

/** A narrow rejection of obvious preference text, not a semantic classifier.
 * The explicit contract and extraction prompt carry the broader exclusions. */
function clearPreference(text: string): boolean {
  return /\b(?:user|maintainer|author)\s+(?:explicitly\s+)?(?:prefers?|wants?|likes?)\b|\buser preferences?\b|\bprefer (?:concise|terse|verbose)\b/i.test(
    text,
  );
}
export function validateLearning(
  input: Pick<NoteInput, "kind" | "title" | "body" | "evidence" | "keywords">,
): void {
  if (input.kind !== "navigation" && input.kind !== "pitfall")
    throw new Error(
      "Learning kind must be navigation or pitfall, never preferences or policy",
    );
  for (const [label, value, cap] of [
    ["title", input.title, MAX_TITLE_CHARS],
    ["body", input.body, MAX_BODY_CHARS],
  ] as const) {
    if (typeof value !== "string" || !value.trim() || value.length > cap)
      throw new Error(`${label} must contain 1-${cap} characters`);
  }
  if (/[\r\n]/.test(input.title))
    throw new Error("Title must be a single line");
  if (
    input.evidence !== undefined &&
    (typeof input.evidence !== "string" ||
      input.evidence.length > MAX_EVIDENCE_CHARS ||
      /[\r\n]/.test(input.evidence))
  )
    throw new Error(
      "Evidence must be a single-line pointer of at most 500 characters",
    );
  if (
    input.keywords &&
    (input.keywords.length > 5 ||
      input.keywords.some(
        (v) => typeof v !== "string" || v.length > 64 || /[\r\n]/.test(v),
      ))
  )
    throw new Error(
      "Use at most 5 single-line keywords of at most 64 characters",
    );
  if (clearPreference(`${input.title}\n${input.body}`))
    throw new Error(
      "Pocket stores repository navigation and pitfalls, not user preferences",
    );
}
function eligible(note: StoredNote): boolean {
  if (
    note.retired ||
    note.scope !== "project" ||
    !note.projectId ||
    note.version !== String(LEARNING_VERSION)
  )
    return false;
  if (note.source === "distilled" && note.policy !== EXTRACTION_POLICY_VERSION)
    return false;
  try {
    validateLearning({ ...note, kind: note.kind as LearningKind });
    return true;
  } catch {
    return false;
  }
}
function noteMarkdown(
  input: NoteInput,
  metadata: string[],
  created: string,
  updated: string,
): string {
  return [
    "---",
    `learning_version: ${LEARNING_VERSION}`,
    `kind: ${input.kind}`,
    "retired: false",
    `created: ${created}`,
    `updated: ${updated}`,
    `project: ${input.project}`,
    `project_id: ${input.projectId ?? resolveProjectIdentity(input.project)}`,
    "scope: project",
    `keywords: [${(input.keywords ?? []).join(", ")}]`,
    `source: ${input.source ?? "agent"}`,
    ...(input.evidence ? [`evidence: ${input.evidence}`] : []),
    ...metadata,
    "---",
    "",
    `# ${input.title.trim()}`,
    "",
    input.body.trim(),
    "",
  ].join("\n");
}
function validateNote(input: NoteInput): void {
  validateLearning(input);
  if (input.scope !== undefined && input.scope !== "project")
    throw new Error("New notes are project-only");
  if (
    !input.project ||
    /[\r\n]/.test(input.project) ||
    /[\r\n]/.test(input.projectId ?? "")
  )
    throw new Error("A single-line repository identity is required");
}
/** Mutations accept canonical filenames, never arbitrary paths supplied by a tool. */
function ownedNote(
  root: string,
  fileName: string,
  projectId: string,
): StoredNote {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.md$/.test(fileName))
    throw new Error("Use a note filename, not a path");
  const note = readStoredNotes(root).find((n) => n.fileName === fileName);
  if (!note || note.scope !== "project" || note.projectId !== projectId)
    throw new Error("Note does not belong to the current repository");
  return note;
}
export function retireNote(
  root: string,
  fileName: string,
  projectId: string,
  now = new Date(),
): void {
  const note = ownedNote(root, fileName, projectId);
  const frontmatter = note.text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!frontmatter) throw new Error("Note has no editable metadata");
  const metadata = frontmatter[1]
    .split(/\r?\n/)
    .filter((line) => !/^(retired|updated): /.test(line));
  const text = [
    "---",
    "retired: true",
    `updated: ${now.toISOString()}`,
    ...metadata,
    "---",
    note.text.slice(frontmatter[0].length),
  ].join("\n");
  atomicWrite(join(notesDir(root), fileName), text);
  rebuildDerivedStore(root);
}
export interface NoteMutation {
  replace?: string;
  supersedes?: string[];
}
/** Call inside the POCKET.md mutation queue. Manual replacement never edits session-owned files. */
export function writeNote(
  root: string,
  input: NoteInput,
  now = new Date(),
  mutation: NoteMutation = {},
): string {
  validateNote(input);
  ensureLayout(root);
  const projectId = input.projectId ?? resolveProjectIdentity(input.project);
  const previous = mutation.replace
    ? ownedNote(root, mutation.replace, projectId)
    : undefined;
  if (previous?.source === "distilled")
    throw new Error(
      "Retire generated notes or supersede them with a manual note instead",
    );
  for (const file of mutation.supersedes ?? [])
    ownedNote(root, file, projectId);
  const slug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48);
  const fileName =
    previous?.fileName ??
    `${now.toISOString().replace(/[:.]/g, "-")}-${slug}-${Math.random().toString(16).slice(2, 8)}.md`;
  atomicWrite(
    join(notesDir(root), fileName),
    noteMarkdown(
      { ...input, source: "agent" },
      [],
      previous?.created || now.toISOString(),
      now.toISOString(),
    ),
  );
  for (const file of mutation.supersedes ?? [])
    if (file !== fileName) retireNote(root, file, projectId, now);
  rebuildDerivedStore(root);
  return fileName;
}
export function generatedNoteFile(sessionId: string, index?: number): string {
  const identity = createHash("sha256")
    .update(sessionId)
    .digest("hex")
    .slice(0, 24);
  return `session-${identity}${index === undefined ? "" : `-${index + 1}`}.md`;
}
/** Replace the bounded set owned by this session; retain retirement tombstones so
 * re-extraction cannot resurrect a learning deliberately removed by the agent. */
export function replaceGeneratedNotes(
  root: string,
  inputs: NoteInput[],
  source: GeneratedSource,
  now = new Date(),
): string[] {
  inputs.forEach(validateNote);
  ensureLayout(root);
  const previous = readStoredNotes(root).filter(
    (n) => n.source === "distilled" && n.sessionId === source.sessionId,
  );
  if (previous.some((note) => note.retired))
    return previous
      .filter((note) => !note.retired)
      .map((note) => note.fileName);
  const files: string[] = [];
  inputs.forEach((input, index) => {
    const fileName = generatedNoteFile(source.sessionId, index);
    const old = previous.find((n) => n.fileName === fileName);
    atomicWrite(
      join(notesDir(root), fileName),
      noteMarkdown(
        { ...input, source: "distilled" },
        [
          `extraction_policy: ${EXTRACTION_POLICY_VERSION}`,
          `session_id: ${source.sessionId}`,
          `source_path: ${source.sourcePath}`,
          `source_updated_at: ${source.sourceUpdatedAt}`,
          `source_size: ${source.sourceSize}`,
          `source_revision: ${source.sourceRevision}`,
        ],
        old?.created || now.toISOString(),
        now.toISOString(),
      ),
    );
    files.push(fileName);
  });
  for (const note of previous)
    if (!note.retired && !files.includes(note.fileName))
      rmSync(join(notesDir(root), note.fileName));
  // Only retire a legacy generated file when its provenance confirms ownership;
  // a matching filename alone must never delete a manually authored note.
  const legacyFile = generatedNoteFile(source.sessionId);
  const legacy = readStoredNotes(root).find(
    (note) => note.fileName === legacyFile,
  );
  if (legacy?.source === "distilled" && !legacy.retired)
    rmSync(join(notesDir(root), legacyFile));
  rebuildDerivedStore(root);
  return files;
}
function registryLine(note: StoredNote): string {
  return `- [${note.title}](notes/${note.fileName}) — ${note.scope} — ${note.retired ? "retired" : eligible(note) ? note.kind : "historical/unclassified"} — ${note.updated || note.created}`;
}
export function rebuildDerivedStore(root: string): void {
  atomicWrite(
    join(root, "POCKET.md"),
    [
      "# Astral Pocket Registry",
      "",
      "Derived from canonical notes; historical entries are not active learning.",
      "",
      ...readStoredNotes(root).map(registryLine),
      "",
    ].join("\n"),
  );
}
export function countNotes(root: string): number {
  return readStoredNotes(root).length;
}
/** Source-level exclusion deliberately trades later automatic discoveries for
 * predictable retirement: a model can paraphrase both a title and its body. */
export function retiredSessionIds(
  root: string,
  projectId?: string,
): Set<string> {
  return new Set(
    readStoredNotes(root)
      .filter(
        (n) =>
          n.retired &&
          n.source === "distilled" &&
          n.sessionId &&
          (projectId === undefined || n.projectId === projectId),
      )
      .map((n) => n.sessionId),
  );
}
function card(note: StoredNote): string {
  return [
    `### ${note.title}`,
    `${(note.updated || note.created).slice(0, 10)} · ${note.kind} · [source](notes/${note.fileName})`,
    note.body,
    ...(note.evidence ? [`Evidence: ${note.evidence}`] : []),
  ].join("\n");
}
/** Deterministic complete cards. Consider every eligible source; manual learning
 * wins over automatic extraction, with kind interleaving to retain navigation. */
export function readScopedSummary(
  root: string,
  projectId: string,
  capChars = 6_000,
): string {
  const notes = readStoredNotes(root).filter(
    (n) => eligible(n) && n.projectId === projectId,
  );
  const ranked = notes.sort(
    (a, b) =>
      Number(a.source === "distilled") - Number(b.source === "distilled") ||
      b.updated.localeCompare(a.updated) ||
      a.fileName.localeCompare(b.fileName),
  );
  const ordered: StoredNote[] = [];
  for (const automatic of [false, true]) {
    const navigation = ranked.filter(
      (n) =>
        (n.source === "distilled") === automatic && n.kind === "navigation",
    );
    const pitfalls = ranked.filter(
      (n) => (n.source === "distilled") === automatic && n.kind === "pitfall",
    );
    for (let i = 0; i < Math.max(navigation.length, pitfalls.length); i++) {
      if (navigation[i]) ordered.push(navigation[i]);
      if (pitfalls[i]) ordered.push(pitfalls[i]);
    }
  }
  const heading = "# Current repository learning\n\n";
  const footer = (skipped: number) =>
    `\n\n${skipped} active learning(s) skipped. Use pocket_recall for relevant source excerpts.`;
  if (heading.length + footer(notes.length).length > capChars) return "";
  let text = heading;
  let included = 0;
  for (const note of ordered) {
    const addition = `${included ? "\n\n" : ""}${card(note)}`;
    if (
      text.length + addition.length + footer(notes.length).length <=
      capChars
    ) {
      text += addition;
      included++;
    }
  }
  return text + footer(notes.length - included);
}
export interface PocketSearchHit {
  noteFile: string;
  title: string;
  excerpt: string;
  project: string;
  projectId: string;
  source: string;
  scope: NoteScope | "unknown";
  date: string;
  historical: boolean;
  retired: boolean;
}
export function searchPocket(
  root: string,
  query: string,
  currentProject: string | undefined,
  limit: number,
  full = false,
  recallScope: "current" | "all" = "current",
  includeHistory = false,
  excludeSession?: SessionExclusion,
): PocketSearchHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const cap = full ? 4_000 : 320;
  return readStoredNotes(root)
    .filter(
      (n) =>
        !isExcludedSession(
          { id: n.sessionId, path: n.sourcePath },
          excludeSession,
        ),
    )
    .filter((n) => includeHistory || eligible(n))
    .filter(
      (n) =>
        recallScope === "all" ||
        n.projectId === currentProject ||
        (includeHistory && n.scope === "global"),
    )
    .filter((n) => terms.every((term) => n.text.toLowerCase().includes(term)))
    .sort(
      (a, b) =>
        Number(b.projectId === currentProject) -
          Number(a.projectId === currentProject) ||
        b.updated.localeCompare(a.updated) ||
        a.fileName.localeCompare(b.fileName),
    )
    .slice(0, Math.max(1, limit))
    .map((n) => {
      const matches = terms
        .map((term) => n.body.toLowerCase().indexOf(term))
        .filter((at) => at >= 0);
      const start = Math.max(
        0,
        (matches.length ? Math.min(...matches) : 0) - Math.floor(cap / 4),
      );
      return {
        noteFile: n.fileName,
        title: n.title,
        excerpt: `${start ? "…" : ""}${n.body.slice(start, start + cap)}${start + cap < n.body.length ? "…" : ""}`,
        project: n.project,
        projectId: n.projectId,
        scope: n.scope,
        source: n.source,
        date: n.updated || n.created,
        historical: !eligible(n) || n.projectId !== currentProject,
        retired: n.retired,
      };
    });
}
