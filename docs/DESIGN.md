# The Harness: design v1

**What it is:** a Claude Code plugin that scores every task for complexity, runs it on the cheapest model tier likely to succeed, verifies it with an independent eval, refuses any commit without a passing eval for that exact diff, and writes metadata that PU turns into cost, outcomes and calibration. It is part of PreviouslyUpcoming.

**Sources and precedence:** the full design is in the three source documents in [sources/](sources/):
- [01-harness.pdf](sources/01-harness.pdf): the rubric, agents, eval, gate and escalation
- [02-appendix-a.pdf](sources/02-appendix-a.pdf): decisions D1–D10, packaging and the metadata outputs
- [03-pu-integration.pdf](sources/03-pu-integration.pdf): the PU side

This document records the design as it stands after the review fixes (C1–C16 in [PLAN.md](PLAN.md)) and the day-1 spikes ([spikes.md](spikes.md)). **Where they disagree, this document wins, then Appendix A, then the Harness document.** The metadata contract is in [EVENTS.md](EVENTS.md) and [`schema/`](../schema/).

**Where a repository's files live (0.4.0):** in its home, `~/.harness/repos/<name>-<hash>/`: routing.yaml, `PLAN.md`, the spool and the pass marker (`state/eval-pass.json`), with nothing in the repository ([ANY-REPO.md](ANY-REPO.md)). A repository with `routing.yaml` at its root and no home is still read the old way, with `.harness/`, `.claude/state/` and `PLAN.md` in the repository. The paths below describe that layout until enrolment (H2) replaces it.

## The flow

```text
request ─▶ orchestrator (main thread, Opus): interprets
             1. settles the brief with the person, writes PLAN.md: tasks, acceptance criteria (AC-n), dependencies, file scope,
                and each task's readers: what reads what it changes, the tests that will break listed as test edits (0.24.0)
             2. scores each task on the rubric ─▶ score_band ─▶ overrides ─▶ tier_planned
             3. hands the plan to the dispatcher, once
           ─▶ dispatcher (one subagent per plan, Sonnet, an empty context): runs each task by fixed rules
             4. evaluator (Opus) writes failing tests, one or more per AC
             5. dispatches the task to harness:impl-tN
             6. evaluator runs harness-eval on the result ─▶ PASS / FAIL; a first FAIL goes back to the implementer with the findings
             7. commit, allowed only if the staged diff matches a fresh eval pass
             8. returns DONE, or ESCALATE at the first thing that needs a judgment
           ─▶ orchestrator: reports, or judges the stop (fixes the plan, asks the person) and hands the rest over again
```

**Readers and size are settled at planning** (HQ-H, 0.24.0). Before scoring a task, the orchestrator searches the code and tests for what reads what the task changes and lists it under `- Readers:`, saying `Reading the codebase to find what PLAN-n.m's change breaks…` while it does. A test that will break becomes an approved test edit in the brief's Decisions instead of a hand-back mid-run: six of SERIES-41's eight hand-backs were exactly that. The intake gate refuses a plan with a task that has no `- Readers:`. A task over the split thresholds (more than 5 files, 8 criteria, or 5 tests for one criterion) is split, because the other two SERIES-41 stops were tasks that ran out of turns. See [HQ-HARNESS-QUALITY.md](HQ-HARNESS-QUALITY.md).

