# Activity Log

CodexPro keeps a bounded, sanitized activity/evidence ledger outside each project under the per-user activity directory. It is audit evidence, not an event-sourced execution engine.

## Recorded evidence

Records contain only an action, status, timestamp/sequence, optional duration, existing operation/check/process/Goal IDs, bounded workspace-relative paths, and a sanitized short summary. Each workspace has an independent monotonic sequence cursor.

`status` describes whether the CodexPro action itself completed (`ok`) or failed (`error`); it is not the domain result of a test suite. For check/verification actions, the sanitized summary distinguishes passed, failed, and not-run outcomes while the associated check/operation result remains the authoritative detailed evidence.

The read-only `activity_log` MCP tool accepts `after_sequence`, `kinds`, `statuses`, and a bounded `limit`. Reading the ledger is observational: `activity_log` is excluded from its own activity append path, so repeated reads do not advance the workspace sequence by themselves.

## Terminal live call feed

Interactive `codexpro start` sessions show a compact live activity panel. Press `a` to toggle it off/on; the monitor is enabled by default. Active calls are retained independently of the latest 10 completions, with the oldest active call shown first. Each row shows local start time, status, elapsed time, tool name, and a bounded safe argument preview. The panel refreshes running timers in place every second and fits the terminal dimensions; if space is limited, active calls take precedence and the header shows how many rows are hidden. Long file paths retain their suffix. Redirected or verbose console output uses a regular start/completion feed without timer spam or cursor escapes. Secret-like argument keys and values, prompts, source/content bodies, file contents, workspace IDs, and tool output are omitted or redacted. The feed is in-memory and not enabled by the launcher for headless or stdio-only sessions.

## Privacy and failure behavior

The ledger does not persist prompts, unrestricted source text, raw stdout/stderr, authentication values, full environment data, or arbitrary absolute paths. Storage is JSONL under `CODEXPRO_ACTIVITY_DIR`, with deterministic record/byte rotation. A truncated final line is ignored after a crash.

Ledger append failures are observability degradation only: they never fail or roll back an otherwise successful CodexPro operation. Existing telemetry remains the aggregate metrics source.
