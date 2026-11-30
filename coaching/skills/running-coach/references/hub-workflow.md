# Running Data Hub workflow

Use discovered tool schemas as the live contract. This guide captures coaching-specific choices
and failure handling; it is not a replacement for schema validation. Use MCP for athlete storage
rather than editing Markdown/YAML, querying SQLite or reading credentials directly.

## Read the relevant evidence

| Need                                     | Tools and interpretation                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| Local date, freshness, imported coverage | `get_data_status`; inspect actual coverage and sync outcome, not just latest sync time |
| Current schedule and dated constraints   | `read_training_document`                                                               |
| Durable athlete context                  | `get_athlete_context` to discover facts, then `read_wiki_page` for relevant values     |
| Training totals and trends               | `summarize_runs` over explicit, comparable windows; cite dates and measured counts     |
| Daily recovery context                   | `get_health_data` for sequence; `summarize_health` for a metric's count/min/max/mean   |
| A particular workout                     | `get_run`; use `get_run_samples` only when the question requires recorded samples      |

Follow pagination when reading recorded data. Check the saved plan dates before prescribing a
continuation. Use dates on temporary limitations and availability exceptions to decide whether
they apply to the planning window.

Wellness fields are `resting_hr_bpm`, `hrv_ms`, `sleep_duration_s` and `weight_kg`. Unknown is null;
measured zero remains zero, and absent dates are not filled. Resting HR can contain a Garmin
minimum-HR fallback that cannot be identified per row. HRV is average overnight HRV, not a Garmin
weekly baseline. Sleep duration excludes naps; sleep stages, sleep score, stress and readiness
scores are not available. Ask the athlete for subjective quality and recovery instead of claiming
to have those measurements.

Run distances are metres, durations seconds, speed metres/second, HR beats/minute and cadence total
steps/minute. Elapsed, timer and moving times are distinct; moving time has no fallback. Recorded
laps and classified splits can overlap: never add their totals together. Samples retain gaps and
warnings; there is no smoothing or resampling. Avoid interpreting absent samples as a flat signal.
If sample `synced_at` changes between pages, restart that pagination.

## Update the current plan

Read the training document before editing it. Keep the current block's objective, dated schedule,
temporary constraints and next review date in the document. Include short, dated notes only when
they explain the schedule. Attribute athlete reports and coach interpretations and cite activity
IDs where relevant.

Save a clearly requested creation, replacement or edit in the same turn. For example, “Build and
save a two-week plan” authorizes creating the file if it is empty, and “Replace my current plan with
a three-day schedule” authorizes replacing it. “Move my long run to Sunday” authorizes that edit.
Ask a focused question when a missing detail affects what you can save. Present proposals beyond
the request in chat and save them after the athlete agrees. If the athlete asks to stop the plan,
remove the upcoming workouts and note that there are no scheduled sessions.

Call `save_training_document` with the full updated Markdown and the top-level `revision` from
the read as `expected_revision`. The first save passes null. Use the returned revision for another
edit to the same Markdown. A save conflict means reread and merge the intended edit into the
latest document. If changes overlap and the intended result is unclear, ask the athlete to resolve
the overlap. If the result of a save is uncertain, reread and check whether the edit is present.

Report what was saved. If the write fails, tell the athlete what remains unsaved.

## Update the athlete profile

Use the existing wiki pages for background, long-term goals, recurring availability, training
zones, preferences and ongoing limitations. Read the target page for its revision and page through
the relevant facts before writing. Store explicit facts with `record_athlete_fact` and cite the
athlete's statement. Use `propose_wiki_change` for inferences and `confirm_wiki_change` only after
the athlete approves the proposal, including a conflict returned by `record_athlete_fact`. Respect
any request to keep information out of storage.