From 0.10.0 the loop is the dispatcher's, not the orchestrator's (PreviouslyUpcoming's RUN-ROLES.md has the reasons and the figures): the orchestrator's context was re-read on every step of the loop, which was about 60% of its cost. The rule that makes the split safe: **everything the dispatcher needs is in `PLAN.md`, never only in the conversation.**

The orchestrator never writes production code. Hooks and permission rules enforce the rules that matter, not prose instructions. **The LLM decides; scripts record** (D2): every byte of metadata comes from hooks and scripts, at zero token cost.

## Rubric and tiers

The rubric is canonical and unchanged from the Harness document (pages 3–5): six dimensions scored 0–2 (ambiguity, blast radius, coupling, novelty, reversibility, verification difficulty), a total of 0–12, four tiers, override rules that only ever raise the tier, and worked examples. The `complexity-rubric` skill carries it word for word.

| Tier | Total | Agent | Default model | Effort |
|---|---|---|---|---|
| T1 | 0–2 | `harness:impl-t1` | Sonnet 5.5 | low |
| T2 | 3–6 | `harness:impl-t2` | Sonnet 5.5 | medium |
| T3 | 7–9 | `harness:impl-t3` | Sonnet 5.5 | high |
| T4 | 10–12 | `harness:impl-t4` | Opus 5.5 | medium |

- **The model per tier is a `routing.yaml` setting** (D1), written as an alias (`sonnet`, `opus`), never a version number (C3). T1 on Haiku 4.5 is a one-line change.
- **How the model is applied (C1, settled by spike S2):** the four tier agents ship in the plugin, declared `model: inherit`. In `route` mode the orchestrator passes the tier's model per call (`model: sonnet`), and the spike confirmed this overrides `inherit`. Nothing is rendered into the repository.
- **Effort is fixed per tier file** in frontmatter, and spike S5 confirmed it is honoured. That is why each tier is its own file: the file pins effort, and its name is the `agent_type` in every hook and metadata line.
- **Two numbers are kept:** `score_band` (what the raw total implies) and `tier_planned` (after overrides). Rubric problems and override problems can then be told apart (C7).

### Modes

| `mode` | Scoring and eval | Model per task | Metadata | Gate |
|---|---|---|---|---|
| `off` | none | session default | none | every hook is a no-op |
| `observe` | full | session default (no `model` passed, so `inherit`) | full | on |
| `route` | full | the tier's model from `routing.yaml` | full | on |

`observe` is the baseline (D4). It runs everything except routing, so `observe` and `route` periods can be compared like for like within each `score_band`.

## Agents

| Agent | Model | Role | Writes |
|---|---|---|---|
| `orchestrator` | Opus 5.5, high | Interprets: settles the brief, plans, scores, hands the plan to the dispatcher, judges every stop; runs as the main thread (`claude --agent harness:orchestrator`) | `PLAN.md` only |
| `dispatcher` | Sonnet 5.5, medium | Runs one plan's tasks by fixed rules, records the dispatches, returns `DONE:` or `ESCALATE:` naming the plan; started by the orchestrator, and starts the agents below | nothing |
| `impl-t1` … `impl-t4` | per tier | Implements exactly the task given; ends with `DONE:` or `ESCALATE:` | code, never tests |
| `evaluator` | **Opus 5.5 at every tier** (C4, D11) | WRITE-TESTS: failing tests from the ACs. EVALUATE: runs `harness-eval`, returns `PASS:`/`FAIL:` with evidence | tests only |
| `architect` | Opus 5.5, high | Re-plans from an escalation brief alone | `PLAN.md` only |

C4 changes the Harness document's Sonnet evaluator for T1–T2: the evaluator is the product's core guarantee (D3), so it stays on Opus. The Phase 2 exit criterion "orchestrator passes `model: sonnet` to the evaluator" is removed.

**Every report starts with a header naming its tasks:** `DONE: PLAN-7.2`, `PASS: PLAN-7.1, PLAN-7.2`. The `require-report` hook blocks a stop without one. The SubagentStop hook reads the header from `last_assistant_message` (spike S4) and records `task_ids[]`, which is how each run's cost is tied to its task.

### Skills by role (0.11.0)

Each agent gets only the skills its role uses, listed in its definition's `skills:` frontmatter. No agent has the Skill tool, so two runs of the same brief start from the same standards.

| Agent | Skills |
|---|---|
| `orchestrator` | complexity-rubric, the-clarity-contract, the-assumption-tax, the-same-room, rigid-mobility, the-tunnel, definition-of-ready, boundaries-and-dependencies, plan-honestly |
| `dispatcher` | none, on purpose: everything it needs is in `PLAN.md`, and principles would invite it to interpret |
| `impl-t1`, `impl-t2` | gfa-precepts |
| `impl-t3`, `impl-t4` | gfa-precepts, gfa-blueprint |
| `evaluator` | definition-of-done, audit-exhaust, the-same-room, gfa-precepts |

- **How they arrive.** Claude Code preloads `skills:` into a subagent, but not into a main-thread `claude --agent` session (probed on 2.1.292, 2026-10-17). That gap is why an orchestrator could plan without the rubric. The `session-skills` SessionStart hook reads the orchestrator's list and injects the skills itself. A hook's context is cut to a preview above 10,000 characters, per hook, so the skills are packed in order into up to four parts, one hook per part. Anything that can't be injected is named at the top of part 1.
- **Where they come from.** `npm run skills -- <governanceos checkout>` writes `skills/` from `skills-src/`. A principle skill takes its name, short form and test from governanceos's `lib/principles/core.ts`, so the website and the Harness can't say two things. `skills/SOURCES.json` pins the governanceos commit and every skill's SHA-256, and a test fails if a skill is edited by hand. The routing log ties each event to the skills through `producer.version` (C16).
- **Precedence.** The agent's definition comes first, then the brief and `PLAN.md`, then the skills. Every conflict is reported, never settled quietly. For the evaluator, a skill finding that no criterion or stage covers is a gap in its report, not a FAIL. Anything that must always hold belongs in a criterion or an eval stage.

## Hooks

Plugin subagents ignore `hooks`, `mcpServers` and `permissionMode` in their frontmatter. So **every hook lives in the plugin's `hooks/hooks.json`**, session-wide, and each script branches on `agent_type` from the hook input (spike S3). For example, `protect-tests` acts only for `harness:impl-t*`.

| Script | Event | Purpose |
|---|---|---|
| `commit-gate` | PreToolUse, Bash, **every call** | Deny commits without a matching eval pass |
| `marker-guard` | PreToolUse, Bash | Refuse direct writes to the pass marker |
| `push-guard` | PreToolUse, Bash | Refuse a forced push, or one to main or the default branch (U1) |
| `protect-tests` | PreToolUse, Edit/Write | Implementers can't edit test files |
| `tests-only` | PreToolUse, Edit/Write | The evaluator can only edit test files |
| `failure-counter` | PostToolUse, Bash/Edit/Write | Count failing test runs and edits per file; signal escalation |
| `require-report` | SubagentStop | Require a `DONE`/`ESCALATE`/`PASS`/`FAIL`/`PLAN` header; emit `subagent.stopped` |
| `log-subagent` | SubagentStart | Emit `subagent.started` |

**One process per event, not per policy.** The `PreToolUse` policies (`commit-gate`, `marker-guard`, `protect-tests` and `tests-only`) all run inside one script, `bin/hook-pre-tool-use.mjs`, registered for `Bash|Edit|Write|MultiEdit|NotebookEdit`. It runs on every Bash call, and Node's start-up is most of its cost. A call that is not a commit, not about the marker, and not an edit by a Harness agent leaves before `routing.yaml` is read. Measured on Windows (2026-10-07): 64 ms for a non-commit call against 63 ms for bare `node`, and about 100 ms for a commit check.

- **`commit-gate`** allows a commit only with a marker for exactly the staged diff, on the current `HEAD`, younger than `gate.marker_ttl_minutes`, and with no unstaged edits to tracked files. Without that last check, `git commit -a` would take changes the eval never saw. Every decision is recorded as `gate.decision`. If the hook itself fails, it allows the commit and the git `pre-commit` hook decides.
- **`marker-guard`** denies any Edit/Write to `.claude/state/eval-pass.json`, and any Bash command naming `eval-pass.json` unless it runs `harness-eval` or only reads it (`cat`, `head`, `grep`, `jq`, `Get-Content` and the like, with no redirect; 0.12.0).
- **`push-guard`** (0.12.0, U1) parses `git push` and `git -C <dir> push` as the commit gate parses a commit, and denies `-f`, `--force*`, a `+<ref>` refspec, `--mirror`/`--all`, a destination of `main` or the default branch (`main`, `HEAD:main`, `refs/heads/main`, `:main`), a bare push from the default branch, and a refspec it can't read (a variable). A push of a feature branch passes. The home's deny patterns stay as a second layer: S21 showed them missing `HEAD:main`, `-f` and `+HEAD`.
- **`protect-tests`** denies an edit by `harness:impl-t*` to a test file, and **`tests-only`** denies an edit by `harness:evaluator` to anything else. Which files are tests comes from `routing.yaml`'s `eval.tests` globs, and when that is absent from the usual names (`*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py`, `test/`, `tests/`, `__tests__/`, `*.Tests/`, `*Tests.cs`). Both cover the edit tools only. A file rewritten through Bash is beyond what a hook can see reliably, so the evaluator's review of the diff is the backstop there.

**Implementation rules from the spikes:**
- Scripts are single-file Node ESM (K2), registered in exec form (`"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/bin/<script>.mjs"]`), with no shell and no `.cmd` shim on Windows (S8).
- **A policy hook blocks with a JSON `permissionDecision: "deny"` or exit 2, never exit 1.** Exit 1 is a non-blocking error and the action proceeds (S8).
- **A subagent's report may arrive as a `SubagentHandback` tool call, not as its last message** (found in the first full run, 2026-10-07, Claude Code 2.1.285). `require-report` reads the last handback in the agent's transcript when the message has no header. Before this fix, every subagent was blocked once with a correct report in hand, and none of their stops was recorded.
- **`harness:orchestrator` is the main thread, not a subagent.** Claude Code labels the main thread's own contexts with its `--agent` type, so the subagent hooks skip it. Every subagent runs in the foreground because the home's `settings.json` sets `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`: an interactive session otherwise runs each one in the background whatever the call asks for, and a dispatcher whose worker is in the background returns before the worker has finished (S12).
- **A nested agent set to `model: inherit` takes its caller's model, not the session's** (found 2026-10-13). So the dispatcher always passes a `model` to an implementer: the tier's in route mode, `opus` in observe mode, which keeps the baseline's meaning. The evaluator's own `model: opus` holds without one.
- **The main thread's `Agent(...)` list is the whole session's.** A nested agent can start only the agent types the main thread's own `tools` line allows: with `Agent(harness:dispatcher)` alone, the dispatcher's first call failed with "Agent type 'harness:evaluator' not found. Available agents: harness:dispatcher" (the first run of 0.10.0, 2026-10-13). So the orchestrator's list names the evaluator and the implementers too, and its instructions say they are the dispatcher's to start. A test keeps the two lists in step.
- **The evaluator writes the tests a criterion needs and no more** (0.10.2). In the first dispatcher run (2026-10-13, seven tasks) writing tests was 58% of the cost and 37 of the 51 minutes: 4,967 lines of tests, twice the run before, on Opus. A case the evaluator thinks the plan missed is reported as a gap, not written as a test. The model stays Opus (D11): the tests define what good looks like, so the saving is in how much is written, not in who writes it.
- **Every stop leaves an event, and only facts are the orchestrator's to fix alone** (0.10.3). In the first routed plan in a real repository (PreviouslyUpcoming PLAN-12, 2026-10-13) the dispatcher stopped because an implementer ran a bare `npm run build` that the repository refuses without an environment variable. The orchestrator fixed the plan and went on, which was right, but it recorded nothing, and in the same revision it settled four gaps in the acceptance criteria without asking. Now the orchestrator records `escalation.triggered` for every stop and `escalation.resolved` when the plan is fixed; a fact about the repository or its tools is its own to fix, and anything that changes what is built is the person's. A task that passes after a stop completes as `escalated_then_pass`.
- **Implementers check their work with `eval.stages`**, not with a command they guess: the stages carry the `cwd` and `env` the machine needs, and the dispatcher hands every implementer the path of `routing.yaml`.
- **The dispatcher's stop is recorded with no task ids**, whatever its header says: its run belongs to the plan, and a task's runs stay its tests, its code and its evaluation.

## Eval and the commit gate

- **`harness-eval`** is a stage runner. It reads `eval.stages` from `routing.yaml` (`{ name, run, cwd?, env?, timeout_minutes? }`) and runs each command through the shell in order, so it doesn't care which test framework a repo uses. For PU the stages are `dotnet build` and tests for the CLI, then `npm run lint` and `npm run build` for the web app. `npm run gate` is left out: it needs a running dev server and a sign-in, so it stays a manual check (decided 2026-10-07).
  - **It evaluates exactly what will be committed.** The stages run on the working tree, so it refuses (exit 2) while anything is unstaged or untracked, and when nothing is staged or there are no stages. A pass is void if the staged diff or working tree changed while it ran.
  - **A stage can be scoped to paths** (0.21.0). With `paths: [globs]`, a commit's eval runs the stage only when a staged file matches one (`**` any run of folders, `*` within one folder); the others are recorded as `skipped` with "no staged file under its paths". A stage without `paths` always runs, and `--ci` runs every stage. A commit no stage applies to (docs only, say) passes without building, and says so. Why: every PU commit paid the full ~3.5-minute eval, docs-only ones included (2026-11-23). List everything a stage's build or tests read, not only its folder: PU's CLI stages also name `contracts/**`, `hooks/**`, `CHANGELOG.md` and the embedded prompt.
  - **A failure that names no acceptance criterion is rerun once** (0.24.0, HQ-H H2). It may be the machine's (a scanner holding a file, a timeout under load), so the stage runs again at once. A pass on the rerun is a pass: the stage line says `(failed, passed on rerun: <tests>)`, `eval.completed` carries `attribution: "environment"` and `flaky[{stage, tests}]`, and the first attempt is kept as `<stage>.first.log`. A failure naming an AC is the task's own test, and is never rerun.
  - **The first failing stage stops the run.** Later stages are recorded as `skipped`. Each stage's full output is in `.harness/state/eval/<stage>.log`; the console shows the failing stage's last 60 lines and any AC ids (`PLAN-n.m/AC-k`) in its output, which become `failed_acs`.
  - **The marker.** A run that starts deletes the old marker, so a failure also revokes an earlier pass. A pass writes `.claude/state/eval-pass.json` with `sha256(git diff --cached --binary)`, `HEAD`, a timestamp, the task ids and `config_sha256`. `harness-eval` is the only thing allowed to write it.
  - `eval.*` events are written only inside Claude Code (there is a session id). A run by hand or with `--ci` still gates, records nothing, and is not counted as an emit failure. `--ci` evaluates the checkout as it is and writes no marker.
  - Exit codes: 0 pass, 1 fail, 2 refused.
- **The commit gate has two layers:**
  1. The `commit-gate` hook, inside Claude Code.
  2. The git `pre-commit` hook, which catches commits made outside Claude Code. **Plain git hooks, not lefthook** (decided 2026-10-07): there is one hook to run, so a committed `.githooks/` folder switched on with `git config core.hooksPath .githooks` does the job without a tool to install on every machine. The wrappers are in [`templates/githooks/`](../templates/githooks/) and call `bin/harness-git-hook.mjs`.
     - **It finds the plugin through `~/.harness/plugin.json`**, which SessionStart writes whenever a session starts with the plugin. Nothing machine-specific is written into the repository. Without that file, `pre-commit` stops the commit and prints the setup steps; `git commit --no-verify` remains the escape hatch, as for any git hook.
     - **With no pass for what is staged, `pre-commit` runs `harness-eval` itself** and lets the commit through if it passes (decided 2026-10-07), so a commit by hand needs no separate step. `git commit -a` works, because git hands the hook an index that already holds everything the commit will take.
     - `post-commit` records `commit.created` inside Claude Code (that is where the session id is), with the task ids from the marker.

  Both recompute the staged-diff hash, and deny when there is no marker, when the diff differs, or when the marker is more than 30 minutes old (`gate.marker_ttl_minutes`).
- **Commit detection (C2):** the hook runs on every Bash call and its script decides whether the command is a commit. It treats `git` as the start of a command at the beginning of the line; after `;`, `&&`, `||`, `|`, `$(` or a backtick; or after an opening `"` or `'`. It then skips any global options, including `-C <path>`, `-c <k=v>`, and `--git-dir`, `--work-tree` and `--namespace` whether they take their value with `=` or a space, before looking for `commit`. M2 implements these cases as tests:

  | Command | Expected |
  |---|---|
  | `git commit -m "x"` | gated |
  | `git -C ../svc-a commit -m "x"` | gated |
  | `git -c user.name=x commit -m "x"` | gated |
  | `GIT_AUTHOR_NAME=x git commit -m "x"` | gated |
  | `npm test && git commit -am "x"` | gated |
  | `git --git-dir .git commit -m "x"` | gated |
  | `bash -c "git commit -m x"` | gated |
  | `echo "git commit"` | gated (a harmless false positive: the gate only denies when no eval pass exists) |
  | `git log --grep commit` | not gated |
  | `git commit-tree …` | not gated by the pattern; denied by permission rules instead |

- **The permission rules** come from the Harness document's Permissions section, plus `Bash(git commit-tree*)` and `Bash(git * commit-tree*)`. A plugin cannot ship permission rules (spike S7 fails), so `/harness:init` merges them into `.claude/settings.json` and shows the diff first.
- **`commit-msg`** strips AI attribution trailers (`Co-Authored-By` naming Claude, Anthropic, Copilot and similar, and the "Generated with Claude Code" line); anyone else's `Co-Authored-By` stays. Claude Code's own `attribution.commit` setting is also turned off, so the hook is only a backstop. Confirmed for PU on 2026-10-07.

## Escalation

Unchanged from the Harness document:

- **Triggers:** 3 consecutive failing test runs, 6 edits to one file, 2 eval rounds failing on the same AC, `maxTurns` reached, or the implementer's own report (out of scope, a wrong assumption, a trade-off needed).
- **The handoff:** the implementer stops with an escalation brief, the architect re-plans from the brief alone, and the orchestrator re-dispatches at the new tiers.
- **The limit:** a second escalation of the same original task stops and asks the human.

All thresholds live in `routing.yaml` under `escalation`.

## Parallel groups (M6, only if the data justifies it)

Independent tasks with no overlapping file scope can run in parallel worktrees, at most `parallel.max` (3) at a time. They are merged in plan order, and a diff that doesn't apply is re-dispatched (`merge_conflict`). One eval runs on the merged result, and **one commit per group carries all its `task_ids`**. A failure that names no AC fails the whole group with `attribution: "group"` (C5).

- **Worktree base (spike S6):** by default a worktree starts from the remote's default branch, not the current feature branch. **`/harness:init` sets `worktree.baseRef: "head"`**, and the spike confirmed the worktree then holds the feature branch's unpushed commits.
- **Windows path casing (spike S6):** Claude Code refused a worktree when the session's working directory was spelled with different capital letters from the folder on disk. Test this on PU (which VS Code opens as `c:\src\…`) before building M6. `/harness:doctor` checks it either way.

## Setup and health

Three scripts with slash commands in front of them: `harness-init` (`/harness:init`), `harness-forget` (`/harness:forget`) and `harness-doctor` (`/harness:doctor`). Enrolment and forgetting are in `src/lib/home.ts`, the doctor's checks in `src/lib/setup.ts`.

**`/harness:init` enrols the repository** (0.5.0): it gives the repository a home under `~/.harness/repos/` and writes nothing into its working tree. It is a dry run unless given `--apply`, and `pu harness` runs it with `--apply` whenever it starts the Harness, so a repository is enrolled when it is first worked in. The steps, the per-home hooks chained to the repository's own, and `harness.previousHooksPath` are in [ANY-REPO.md](ANY-REPO.md#enrolling-a-repository). **`/harness:forget`** undoes it.

**The deny rules** are the source design's list without its Vercel and Azure rules, which belong to repositories that use them, and with Edit rules only (S9). They cover the guardrail files (the home's `state/`, `routing.yaml`, `settings.json`, `repo.json` and `githooks/`, and `.github/workflows/`), anything that skips or bypasses the gate (`--no-verify`, `-n`, `commit-tree`), history rewrites and pushes to main, and `gh pr merge`, `release`, `repo delete` and `secret`. They live in the home's `settings.json` and reach a session through `claude --settings`, so they bind Harness sessions only, never other sessions in the repository.

