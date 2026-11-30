# Current work

Updated 2026-11-30.

## Status

API and MCP troubleshooting logs are implemented on `feat/api-mcp-logging`, based on
`be825c6` from `origin/main`. The separate worktree is `/tmp/ai-run-coach-logging`.
See [runtime and operations](architecture.md#runtime-and-operations) for log fields and levels.

## Validation

- Frozen dependency install, Biome check, typecheck, lint, tests, and build passed.
- All 89 tests passed with localhost and subprocess access. Logging coverage includes serialized
  privacy checks, HTTP/RPC and HTTP/import request IDs, disconnects, cancellation, and failed writes.

## Next action

Review the pull request and merge it to trigger Release Please. No implementation blockers.
