import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import type { ActivationState } from "./activation.js";
import { resolveProjectIdentity } from "./scope.js";
import { searchAstraSessions } from "./sessions.js";
import {
  MAX_BODY_CHARS,
  MAX_EVIDENCE_CHARS,
  MAX_TITLE_CHARS,
  retireNote,
  searchPocket,
  writeNote,
} from "./store.js";

const INACTIVE_MESSAGE =
  "Pocket tools are only active in gpt-6-astra sessions with the pocket enabled (/pocket on).";
export const MAX_RECALL_LIMIT_PER_SOURCE = 20;
function normalizeRecallLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 10;
  return Math.min(MAX_RECALL_LIMIT_PER_SOURCE, Math.max(1, Math.trunc(value)));
}
export interface ToolDeps {
  state: ActivationState;
  root: string;
  sessionsDir: string;
  maxSessionAgeDays: () => number;
}
function textResult(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}
export function registerPocketTools(pi: ExtensionAPI, deps: ToolDeps): void {
  pi.registerTool({
    name: "pocket_note",
    label: "Pocket Note",
    description:
      "Save, replace or retire a current-repository navigation clue or hard-to-rediscover technical pitfall. Never save preferences, user policy, delivery history or facts already covered by current docs. New notes are project-only.",
    promptSnippet:
      "Save or retire a repository navigation clue or technical pitfall",
    promptGuidelines: [
      "Use pocket_note only for actionable repository navigation or verified technical pitfalls worth avoiding rediscovery; never preferences, policy, architecture/status summaries, ordinary docs facts or personal data.",
      "Retire obsolete notes; replace updates agent-authored notes in place, supersedes retires source notes when saving a new learning.",
    ],
    parameters: Type.Object({
      action: Type.Optional(
        Type.Union([Type.Literal("save"), Type.Literal("retire")], {
          description: "Default save. Retire needs noteFile only.",
        }),
      ),
      noteFile: Type.Optional(
        Type.String({
          description: "Canonical filename to retire (not a path)",
        }),
      ),
      kind: Type.Optional(
        Type.Union([Type.Literal("navigation"), Type.Literal("pitfall")], {
          description: "Required for save",
        }),
      ),
      title: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: MAX_TITLE_CHARS,
          description: "Required for save: descriptive technical title",
        }),
      ),
      body: Type.Optional(
        Type.String({
          minLength: 1,
          maxLength: MAX_BODY_CHARS,
          description:
            "Required for save: one complete actionable learning, not a status summary",
        }),
      ),
      evidence: Type.Optional(
        Type.String({
          maxLength: MAX_EVIDENCE_CHARS,
          description:
            "Optional source path, symbol, command or other evidence pointer",
        }),
      ),
      keywords: Type.Optional(
        Type.Array(Type.String({ maxLength: 64 }), { maxItems: 5 }),
      ),
      replace: Type.Optional(
        Type.String({
          description: "Existing agent-authored note filename to update",
        }),
      ),
      supersedes: Type.Optional(
        Type.Array(Type.String(), {
          maxItems: 10,
          description:
            "Current-repository note filenames to retire when saving this learning",
        }),
      ),
    }),
    async execute(_id, params, signal, _onUpdate, ctx) {
      if (!deps.state.active) throw new Error(INACTIVE_MESSAGE);
      const projectId = resolveProjectIdentity(ctx.cwd);
      return withFileMutationQueue(join(deps.root, "POCKET.md"), async () => {
        if (signal?.aborted || !deps.state.active)
          throw new Error("Pocket note cancelled");
        if (params.action === "retire") {
          if (!params.noteFile) throw new Error("Retire requires noteFile");
          retireNote(deps.root, params.noteFile, projectId);
          return textResult(
            `Retired notes/${params.noteFile}; excluded from startup and default recall. Retiring generated learning also prevents further automatic extraction of its source session.`,
          );
        }
        if (params.action !== undefined && params.action !== "save")
          throw new Error("Unknown note action");
        if (!params.kind || !params.title || !params.body)
          throw new Error("Save requires kind, title and body");
        if (params.noteFile)
          throw new Error(
            "Use replace to update a note, or action: retire with noteFile",
          );
        const fileName = writeNote(
          deps.root,
          {
            kind: params.kind,
            title: params.title,
            body: params.body,
            evidence: params.evidence,
            keywords: params.keywords,
            project: ctx.cwd,
            projectId,
          },
          new Date(),
          { replace: params.replace, supersedes: params.supersedes },
        );
        return textResult(`Learning saved: notes/${fileName}`);
      });
    },
  });
  pi.registerTool({
    name: "pocket_recall",
    label: "Pocket Recall",
    description:
      "Search active current-repository learning notes by default. source: sessions or both explicitly includes historical transcripts. includeHistory: true includes legacy/retired notes; scope: all searches other repositories but does not enable history. full: true returns larger excerpts, not full files.",
    promptSnippet:
      "Search repository learning or explicitly requested historical excerpts",
    promptGuidelines: [
      "Start with one focused recall when a concrete navigation or rediscovery problem makes it useful; expand only if results help. Recall is not mandatory for every repository task.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "Keywords to search for (all must match)",
      }),
      source: Type.Optional(
        Type.Union(
          [
            Type.Literal("pocket"),
            Type.Literal("sessions"),
            Type.Literal("both"),
          ],
          {
            description:
              "Default pocket. Sessions are historical precedent, not active learning.",
          },
        ),
      ),
      includeHistory: Type.Optional(
        Type.Boolean({
          description:
            "Include labeled legacy, unclassified, retired and global notes (default false)",
        }),
      ),
      full: Type.Optional(
        Type.Boolean({
          description: "Larger excerpts, not complete files (default false)",
        }),
      ),
      limit: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_RECALL_LIMIT_PER_SOURCE,
          description: "Max hits per source; default 10",
        }),
      ),
      scope: Type.Optional(
        Type.Union([Type.Literal("current"), Type.Literal("all")], {
          description:
            "Current repository by default; all adds foreign precedent, independently of includeHistory.",
        }),
      ),
    }),
    async execute(_id, params, signal, _onUpdate, ctx) {
      if (!deps.state.active) throw new Error(INACTIVE_MESSAGE);
      if (signal?.aborted) throw new Error("Pocket recall cancelled");
      const source = params.source ?? "pocket";
      const limit = normalizeRecallLimit(params.limit);
      const scope = params.scope ?? "current";
      const projectId = resolveProjectIdentity(ctx.cwd);
      const excludeSession = {
        id: ctx.sessionManager.getSessionId(),
        path: ctx.sessionManager.getSessionFile(),
      };
      const sections: string[] = [];
      if (source === "pocket" || source === "both") {
        const hits = searchPocket(
          deps.root,
          params.query,
          projectId,
          limit,
          params.full,
          scope,
          params.includeHistory,
          excludeSession,
        );
        sections.push(
          hits.length === 0
            ? "Pocket notes: no matches."
            : `Pocket notes (${hits.length}):\n${hits
                .map(
                  (hit) =>
                    `- ${hit.title} [notes/${hit.noteFile}] (${hit.project || "unknown"}) · ${hit.scope} · ${hit.date}${hit.historical ? " · historical precedent (not current authority)" : ""}${hit.retired ? " · retired" : ""}\n  ${hit.excerpt}`,
                )
                .join("\n")}`,
        );
      }
      if (source === "sessions" || source === "both") {
        const hits = await searchAstraSessions(deps.sessionsDir, params.query, {
          full: params.full,
          limit,
          maxAgeDays: deps.maxSessionAgeDays(),
          projectId,
          recallScope: scope,
          excludeSession,
        });
        if (signal?.aborted) throw new Error("Pocket recall cancelled");
        sections.push(
          hits.length === 0
            ? "Past astra sessions: no matches."
            : `Past astra sessions (${hits.length}) — historical precedent, not current authority:\n${hits
                .map(
                  (hit) =>
                    `- [${hit.kind}] ${hit.timestamp} (${hit.project}) · session ${hit.sessionId}\n  ${hit.excerpt}`,
                )
                .join("\n")}`,
        );
      }
      return textResult(sections.join("\n\n"));
    },
  });
}
