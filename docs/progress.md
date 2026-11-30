# Current work

## Status

The single-file coaching plan replaces versioned plans and the coaching journal. The coach edits
`training.md` directly and uses profile pages for durable athlete context. MCP transport logging
reports a safe error code for wiki revision conflicts.

## Validation

Frozen install, Biome check, typecheck, lint, tests and build passed on the PR branch. MCP tests
cover plan replacement, stopping the schedule, stale writes, and profile isolation.

## Next action

Review the pull request. Follow the [coaching storage guide](coaching-storage.md) to carry an
accepted schedule forward during upgrade if needed.
