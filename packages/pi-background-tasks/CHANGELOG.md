# Changelog

## v0.1.8 — 2026-09-08

### Fixed

- Skip asynchronous wake-up instructions when background and monitor are inactive, including blocking-only subagent sessions. Parent job execution is unchanged.

## v0.1.7 — 2026-08-23

### Fixed

- Contain stale session contexts, rejected wake and persistence calls, process callbacks, and monitor failures inside each job. Session replacement now cancels owned work before Pi revokes reporting access, and diagnostics remain available through job output when the session is still active.
