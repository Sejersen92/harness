# Harness metadata v1: the event stream and the routing log

The Harness writes two metadata outputs. Scripts and hooks write them; a model never does. They are the only contract between the Harness and anything that reads it, PU included.

| Output | File (in the repository's home; in the old layout, under `metadata.dir`, default `.harness/`) | One line per | De-duplicate on | Schema |
|---|---|---|---|---|
| **Harness Events v1** | `events/YYYY-MM-DD.jsonl` (UTC date) | event | `event_id` | [`schema/harness.events.v1.json`](../schema/harness.events.v1.json) |
| **Routing log v1** | `routing-log/YYYY-MM.jsonl` | completed task (per revision) | `task_id` + highest `revision` | [`schema/routing-log.v1.json`](../schema/routing-log.v1.json) |

The JSON Schemas are authoritative; this page summarises them. `npm test` validates every example on this page against them.

Both outputs are designed to be **safe to ship off the machine**. They carry identifiers, scores, counts, hashes and outcomes. They never carry source code, diffs, prompts, model output, file contents or commit messages. File paths appear only as counts, and repository remotes only as SHA-256 hashes. The one exception is the optional `rubric.justifications` (short reasons that may name a module), which `metadata.include_justifications: false` turns off.

## Writing

- **Only `harness-emit` writes events.** Hooks and scripts call it, and the orchestrator calls it through Bash: `harness-emit task.scored --task PLAN-7.2 --data '{…}'`.
- **Atomic lines.** Each event is one line under 4 KB, appended with `O_APPEND`, so parallel subagents never interleave partial lines.
- **Order.** Lines are in write order, which can differ slightly from `ts` order across parallel agents. Readers sort by `ts`, then `event_id`.
- **Retention.** Files older than `metadata.retention_days` (one key, C10; default 30) are deleted by `harness-emit` on its first write each day.
- **Failure never blocks work, but is never silent (C12).** If a write fails, `harness-emit` logs to stderr, adds one to `.harness/emit-failures` and exits 0. `/harness:doctor` reports the count, and a routing-log record built without an event it expected is marked `complete: false` with `missing_events`. A record is one attempt at its task: the events after the task's previous `task.completed` (0.12.0). One still too long for a 4 KB line is trimmed, keeping every run's id, and says so in `trimmed`.
- **`mode: off` writes nothing.** So `mode` in a line is always `observe` or `route`.
- **`harness-tasklog` writes the routing log** when `task.completed` is emitted. It assembles the record from that task's events, its `PLAN.md` section and git. A reopened task that completes again gets a new line with `revision` + 1.

## The envelope

Every event has the same envelope; type-specific fields live under `data`.

| Field | Required | Notes |
|---|---|---|
| `schema` | yes | Always `harness.events/v1` |
| `event_id` | yes | A 26-character ULID: unique and time-sortable |
| `ts` | yes | RFC 3339, UTC (`…Z`) |
| `type` | yes | One of the catalogue below; unknown types are allowed (see versioning) |
| `producer` | yes | `{ "name": "harness", "version": "<plugin semver>" }` |
| `repo` | yes | `{ "name", "remote_sha256" }`: the remote URL hashed, never stored |
| `mode` | yes | `observe` or `route` |
| `session_id` | yes | Claude Code session id, from hook input |
| `config_sha256` | yes | SHA-256 of the `routing.yaml` in effect (C9). Covers `routing.yaml` only. Prompts and skills are versioned by `producer.version` (C16), so compare like with like on both. |
| `prompt_id` | no | Claude Code prompt id, for joining with transcripts or OpenTelemetry |
| `agent_id`, `agent_type` | no | Set when a subagent is the source; required on `subagent.*` |
| `plan_id`, `task_id` | no | `PLAN-7`, `PLAN-7.2`; required where the event is about a plan or task |
| `data` | yes | Type-specific payload; may be `{}` |

## Event catalogue

| Type | Written by | When | `data` |
|---|---|---|---|
| `plan.intake` | orchestrator | One round of the intake gate (H4) | `round`, `ambiguity` (0-2), `max_ambiguity`, `questions`, `settled`, `review?` (only when the person overruled the gate: `verdict` `overruled`, `by` `human`, `reason`) |
| `plan.created` | orchestrator | A plan is written or rewritten | `task_count`, `revision`, `groups[{group, task_ids}]`; in SERIES mode also `series` (`SERIES-n`) and `series_position` (0.14.0) |
| `task.scored` | orchestrator | A task gets rubric scores | `scores{ambiguity, blast, coupling, novelty, reversibility, verification}`, `total`, `score_band`, `overrides[]`, `tier_planned`, `review?` (H4: `agreed`, or `overruled` with `reason` and the orchestrator's `original` scores; absent when not reviewed), `policy_fit?` (`fits`, `recommended`), `recommendation?` (`{model, effort, reason}`; required when `policy_fit` is `recommended`, forbidden when it is `fits`) |
| `task.dispatched` | orchestrator | A task is handed to an implementer | `tier`, `agent_type`, `model_requested`, `effort?`, `group?`, `isolation`, `model_source?` (`policy`, `override`) |
| `task.redispatched` | orchestrator | A task is rerun | `reason` (`merge_conflict`, `replan`, `eval_fail`), `tier` |
| `subagent.started` | SubagentStart hook | Any Harness subagent starts | `model_requested?` |
| `subagent.stopped` | SubagentStop hook | Any Harness subagent stops | `report` (`DONE`, `ESCALATE`, `PASS`, `FAIL`, `PLAN`, `none`), `duration_ms`, `partial` (true when there was no usable report), `task_ids[]` parsed from the report header, plus `model` and `effort` from the agent's transcript and `model_requested` from its `meta.json` (C13) |
| `escalation.triggered` | hook or orchestrator | A trigger fires | `trigger`, `count`, `threshold` |
| `escalation.resolved` | orchestrator | The architect's re-plan is accepted | `new_task_ids[]`, `new_tiers[]` |
| `eval.started` | `harness-eval` | The eval runner starts | `task_ids[]`, `diff_sha256`, `ci` |
| `eval.completed` | `harness-eval` | The eval runner finishes | `result`, `stages[{name, status, duration_ms, rerun?}]`, `failed_acs[]`, `task_ids[]`, `diff_sha256`, `attribution?` (`task`, `group`, or `environment` when the run passed only because a stage passed on its rerun, 0.24.0), `flaky?[{stage, tests[]}]` (the stages that passed only on their rerun, and the tests their first attempt reported failing) |
| `gate.decision` | `commit-gate` | A commit attempt is checked | `decision` (`allow`, `deny`), `reason` (`pass`, `no_marker`, `diff_mismatch`, `stale_marker`, `mode_off`) |
| `commit.created` | git `post-commit` | A commit lands | `commit_sha`, `task_ids[]`, `files_changed`, `lines_added`, `lines_removed` |
| `task.completed` | orchestrator | A task reaches a final state | `outcome` (`pass_first_try`, `pass`, `escalated_then_pass`, `human`, `abandoned`), `final_tier`, `eval_rounds`, `escalations` |
| `human.intervention` | orchestrator | The orchestrator stops and asks the human | `reason` (short, at most 200 characters) |
| `release.failed` | CI step (optional) | The release gate fails | `commit_sha`, `environment`, `failed_checks[]` |
| `harness.doctor` | `/harness:doctor` | A health check runs | `checks[{name, status}]`, `emit_failures` |
| `security.reviewed` | `harness:dispatcher` | A T4 task's security review round ends, after the evaluator's PASS and before the commit (H10, 0.17.0) | `high`, `medium`, `low`, `round`; the findings stay in `reviews/PLAN-n.m.security*.md` |
| `tests.written` | `harness:dispatcher` | The evaluator's WRITE-TESTS report comes back, before the implementer starts (LN1, 0.20.0) | `part`, `parts`, `acs[{ac, tests[], file, red}]`, `untestable[{ac, how}]`, `gaps`. The evaluator's account, not a proof: green is proven by `harness-eval`. One call is written as several lines when it doesn't fit one; `red` and `how` are cut to 160 characters, `tests` to 10 per criterion |

**Cost is deliberately absent.** Token usage lives in Claude Code's transcripts. A consumer prices each subagent run from `subagents/agent-<agent_id>.jsonl`; the day-1 spike S1 showed that `agent_id` matches it exactly. Duplicating cost here would create a second source of truth.

### Example: intake, and a score the person overruled (H4)

PLAN-7's brief scores ambiguity 1 at first. Three questions later it scores 0, and only then may an agent start. The person then raises PLAN-7.1's score: the orchestrator's estimate stays in `original`. PLAN-8 starts above the threshold because the person overruled the gate, with their reason.

```jsonl
{"schema":"harness.events/v1","event_id":"01M4QNZ5X0BKW8D7QJ6N4R3T2A","ts":"2026-10-12T09:08:00Z","type":"plan.intake","producer":{"name":"harness","version":"0.7.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","data":{"round":1,"ambiguity":1,"max_ambiguity":0,"questions":3,"settled":false}}
{"schema":"harness.events/v1","event_id":"01M4QP0A00J3VZ9X8M2N5K7Q4C","ts":"2026-10-12T09:09:30Z","type":"plan.intake","producer":{"name":"harness","version":"0.7.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","data":{"round":2,"ambiguity":0,"max_ambiguity":0,"questions":0,"settled":true}}
{"schema":"harness.events/v1","event_id":"01M4QP7XVRV57Q4AKK7WJ8J8N7","ts":"2026-10-12T09:14:04Z","type":"task.scored","producer":{"name":"harness","version":"0.7.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","task_id":"PLAN-7.1","data":{"scores":{"ambiguity":0,"blast":2,"coupling":2,"novelty":0,"reversibility":1,"verification":1},"total":6,"score_band":"T2","overrides":[],"tier_planned":"T3","review":{"verdict":"overruled","by":"human","reason":"It touches the payment flow; it needs more than T2","original":{"scores":{"ambiguity":0,"blast":1,"coupling":1,"novelty":0,"reversibility":0,"verification":1},"total":3,"score_band":"T2","tier_planned":"T2"}}}}
{"schema":"harness.events/v1","event_id":"01M4QQ0B00HCP2W3E4R5T6Y7V8","ts":"2026-10-13T10:00:00Z","type":"plan.intake","producer":{"name":"harness","version":"0.7.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-8","data":{"round":1,"ambiguity":1,"max_ambiguity":0,"questions":2,"settled":true,"review":{"verdict":"overruled","by":"human","reason":"A spike: the open questions are what it is for"}}}
```

### Example: one task in observe mode

Task PLAN-7.2 is scored T2, runs on the session model (observe mode), fails its first eval on one acceptance criterion, passes the second, and is committed.

```jsonl
{"schema":"harness.events/v1","event_id":"01M4QP0GJ0GE2KM115X5MYEE9D","ts":"2026-10-12T09:10:00Z","type":"harness.doctor","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","data":{"checks":[{"name":"claude_code_version","status":"pass"},{"name":"hooks_resolve","status":"pass"},{"name":"routing_yaml_valid","status":"pass"},{"name":"spool_writable","status":"pass"},{"name":"worktree_base_ref_head","status":"pass"},{"name":"cwd_case_matches_disk","status":"warn"}],"emit_failures":0}}
{"schema":"harness.events/v1","event_id":"01M4QP5CT0GZXVSP4E4YJ96VSX","ts":"2026-10-12T09:12:40Z","type":"plan.created","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","data":{"task_count":2,"revision":1,"groups":[{"group":"G1","task_ids":["PLAN-7.1"]},{"group":"G2","task_ids":["PLAN-7.2"]}]}}
{"schema":"harness.events/v1","event_id":"01M4QP7XVRV57Q4AKK7WJ8J8N6","ts":"2026-10-12T09:14:03Z","type":"task.scored","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","task_id":"PLAN-7.2","data":{"scores":{"ambiguity":0,"blast":1,"coupling":1,"novelty":0,"reversibility":0,"verification":1},"total":3,"score_band":"T2","overrides":[],"tier_planned":"T2"}}
{"schema":"harness.events/v1","event_id":"01M4QP9A2RQ7TESTSWR1TTENXX","ts":"2026-10-12T09:14:50Z","type":"tests.written","producer":{"name":"harness","version":"0.20.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","task_id":"PLAN-7.2","data":{"part":1,"parts":1,"acs":[{"ac":"PLAN-7.2/AC-1","tests":["PLAN-7.2/AC-1 the page lists tasks"],"file":"web/app/routing/page.test.tsx","red":"expected 2 rows, got 0: the page renders no list yet"},{"ac":"PLAN-7.2/AC-2","tests":["PLAN-7.2/AC-2 shows the quarantine count","PLAN-7.2/AC-2 shows zero when none are quarantined"],"file":"web/app/routing/page.test.tsx","red":"no element named quarantine count"}],"untestable":[],"gaps":0}}
{"schema":"harness.events/v1","event_id":"01M4QP9Z9GZG5AWJA95RZ35J6B","ts":"2026-10-12T09:15:10Z","type":"task.dispatched","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","task_id":"PLAN-7.2","data":{"tier":"T2","agent_type":"harness:impl-t2","model_requested":"inherit","effort":"medium","group":"G2","isolation":"none"}}
{"schema":"harness.events/v1","event_id":"01M4QPA08RF57FGTNZKSQEQFBX","ts":"2026-10-12T09:15:11Z","type":"subagent.started","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","agent_id":"a19c4f0e2b7d83c15","agent_type":"harness:impl-t2","data":{"model_requested":"inherit"}}
{"schema":"harness.events/v1","event_id":"01M4QQ17E0PWWQH2F9W8M42WWP","ts":"2026-10-12T09:27:52Z","type":"subagent.stopped","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","agent_id":"a19c4f0e2b7d83c15","agent_type":"harness:impl-t2","data":{"report":"DONE","duration_ms":761000,"partial":false,"task_ids":["PLAN-7.2"]}}
{"schema":"harness.events/v1","event_id":"01M4QQ2CHGEKAECXN0NW4W9BJY","ts":"2026-10-12T09:28:30Z","type":"eval.started","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","agent_id":"a7f3b2c19d0e4a856","agent_type":"harness:evaluator","data":{"task_ids":["PLAN-7.2"],"diff_sha256":"c13403c01effc06a9c4768641150aa7b0370c77025f7c204321420b1d1e4e6a4","ci":false}}
{"schema":"harness.events/v1","event_id":"01M4QQ8CXRKNEEQ7MQH932M7AE","ts":"2026-10-12T09:31:47Z","type":"eval.completed","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","agent_id":"a7f3b2c19d0e4a856","agent_type":"harness:evaluator","data":{"result":"fail","stages":[{"name":"build","status":"pass","duration_ms":8120},{"name":"unit","status":"fail","duration_ms":14310}],"failed_acs":["PLAN-7.2/AC-2"],"task_ids":["PLAN-7.2"],"diff_sha256":"c13403c01effc06a9c4768641150aa7b0370c77025f7c204321420b1d1e4e6a4","attribution":"task"}}
{"schema":"harness.events/v1","event_id":"01M4QQAP5G75R9Z9MQ5R8817MC","ts":"2026-10-12T09:33:02Z","type":"gate.decision","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","data":{"decision":"allow","reason":"pass"}}
{"schema":"harness.events/v1","event_id":"01M4QQAS38R4VTH1FVN7K1SNZV","ts":"2026-10-12T09:33:05Z","type":"commit.created","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","data":{"commit_sha":"8d1f2e0","task_ids":["PLAN-7.2"],"files_changed":3,"lines_added":148,"lines_removed":64}}
{"schema":"harness.events/v1","event_id":"01M4QQBANR5HEHMCWWG0MDNMH9","ts":"2026-10-12T09:33:23Z","type":"task.completed","producer":{"name":"harness","version":"0.1.0"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"observe","session_id":"8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-7","task_id":"PLAN-7.2","data":{"outcome":"pass","final_tier":"T2","eval_rounds":2,"escalations":0}}
```

## The routing log

One line per completed task, holding everything known about how it was scored, routed, built, evaluated and committed. Most readers start here and drop to events only when they need timing detail.

`runs[]` lists every model run with its `agent_id`, so a consumer can price each one from its transcript and sum per task. `model_requested` is what routing asked for. `model` is what the transcript says actually ran (C13), so a silent fallback or an override that didn't apply is visible. The spike showed both are readable: the agent's `meta.json` holds the request and each transcript line holds the model. When `meta.json` names no model, the agent inherited the session's (observe mode), and `model_requested` is `inherit`.

`wall_clock_s` runs from when work on the task began to `task.completed`. Work begins at its first subagent run (the evaluator writing its tests comes before the dispatch) or its first dispatch, whichever is earlier, and never before it was scored. It is not measured from scoring, because the orchestrator scores every task of a plan up front, and a later task would otherwise count the time it waited behind the earlier ones. `gate` counts the decisions made in the same window.

The record for the example above:

```json
{
  "schema": "harness.routing-log/v1",
  "task_id": "PLAN-7.2",
  "revision": 1,
  "plan_id": "PLAN-7",
  "repo": { "name": "previouslyupcoming", "remote_sha256": "8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3" },
  "producer": { "name": "harness", "version": "0.1.0" },
  "config_sha256": "9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5",
  "mode": "observe",
  "session_id": "8d2c4e1a-5b7f-4c3e-9a10-2f6b8e4d7c91",
  "timestamps": { "scored": "2026-10-12T09:14:03Z", "first_dispatch": "2026-10-12T09:15:10Z", "completed": "2026-10-12T09:33:23Z" },
  "rubric": {
    "scores": { "ambiguity": 0, "blast": 1, "coupling": 1, "novelty": 0, "reversibility": 0, "verification": 1 },
    "justifications": { "coupling": "Reads the shared ledger query helper" },
    "total": 3,
    "score_band": "T2",
    "overrides": [],
    "tier_planned": "T2"
  },
  "scope": { "declared_files": 2, "parallel_group": "G2", "isolation": "none", "depends_on": ["PLAN-7.1"] },
  "acceptance": { "criteria": 2, "tests_added": 3, "tests_failed_before": 3 },
  "runs": [
    { "agent_type": "harness:impl-t2", "agent_id": "a19c4f0e2b7d83c15", "model_requested": "inherit", "model": "claude-opus-5-5", "effort": "medium", "started": "2026-10-12T09:15:11Z", "ended": "2026-10-12T09:27:52Z", "report": "DONE", "partial": false },
    { "agent_type": "harness:evaluator", "agent_id": "a7f3b2c19d0e4a856", "model_requested": "opus", "model": "claude-opus-5-5", "effort": "medium", "started": "2026-10-12T09:28:30Z", "ended": "2026-10-12T09:31:47Z", "report": "FAIL" },
    { "agent_type": "harness:impl-t2", "agent_id": "a2b8e5d01c9f47a63", "model_requested": "inherit", "model": "claude-opus-5-5", "effort": "medium", "started": "2026-10-12T09:31:52Z", "ended": "2026-10-12T09:32:20Z", "report": "DONE", "partial": false },
    { "agent_type": "harness:evaluator", "agent_id": "a5c1d9e7f2b3a4068", "model_requested": "opus", "model": "claude-opus-5-5", "effort": "medium", "started": "2026-10-12T09:32:24Z", "ended": "2026-10-12T09:32:58Z", "report": "PASS" }
  ],
  "eval_rounds": [
    { "round": 1, "result": "fail", "failed_acs": ["PLAN-7.2/AC-2"], "stages": [{ "name": "build", "status": "pass", "duration_ms": 8120 }, { "name": "unit", "status": "fail", "duration_ms": 14310 }], "attribution": "task" },
    { "round": 2, "result": "pass", "failed_acs": [], "stages": [{ "name": "build", "status": "pass", "duration_ms": 7940 }, { "name": "unit", "status": "pass", "duration_ms": 13980 }] }
  ],
  "escalations": [],
  "redispatches": [],
  "gate": { "denials": 0, "denial_reasons": [], "allowed": 1 },
  "commit": { "sha": "8d1f2e0", "files_changed": 3, "lines_added": 148, "lines_removed": 64 },
  "human_interventions": 0,
  "outcome": "pass",
  "final_tier": "T2",
  "wall_clock_s": 1160,
  "complete": true
}
```

### Example: the run's fit check

A model choice is made in three places: the policy (on the hub), `routing.yaml` (rendered from the policy on each machine) and the run. The run's choice is made at the score review, which is one question for the whole plan: the orchestrator checks each task against the policy's model and effort for its tier and says whether it fits. `task.scored` records the verdict as `policy_fit`: `fits`, or `recommended` with the `recommendation` itself (an alias, `haiku`, `sonnet` or `opus`, an effort and a reason). The person agrees or adjusts, and adjusting can change the model as well as the tier. `task.dispatched` records where the model it asks for came from as `model_source`: `policy`, or `override` when the person took a different model. A run's override is evidence, not policy: it never writes to the hub, and it is the data that tells the policy where it's wrong. In observe mode an overridden task passes its alias and is left out of the baseline count. Events written before the fit check existed carry none of these fields, and remain valid.

Here PLAN-9's policy for T2 is sonnet, medium. PLAN-9.1 is scored T2, but the orchestrator recommends opus, high, and the person takes it. PLAN-9.2 fits and runs on the policy.

```jsonl
{"schema":"harness.events/v1","event_id":"01M5A2Q0000V8T7S6R5Q4P3N2M","ts":"2026-10-14T08:00:00Z","type":"task.scored","producer":{"name":"harness","version":"0.8.2"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"route","session_id":"3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-9","task_id":"PLAN-9.1","data":{"scores":{"ambiguity":0,"blast":1,"coupling":1,"novelty":0,"reversibility":0,"verification":1},"total":3,"score_band":"T2","overrides":[],"tier_planned":"T2","policy_fit":"recommended","recommendation":{"model":"opus","effort":"high","reason":"Touches the payment flow"}}}
{"schema":"harness.events/v1","event_id":"01M5A2Q0010V8T7S6R5Q4P3N2M","ts":"2026-10-14T08:00:01Z","type":"task.scored","producer":{"name":"harness","version":"0.8.2"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"route","session_id":"3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-9","task_id":"PLAN-9.2","data":{"scores":{"ambiguity":1,"blast":1,"coupling":1,"novelty":1,"reversibility":0,"verification":1},"total":5,"score_band":"T2","overrides":[],"tier_planned":"T2","policy_fit":"fits"}}
{"schema":"harness.events/v1","event_id":"01M5A2T0000V8T7S6R5Q4P3N2M","ts":"2026-10-14T08:02:00Z","type":"task.dispatched","producer":{"name":"harness","version":"0.8.2"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"route","session_id":"3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-9","task_id":"PLAN-9.1","data":{"tier":"T2","agent_type":"harness:impl-t2","model_requested":"opus","effort":"high","isolation":"none","model_source":"override"}}
{"schema":"harness.events/v1","event_id":"01M5A3Z0000V8T7S6R5Q4P3N2M","ts":"2026-10-14T08:21:00Z","type":"task.dispatched","producer":{"name":"harness","version":"0.8.2"},"repo":{"name":"previouslyupcoming","remote_sha256":"8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3"},"mode":"route","session_id":"3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c","config_sha256":"9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5","plan_id":"PLAN-9","task_id":"PLAN-9.2","data":{"tier":"T2","agent_type":"harness:impl-t2","model_requested":"sonnet","effort":"medium","isolation":"none","model_source":"policy"}}
```

The routing-log record copies `policy_fit` and `recommendation` from the task's `task.scored`, and `model_source` from its latest `task.dispatched`, into `rubric`, beside `review`. Each is omitted when its event had none. PLAN-9.1's record:

```json
{
  "schema": "harness.routing-log/v1",
  "task_id": "PLAN-9.1",
  "revision": 1,
  "plan_id": "PLAN-9",
  "repo": { "name": "previouslyupcoming", "remote_sha256": "8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3" },
  "producer": { "name": "harness", "version": "0.8.2" },
  "config_sha256": "9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5",
  "mode": "route",
  "session_id": "3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c",
  "timestamps": { "scored": "2026-10-14T08:00:00Z", "first_dispatch": "2026-10-14T08:02:00Z", "completed": "2026-10-14T08:20:00Z" },
  "rubric": {
    "scores": { "ambiguity": 0, "blast": 1, "coupling": 1, "novelty": 0, "reversibility": 0, "verification": 1 },
    "total": 3,
    "score_band": "T2",
    "overrides": [],
    "tier_planned": "T2",
    "policy_fit": "recommended",
    "recommendation": { "model": "opus", "effort": "high", "reason": "Touches the payment flow" },
    "model_source": "override"
  },
  "scope": { "declared_files": 3, "isolation": "none", "depends_on": [] },
  "acceptance": { "criteria": 2 },
  "runs": [
    { "agent_type": "harness:impl-t2", "agent_id": "a3d7e1f90b2c4d586", "model_requested": "opus", "model": "claude-opus-5-5", "effort": "high", "started": "2026-10-14T08:02:01Z", "ended": "2026-10-14T08:14:00Z", "report": "DONE", "partial": false },
    { "agent_type": "harness:evaluator", "agent_id": "a8b2c6d04e1f3a597", "model_requested": "opus", "model": "claude-opus-5-5", "effort": "medium", "started": "2026-10-14T08:15:00Z", "ended": "2026-10-14T08:18:00Z", "report": "PASS" }
  ],
  "eval_rounds": [
    { "round": 1, "result": "pass", "failed_acs": [], "stages": [{ "name": "build", "status": "pass", "duration_ms": 8010 }, { "name": "unit", "status": "pass", "duration_ms": 14120 }] }
  ],
  "escalations": [],
  "redispatches": [],
  "gate": { "denials": 0, "denial_reasons": [], "allowed": 1 },
  "commit": { "sha": "4b7e9a1", "files_changed": 3, "lines_added": 52, "lines_removed": 17 },
  "human_interventions": 0,
  "outcome": "pass_first_try",
  "final_tier": "T2",
  "wall_clock_s": 1080,
  "complete": true
}
```

## Config snapshots

Every event and routing-log record names the `routing.yaml` it ran under only by `config_sha256`. The first time an event is written under a config, the Harness also writes what that hash stood for to `.harness/configs/<config_sha256>.json` ([`schema/config.v1.json`](../schema/config.v1.json)). It holds each tier's model and effort, the mode, the eval stage names and the gate's TTL. It is never rewritten, since the hash names its content. A reader can then show "would route to sonnet, low; ran on opus, low" without reading YAML. Stage commands stay on the machine.

```json
{
  "schema": "harness.config/v1",
  "config_sha256": "9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5",
  "captured": "2026-10-12T09:14:03Z",
  "producer": { "name": "harness", "version": "0.2.2" },
  "repo": { "name": "previouslyupcoming", "remote_sha256": "8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3" },
  "mode": "observe",
  "tiers": {
    "T1": { "max_score": 2, "agent": "impl-t1", "model": "sonnet", "effort": "low" },
    "T2": { "max_score": 6, "agent": "impl-t2", "model": "sonnet", "effort": "medium" },
    "T3": { "max_score": 9, "agent": "impl-t3", "model": "sonnet", "effort": "high" },
    "T4": { "max_score": 12, "agent": "impl-t4", "model": "opus", "effort": "medium" }
  },
  "eval": { "stages": ["cli-build", "cli-test", "web-lint", "web-test", "web-build"] },
  "gate": { "marker_ttl_minutes": 30 }
}
```

## Versioning

1. Within v1, changes are **additive only**: new event types, new optional fields.
2. Readers **must ignore unknown types and fields**. The schema enforces this: an unknown `type` is checked against the envelope only, and every object accepts extra properties.
3. Removing or renaming a field, changing its type or changing its meaning requires `harness.events/v2` (or `harness.routing-log/v2`), dual-written alongside v1 for at least one minor plugin release.

## Finding the spools

Every repository with a spool is listed in one file per machine, `~/.harness/spools.json` (or `$HARNESS_HOME/spools.json`). `harness-emit` adds a repository the first time it writes a file there. A reader walks this list instead of guessing which repositories might have a `.harness/` folder.

```text
{ "version": 1, "spools": [ { "repo_dir": "C:\\src\\PreviouslyUpcoming", "metadata_dir": "C:\\src\\PreviouslyUpcoming\\.harness", "first_seen": "2026-10-06T20:30:00Z" } ] }
```

## How PU reads it

PU reads both outputs the same way (K4):

1. `pu sync` finds the `.harness/` folder of each known repository.
2. It validates each line against these schemas. Invalid lines are quarantined and counted, never dropped silently.
3. It pushes them through DocumentService into the central store.

It tracks a cursor per file and never reads a partial last line. It de-duplicates on the keys in the first table, and must ingest within half of `metadata.retention_days`.

## What changed from Appendix A

Nothing had shipped, so every fix went straight into v1 (plan rule 4):

| Change | Why |
|---|---|
| Long score names everywhere: `ambiguity`, `blast`, … (C6) | Appendix A used `a, b, c, n, r, v` in events and long names in the routing log |
| `task.scored` carries `score_band` and `tier_planned` (C7). Appendix A's `tier` is renamed `tier_planned`. | Stratifying by difficulty needs the raw band, and `tier` was ambiguous |
| `failed_acs` is always `PLAN-7.2/AC-2` (C8) | Appendix A used both `AC-2` and `PLAN-42.2/AC-2` |
| `config_sha256` is in the envelope table and in every example (C9) | It was "required" only in prose |
| One retention key, `metadata.retention_days` (C10) | The PU document used `events.retention_days` |
| `emit_failures` on `harness.doctor`; `complete` and `missing_events` on the routing log (C12) | No silent loss |
| `runs[].model` is from the transcript; `model_requested` is from config (C13) | Config says what was asked for; the transcript says what ran |
| `event_id` is a full 26-character ULID | Appendix A's examples used 14 characters |
| `task.dispatched` and `subagent.started` carry `model_requested`, not `model` | In observe mode the request is `inherit`, which is not a model |
| `gate.decision.reason`, `escalation.triggered.trigger` and the routing log's `escalations[]` and `redispatches[]` have defined values | Appendix A left them open |
| No "…" placeholders in examples | Every example must be real JSON so the test can check it |