A repository still set up the old way (`routing.yaml`, `.githooks/` and `.claude/settings.json` committed, PU until its migration) is read and checked as before.

**`/harness:doctor`** prints one line per check (`pass`, `warn` or `fail`) and exits 1 when anything fails:

| Check | Fails or warns when |
|---|---|
| `node` | Node is older than 22 (fail) |
| `claude-code` | Claude Code is older than 2.1.284 (fail); `claude` is not on PATH (warn) |
| `plugin-recorded` | `~/.harness/plugin.json` is missing or points at no plugin (fail); git hooks use a different copy (warn) |
| `routing-yaml` | not enrolled, mode off, a tier malformed, or no eval stages, which means no commit can pass (fail) |
| `layout` | `routing.yaml` is in the repository, the layout from before homes (warn: `/harness:init` moves it) |
| `spool-writable` | the metadata folder can't be written (fail); not enrolled, so there is none (warn) |
| `git-hooks` | `core.hooksPath` isn't the home's `githooks/` (something such as husky's install moved it), or a wrapper is missing, so commits outside Claude Code aren't gated (fail) |
| `permissions` | a deny rule is missing from the home's `settings.json` (warn) |
| `alias-models` | the home's settings don't pin `haiku`, `sonnet` and `opus` to their 5.5 models (warn: without the pin, Claude Code 2.1.286 runs `haiku` as Haiku 4.5) |
| `foreground` | the home's settings don't set `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, so subagents run in the background and the dispatcher can return early (warn) |
| `worktree-base` | `worktree.baseRef` isn't `head` (warn: needed only for parallel groups, M6) |
| `gitignore`, `attribution-off` | the old layout only: as before (warn) |
| `path-casing` | the working directory's letters differ in case from the disk's (warn, S6) |
| `emit-failures` | `emit-failures` in the spool counts failed writes (warn, C12) |
| `orphans` | a home whose clone is gone (warn: `harness-forget` removes it) |

Inside Claude Code it also records `harness.doctor`. The trusted-folder check from the original list is left out: Claude Code keeps trust in its own state, and a check that reads it would break the next time that format changes.

## Metadata and PU

- **The two outputs and their contract:** [EVENTS.md](EVENTS.md). `config_sha256` hashes `routing.yaml` only. **Bump the plugin version on any prompt or skill change, and freeze both during the baseline** (C16), so PU compares within one `config_sha256` + `producer.version`.
- **Into PU (K4, C14):** `pu sync` validates and quarantines each line, then pushes it through DocumentService into the central store. There is no separate local database: one hub, reached from every machine.
- **Pricing (M3):** PU prices each run from its subagent transcript, joined on `agent_id` (exact, spike S1). It records the model the transcript shows (C13), shows orchestration overhead as its own line, and flags any unattributed share above 5%.
- **Calibration (M7):** rules R1–R6 run as a `harness` rule pack on PU's `pu audit` engine, not a second rules engine. R3 needs transcripts, so it is PU-only (C11). Every accepted suggestion becomes a reviewed PR against `routing.yaml`. PU never edits a repository on its own.

## Decisions

| # | Decision | Source |
|---|---|---|
| D1 | The rubric is unchanged; the model per tier is a `routing.yaml` alias | Appendix A |
| D2 | The LLM decides, scripts record | Appendix A |
| D3 | The full eval stays: Opus evaluator, every stage available | Appendix A |
| D4 | Measure a baseline in `observe` before routing (K5: at least 30 tasks, counted from M2) | Appendix A, plan |
| D5 | Async-first parallel groups (built only if the M6 data check justifies them) | Appendix A, plan |
| D6 | The commit gate runs on every Bash call and detects commits itself | Appendix A |
| D7 | Deterministic tests only; contracts as checked-in files | Appendix A |
| D8 | The Harness owns its whole eval. The deployed and exploratory stages are **not built** for the PU pilot (see PLAN.md's won't-build list). | Appendix A, plan |
| D9 | Ships as a Claude Code plugin plus a per-repo `routing.yaml` | Appendix A |
| D10 | Two metadata outputs; reviews and visualisation belong to consumers (PU) | Appendix A |
| D11 | The evaluator runs on Opus 5.5 at every tier (C4) | plan |
| K1–K6 | PU pilot; Node; own repo, part of PU; DocumentService; baseline by count; working name | plan, settled 2026-10-06 |

## Open questions

- Whether the drive-letter casing alone (`c:` vs `C:`) triggers the worktree refusal. Test on PU before M6.
- How much context a plugin-wide Playwright MCP server costs. It is deferred with the exploratory stage, so it is not needed for the pilot.
- Whether `plan_id` is enough to stitch a plan that spans PU and DocumentService into one view. Multi-repo plans will come up naturally on the pilot; check on the first one.
