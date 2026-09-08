# Blocking child execution patch release

Date: 2026-09-08

## Versions

- `@nklisch/pi-subagents`: `18.2.0-nklisch.2`
- `@nklisch/pi-background-tasks`: `0.1.8`
- `@nklisch/pi-plugins`: `0.8.5`
- `@nklisch/pi-enhanced`: `0.5.1`

## Delivered outcome

`subagents-blocking-child-tools`: child sessions no longer receive background,
monitor, or jobs. Both child prompt modes require blocking command calls and
result inspection before finishing. The background extension does not append
wake-up guidance when its launch tools are inactive. Late tool registration
cannot restore the excluded tools.

Parent background jobs, ordinary inherited extension tools, and parent
joined/detached subagent delivery remain unchanged. Plugin Host pins and bundles
the patched subagent runtime; Pi Enhanced bundles the patched Plugin Host and
background extension. No user configuration or stored-session migration is
required. Newly created children use the corrected behavior after updating Pi's
installed packages and reloading the extensions.

## Verification

Regression tests reproduced the prior tool and instruction behavior. Focused
checks, the real Pi SDK registration/reactivation test, all 39 background-task
tests, and the implementation's full `npm run check` passed. Integrated review
has no unresolved findings. Foundation documents and the knowledge index are
reconciled. No additional Workbench release gates are configured.

The versioned release `npm run check` passed, including consumer bundles and
package inspection. Trusted publication is pending.
Only this outcome belongs to this patch release; unrelated completion records
remain outside its scope.
