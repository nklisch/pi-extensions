# @nklisch/pi-astral-pocket

Astral Pocket helps an agent find its way around a repository and avoid repeating
expensive technical mistakes. It stores short Markdown learnings across Pi
sessions and activates only for `openai-codex/gpt-6-astra`.

## What belongs in memory

A learning is either:

- **Navigation:** a non-obvious place to start investigating a problem, with the
  relevant file, symbol, or evidence pointer.
- **Pitfall:** a concrete failure, its cause or diagnostic clue, and what avoids
  repeating the investigation.

For example, knowing that a nested model call needs explicitly resolved
credentials can save debugging an otherwise unexplained authentication failure.
A general description of the repository's architecture does not belong here.

User preferences, permissions, model choices, review instructions, and other
user decisions are not Pocket learnings. Those belong in user-maintained
`AGENTS.md` only when the user explicitly chooses to record them. Pocket does not
write that file. Delivery history and facts already explained by current
repository documentation also stay out of startup memory.

## What enters the prompt

Before an agent run, Pocket adds complete, source-linked learning cards from the
current repository. Each card identifies its kind, last note-update date, and
note file. That date does not mean the underlying fact was reverified.

Selection considers every eligible note, prioritizes deliberate agent-authored
notes over automatic extraction, and alternates navigation clues with pitfalls
within those groups. Newer notes come first within each kind. Selection is not
tailored to the current question.

The default card budget is 6,000 characters; cards that do not fit are omitted
rather than cut mid-sentence. The summary reports omitted material so the agent
can search when needed.

Subdirectories and linked Git worktrees share one repository identity. Foreign
repository notes and global notes are not injected. Older, unclassified notes
are not automatically promoted into learnings. Old aggregate digest files are
not read or recursively summarized.

Cards are investigation clues, not current engineering authority. Read current
code and foundations before relying on a remembered claim. A useful discovery
can become obsolete; replace or retire it rather than keeping two competing
current-looking descriptions.

## Saving and recalling

`pocket_note` saves a repository-scoped navigation or pitfall learning with a
short title and actionable body. Saving requires `kind`, `title`, and `body`;
`kind` is `navigation` or `pitfall`. An optional `evidence` pointer can name the
relevant file, symbol, test, or source. Keep one technical lesson per note.

To update an agent-authored note, supply its filename as `replace`. To retire a
note, call `pocket_note` with `action: "retire"` and `noteFile`. Saving a new note
with `supersedes: ["old-note.md"]` retires the old note after saving its
replacement. Retired notes leave startup and default recall immediately.

Retiring a generated note also excludes its source session from further
automatic extraction, including rebuilds. This prevents a model from reviving
the same obsolete claim under a different title. Other active learnings from
that session remain available; later useful discoveries can be saved manually.

`pocket_recall` searches active repository learnings by default. Search terms
are case-insensitive and must all match; there is no semantic search service.
Start with one focused lookup and expand only when the result helps.

Use `includeHistory: true` to include legacy, retired, or global notes. Use
`source: "sessions"` or `source: "both"` to search raw session transcripts.
`scope: "all"` adds other repositories. Historical results are labeled as
precedent, not current truth. The active
session is excluded from past-session searches. Cross-repository scope does not
implicitly opt into legacy or retired notes.

Returned text is an excerpt, not a model-generated summary. `full: true` requests
a larger excerpt, not the complete file. Recall returns at most 20 matches per
selected source.

## Automatic extraction

Distillation extracts a few narrowly useful technical learnings from an idle
session. It does not produce a general session summary or a repository digest.
The model is instructed to omit preferences, user decisions, delivery history,
documented facts, and unsupported conclusions. Structured output validates the
learning shape; it cannot guarantee perfect judgment about arbitrary prose.

By default, an activation-time pass considers changed Astra sessions from the
current repository that have been idle for at least six hours and were modified
within the last 30 days. It processes at most 16 sessions, oldest eligible first.
The active session is excluded. Changed sessions replace their generated notes;
an extraction with no useful learnings removes obsolete generated notes.

There is no daemon. Work runs on Astra activation or an explicit command.
Switching away from Astra, disabling Pocket, reloading, or shutting down cancels
the session-owned pass.

## Controls

```text
/pocket status
/pocket on
/pocket off
/pocket distiller on
/pocket distiller off
/pocket model openai-codex/gpt-6-astra
/pocket model reset
/pocket reasoning minimal
/pocket reasoning off|minimal|low|medium|high|xhigh|max
/pocket reasoning reset
/pocket distill
/pocket rebuild
```

`/pocket status` reports activation, model availability, requested/effective
reasoning, and the last pass outcome. `/pocket distill` processes eligible new or
changed sources. `/pocket rebuild` forces a bounded re-extraction pass, preserving
manual notes and retirements; it no longer rebuilds an aggregate digest. Both
require an active Astra session and an enabled distiller.

Configuration lives in `config.json`. All fields are optional:

```json
{
  "enabled": true,
  "distiller": {
    "enabled": true,
    "model": "openai-codex/gpt-6-astra",
    "reasoning": "minimal",
    "minIdleHours": 6,
    "maxSessionsPerPass": 16,
    "maxSessionAgeDays": 30
  }
}
```

The model uses the exact `provider/modelId` form. Authentication and headers are
resolved through Pi's model registry on every request. There is no silent
provider fallback. Malformed configuration falls back to defaults without
blocking note access.

## Storage and privacy

Storage lives under `~/.pi/agent/astral-pocket/`, or under
`$PI_CODING_AGENT_DIR/astral-pocket/` when set. `notes/` holds canonical Markdown;
`POCKET.md` is a rebuildable registry and `distilled.json` records extraction
progress. Legacy summary and digest files are unused. Upgrading does not delete
existing notes automatically.

Files are atomically replaced, and Pi's file mutation queue serializes writes
inside one process. Concurrent Pi processes can still duplicate extraction work
or publish competing derived registries; this is not cross-process locking.
Canonical notes remain accessible when a model request fails.

Session transcripts can contain prompts, tool arguments, and results. Extraction
sends a bounded transcript to the configured model provider and asks it to omit
secrets and personal data. Prompt instructions cannot guarantee redaction.
Explicit raw-session recall can also surface old preferences or sensitive text;
those transcripts are evidence, not automatically accepted learnings.

## Install

```sh
pi install npm:@nklisch/pi-enhanced
```

Astral Pocket is distributed inside Pi Enhanced rather than as a standalone npm
package. Update Pi Enhanced to receive Pocket changes, then reload Pi or start a
new session to activate the new extension code.
