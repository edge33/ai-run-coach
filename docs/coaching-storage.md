# Coaching storage

The MCP coach keeps one current plan at `WIKI_PATH/training.md`. Include the current block's
objective, dated workouts, temporary constraints and next review date. Keep short, attributed
notes when they explain the schedule. Durable context lives in the existing `background`,
`goals`, `availability`, `zones`, `preferences` and `limitations` wiki pages. Garmin measurements
remain in SQLite. Use recorded workouts or attributed athlete reports to establish completion.

The coach saves a clearly requested new plan, replacement or edit in the same turn. It presents
proposals beyond that request in chat and saves them after the athlete agrees. The saved Markdown
is the current plan. To stop planning, edit the file to show that there are no upcoming sessions.

- `read_training_document` returns `markdown` and `revision`. Both are null before the first save.
- `save_training_document` takes the complete `markdown` and the last observed revision as
  `expected_revision` (null for a first save). It returns the saved revision. If the same
  Markdown is already present, it returns the current revision without writing.

The document limit is 20,000 UTF-16 code units. Writes use the wiki lock and atomically replace
the file. On a revision conflict, reread and merge with the current content before saving.
These tools never contact Garmin. MCP HTTP also limits the complete JSON request to 64 KiB.
If an escaped Unicode request exceeds that limit, send UTF-8 JSON or shorten the plan.

Profile pages have a 600,000-byte read limit. Profile writes can exceed that limit, so a large
page may become unreadable after a successful save.

## Upgrading from versioned plans

If you have an accepted plan to carry forward, ask the coach to read it through the old hub before
upgrading. It can find the accepted reference with `list_training_plans` and read that version
with `read_training_plan`. Keep the schedule in your private coaching conversation.

Install the updated [running coach skill](../coaching/skills/running-coach/SKILL.md) alongside
the updated hub. The coach can then save the carried-forward schedule with
`save_training_document` if the new file is empty. Older plan and journal files stay on disk and
existing profile tools continue to work. Keep the entire wiki private and out of Git and image layers.
