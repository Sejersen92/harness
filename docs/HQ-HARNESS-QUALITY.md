> **Built as HQ-H (Harness 0.24.0), 2026-12-09,** in `agents/orchestrator.md` (step 1's readers and split rules, the task template's `- Readers:`, the score review's sizes, the `Kind:` line and the event rule), `agents/dispatcher.md`, `agents/evaluator.md` and `agents/impl-t1.md`–`impl-t4.md` (check commands, missing tools, `Flaky:`, `Choices:` kinds), `src/lib/plan.ts` (the Readers check in `citationVerdict`), `src/lib/eval.ts` (the rerun, `failingTests`), `src/cli/harness-eval.ts`, `src/lib/home.ts` (`checkCommand`), `src/hooks/session-start.ts`, `src/lib/tasklog.ts`, both schemas, and the tests in `test/eval.test.ts`, `test/lineage.test.ts`, `test/setup.test.ts`, `test/runtime.test.ts` and `test/orchestrator.test.ts`. Calls made while building, where the brief left room:
> - **PLAN-76.6's refusal was a joined command, not its data.** The refused "part" was the quoted `harness-emit` call joined by `;` to a command outside the allow-list. The rule against joining covers it, so no rule about `--data` was added.
> - **Check commands travel with the prompts.** Subagents don't see the session context, so the orchestrator passes the check commands to the dispatcher, and the dispatcher to every implementer, WRITE-TESTS and EVALUATE call. An implementer without them builds the same form from `routing.yaml`.
> - **A missing tool is an implementer's `ESCALATE` (rule S2), or the evaluator's FAIL**, naming the folder that needs `npm ci`, not a new dispatcher rule.
> - **The `Choices:` kind sits after the existing wording** ("Start each line with its kind…"), so PD-J's wording and its test stay as they were.
> - **The routing log's trimming** drops `eval_rounds` detail as before; a trimmed record loses `flaky` with the rest, under the existing `eval_rounds.failed_acs` label.

# HQ-H: plans name what a change breaks, flaky stages get one rerun, agents run commands as given, big tasks are split, judgement calls have a kind (Harness)

**Status:** decided by Mikkel on 2026-12-09 (H4 the same day, after the first draft; H5 is what P2's grouping by kind needs, added with HQ-P). One branch, `feat/hq-harness`, version 0.24.0. The PreviouslyUpcoming half (progress, merge description, hand-back runs) is a separate brief, HQ-P, in that repository.

## Why

SERIES-41 (IA, 2026-12-08 to 2026-12-09) ran for most of a night and handed back eight times. Six of the eight were the same stop: a change the plan asked for broke an existing test assertion that the plan's list of allowed test edits didn't name. The hand-back titles, from `<home>/handback/`:

- PLAN-103.6: "new links break test assertions PD9 doesn't list"
- PLAN-104.2: "two protected assertions I14 doesn't list, and the home page's deck link"
- PLAN-105.2: "an existing assertion PD7 doesn't list has to change"
- PLAN-106.1: "an existing test outside PD7 contradicts PD4"
- PLAN-106.1: "two test assertions can't pass with PD3 built"
- PLAN-106.2: "six gate-test assertions outside PD7 break"

Each of these could have been found at planning time by searching the code for whatever reads the changed text, address or markup. Each one cost a stop, a wait for the person, and a resumed run (H1). SERIES-40 (PLAN-96, 100–102) had six hand-backs, and all six were this same stop: PLAN-100.1, 100.2, 100.4, 100.6, 101.3 and 101.4.

The other two SERIES-41 stops were **turn limits** (H4):

- **PLAN-103.6: "implementer ran out of turns with partial edits".**
  - The task changed about 13 source files and ran on haiku, as T1, with a 30-turn limit.
  - Its last text: "The `--prefix` flag didn't set the working directory for tsc, so it ran in the repo root and found no tsconfig. I'll run it from the web app folder instead."
- **PLAN-105.3: "WRITE-TESTS hit its 60-turn limit".**
  - One criterion, AC-2, covered about 14 page groups, and each needed its own render test.
  - The hand-back itself notes: "The PLAN-76 note says to split tasks with more than 5 callers at planning; this one wasn't split." That note, from 2026-12-02, never made it into the orchestrator's instructions.

Two more problems cost turns and rounds in the same runs (H2, H3):

- **A failure with no acceptance criterion in it is always blamed on the task.** `harness-eval` stops at the first failing stage. When nothing in the output names an AC, the failure is still counted as the task's: it costs an eval round and moves the task toward rule S1. On the work PC, Heimdal and Defender scanning slow the test runners enough that tests time out at random, so some of those rounds were spent on the machine, not on the code.

  SERIES-40 shows it happening. In PLAN-101.4, `cli-test` failed on a TypeScript-only diff. The failure was in a C# file-lock test that the diff couldn't reach. The evaluator reran the eval on its own judgement, recorded as "decided: judgement: harness-eval re-run once after unrelated flaky cli-test". Its Choices line: "the second run on the same diff hash passed every stage". The rerun still counted as an eval round. H2 makes that rerun the eval runner's job, so it no longer depends on an agent's judgement and no longer costs the task a round.

  `eval.completed` can't tell the two apart: its `attribution` is `task` or `group` (`src/cli/harness-eval.ts:114`, `schema/harness.events.v1.json:347`).
- **Agents invent their own ways of calling `harness-emit`, and headless runs refuse them.** The home's allow rule is `Bash(node "<plugin>/bin/*)` (`homeAllow`, `src/lib/home.ts:244`), and the session context gives the matching form, `node "<plugin>/bin/harness-emit.mjs" <type> …` (`src/hooks/session-start.ts:23`). The runs in `<home>/runs/` show agents wrapping it instead:
  - a shell variable, `E='node C:/src/private/harness/bin/harness-emit.mjs'` and then `$E …` (about 40 calls);
  - shell functions, `j(){ node … }` and `harness-emit() { node … }`;
  - `for r in …` loops over several events;
  - the path without its quotes.
  
  None of these match the rule. Under `acceptEdits` they are refused ("This command requires approval"), and the agent spends turns retrying in yet another form. PLAN-76.6's `tests.written` was refused even in the quoted form, "The following part requires approval: node "C:/src/private/harness/bin/harness-emit.mjs" tests.written --task PLAN-76.6 --data '…'", for a reason not yet known.

  Agents run their checks the same way: in their own form instead of the stage's.
  - **`npm --prefix <folder> …`.** It is allowed, but it runs `tsc` from the wrong folder: that is the turn PLAN-103.6 lost above.
  - **`npm ci --prefix …`.** PLAN-68's lint failed because `eslint` wasn't installed, and the agent's attempt to install it was refused.
  - **A `python3 - <<EOF` heredoc**, which is refused.

  A refusal or a wrong-folder run doesn't stop the run, but each one spends turns, and running out of turns does stop it.

## H1. The planner names each task's readers, and says so while it searches

**What the orchestrator does.** At step 1 (Plan), after writing a task's scope and acceptance criteria and before scoring it, the orchestrator searches the repository for the **readers** of everything the task changes:

- **What counts as changed:** visible text, an address or route, a query parameter, markup and class names, a test id, a CSS property a contract or gate test checks, a JSON or event field, an exported name, a file's location.
- **Where it searches:**
  - the application code;
  - the tests, including snapshot files and the gate or contract tests that read CSS or markup.

  It uses the literal strings and selectors, never just file names, and leaves out dependencies and build output.
- **What it records:** every reader it finds goes into the task's new `- Readers:` field, in the task template:

  ```markdown
  - Readers:
    - app/work/work-picker.test.ts: asserts the heading "Programmes" (test, breaks: the heading becomes "Programmes and contexts")
    - app/components/NextLists.tsx: links to /work?ctx= (code, holds)
    - app/styles/contract-v2.test.ts: font sizes in .pu-v2 (test, holds)
  ```

  - Each line names the file, what it reads, whether it is code or a test, and either `holds` or `breaks: <what changes, short>`.
  - A task that changes nothing anyone reads has `- Readers: none (<why, short>)`.
  - A reader found in another task's scope is still listed. The note says which task changes it.

**What a `breaks` reader becomes.** A test reader that breaks is a test edit, and test edits are the person's call:

- Every one goes into a single item in the brief's Decisions, written the same way in every plan: `PDn Test edits allowed: <file>: <the assertion, and what it becomes>; …`. That item is cited by the criteria whose change causes the break.
- The person approves the list at the score review. In a series, it is shown in the one AskUserQuestion that lists every task, as "3 test edits", with the list in `PLAN.md`.
- In WRITE-TESTS, the evaluator may change exactly those assertions, in the listed way.

The test-edit rule itself doesn't change: any assertion change that isn't listed is still a hand-back. H1 only moves the finding to the planning stage.

A code reader that breaks is in the task's scope, or it gets its own task. A code reader that breaks only through the task's wiring needs neither (the brief's wiring rule).

**It is visible while it happens** (Mikkel's addition). The orchestrator says one line before each task's search and one after it, in the session the person is watching:

```
Reading the codebase to find what PLAN-n.m's change breaks…
PLAN-n.m: 9 readers, 3 tests expected to break (work-picker.test.ts, today-v2.test.ts, contract-v2.test.ts)
```

It says the same two lines when it re-plans at a stop (step 5), so a headless run's output shows them too.

**The intake gate checks the field.** `citationVerdict` (`src/lib/plan.ts`), or a sibling it calls, refuses a plan in which a task has no `- Readers:` field, with one line in the PD-J style:

`PLAN-n.m has no Readers. Search the code and tests for what reads what the task changes and list them under - Readers: in PLAN.md (or - Readers: none (<why>)), or ask the person.`

The gate checks only that the field is there. Whether the list is complete is checked at the score review, by the person. Like PD-J, a plan written before 0.24.0 is refused until its tasks carry the field.

**Documented:** in `agents/orchestrator.md` (step 1, the task template, step 5's re-plan, the series score review); in `docs/DESIGN.md`'s account of planning; and in the README's description of what a plan holds. Each says why the field exists: the six SERIES-41 hand-backs.

## H2. A failure that names no acceptance criterion is rerun once; a pass on the rerun is the environment's

**In `runStages`** (`src/lib/eval.ts`):

- **When the rerun happens.** A stage fails, and its output names no AC id: the same `AC_ID` match that fills `failed_acs` finds nothing. The stage then runs once more, at once, with the same command, folder and timeout. A failure that names an AC is never rerun: it is the task's own test speaking.
- **When the rerun passes:**
  - The stage counts as passed, and the stages after it run as usual.
  - The stage's entry in `stages[]` keeps `status: "pass"` and gains `"rerun": true`. Readers must ignore unknown fields (EVENTS.md, "Readers must ignore unknown types and fields").
  - The first attempt's output is kept as `<stage>.first.log`, beside `<stage>.log`.
- **When the rerun fails too,** that is the stage's result, exactly as today. Nothing else changes, and there is no third attempt.
- **Every stage is covered:** build, test and lint alike, and timeouts. A deterministic failure costs one extra run of that one stage. That is the price of not charging the task for the machine.

**In `eval.completed`** (`src/cli/harness-eval.ts`), and in the routing log's `eval_rounds` (`src/lib/tasklog.ts`):

- **A run that passed only because of a rerun:**
  - `result: "pass"`;
  - `attribution: "environment"`;
  - a new `flaky: [{ "stage": "<name>", "tests": ["<test name>", …] }]`, one entry per rerun stage that passed.
- **`tests` holds the names of the tests that failed in the first attempt**, read from its output:
  - Vitest's `FAIL <file> > <name>` and `× <name>`;
  - node:test's `not ok <n> - <name>`;
  - `dotnet test`'s `Failed <name> [`.

  At most 10 names, each cut to 160 characters. Output in none of these forms gives `"tests": []`, and the person reads `<stage>.first.log`.
- **Everything else is unchanged.** `attribution` stays `task` when a failure names an AC, and `group` for a parallel group (C5). With neither, it is absent.

**The schema change:**

- `attribution` gains `"environment"` in `schema/harness.events.v1.json` and `schema/routing-log.v1.json`.
- `flaky` is added as an optional field.
- `docs/EVENTS.md`'s `eval.completed` row lists both.

**The output** names the rerun and its tests, so the person sees it in the run:

```
  pass    previouslyupcoming-test  212.4s  (failed, passed on rerun: today-v2.test.ts > heatmap labels stay put)
harness-eval: PASS (1 stage passed only on a rerun: the environment, not the task) - …
```

**The dispatcher** counts a round with `attribution: "environment"` as a pass: no `eval_fail` redispatch, no step toward rule S1. Its report lists each flaky test under the task, so the orchestrator's report (step 6) can pass them on: "flaky, not the task's: …".

`--ci` follows the same rule.

## H3. Agents run `harness-emit` and their checks in the forms they are given

**The forms.** `agents/orchestrator.md` and `agents/dispatcher.md` each get one short rule, next to the existing "Run `harness-emit` exactly as your prompt gives it" (`agents/dispatcher.md:103`, `agents/orchestrator.md:325`):

> Each event is its own Bash call: `node "<the path the session context gives>/harness-emit.mjs" <type> --task|--plan <id> --data '<json>'`, with the path in double quotes, exactly as given. Never put it in a shell variable, a function, a loop, a pipe or a heredoc, and never join two events with `;`, `&&` or a newline. A headless run's allow-list matches only that form, and anything else is refused. When a call is refused, don't try another form: report it, as rule S3 says.

The examples already in the files show this form with the path left out (`harness-emit <type> …`). A one-line note above the first example in each file says that `harness-emit` there stands for the quoted command from the session context.

**PLAN-76.6's refusal.** Find out, from that run's transcript in `<home>/runs/`, why the quoted form was refused:

- If something in `--data` caused it (a character, its length, a line break), add what the data may not hold to the rule, as the "no apostrophes" note in `agents/dispatcher.md:36` already does.
- If the fix needs a new flag or a change to the allow rule, that is a hand-back.

**The test,** in `test/setup.test.ts` beside "the checks U1's first acceptance run was refused are allowed", using its `allowedBy` helper and `homeAllow`:

1. Every `harness-emit …` example in `agents/*.md`, with `harness-emit` replaced by the session context's quoted form (as `src/hooks/session-start.ts` builds it), is allowed.
2. The forms seen in the runs are not allowed: the `E='node …'` / `$E …` variable, the `j(){ node …; }` function, a `for r in …` loop, and the unquoted path. This test documents why the rule exists. If one of them ever becomes allowed, the rule can be relaxed.

`test/orchestrator.test.ts` checks that both agent files carry the rule's key sentence.

**Checks run the way the eval stages run.**
- **The session context names each check.** It already names `harness-emit`. Now it also gives every eval stage in `routing.yaml` as a ready check: the stage's name, its folder and its exact command, in a form the home's allow-list allows (`stageRules`, `src/lib/home.ts:203`). For example: `previouslyupcoming-lint: cd "C:/src/private/previouslyupcoming/previouslyupcoming" && npm run lint`.
- **The agents use only those.** `agents/impl-t1.md`–`impl-t4.md` and `agents/evaluator.md` say: run a check as the session context gives it, from its folder. Never use `--prefix` to reach another folder: tools like `tsc` then read the wrong folder's config, as PLAN-103.6's did. Never write a Python or shell script to check something: use node, or the Read and Grep tools.
- **A missing tool is a stop, not a job.** Output such as "'eslint' is not recognized", "Cannot find module" or no `node_modules` is reported as rule S3 with the folder that needs `npm ci`. The agent never installs it, because installing packages is outside what an agent may do (the package rule).
- **The test** (in `test/setup.test.ts`, with `allowedBy`): every check form the session context prints for a sample `routing.yaml` is allowed. A hook test in `test/runtime.test.ts` checks that the context lists each stage.

## H4. A task too big for its agent's turns is split at planning

Both SERIES-41 turn-limit stops were tasks that were too big, and their size was visible in the plan. The agents' limits are fixed in their definitions: `maxTurns` is 30 for impl-t1, 60 for impl-t2 and the evaluator, and 80 for impl-t3.

**The split rule**, in `agents/orchestrator.md` step 1 next to "split rather than round up". A task is split when any one of these is true:

- **it changes more than 5 files beyond its wiring.** H1's `- Readers:` with `breaks` count too, because each is a file someone has to edit;
- **it has more than 8 acceptance criteria;**
- **one criterion needs more than 5 separate tests**, such as one per page, route or section, the way PLAN-105.3/AC-2 needed 14. That criterion is split across tasks, by group.

Splitting is always into tasks that each pass their own eval. A task that can't be split, because its changes only compile together, keeps its size, and its section says why. The orchestrator then raises its tier to one with more turns and records the override with that reason. This is the one case where a tier is raised for size: "never raise a tier to be safe" still holds otherwise.

**T1 stays small.** A T1 task (haiku, 30 turns) touches at most 3 files beyond its wiring. PLAN-103.6 was T1 with about 13. Anything larger scores at least T2. This goes into `agents/orchestrator.md`, as a planning rule beside the rubric, not into the rubric skill's scores.

**Visible at the score review.** For each task, the one AskUserQuestion shows its file count, criteria count and the number of tests it expects. A task the orchestrator kept whole despite a threshold is marked "kept whole: <why>".

**When a turn limit still stops a task,** the hand-back says which threshold it was near, and suggests the split as option (a): the plan's next revision with the task divided, keeping what is already written. Splitting is a change to the plan, so it stays the person's call, under any mandate.

## H5. A judgement record names its kind

HQ-P groups the merge description's judgement calls by kind, with a count for each (Mikkel's addition to P2). SERIES-41 alone recorded 183 of them. Their reasons are free text, such as "ran tsc --noEmit directly for AC-4" or "archived contexts mocked both ways", so pu can't sort them reliably on its own. The agent that makes the choice knows its kind, so the record says it.

- **The JUDGEMENT template** (`agents/orchestrator.md`, PD-J H2) gains one line, right under the heading: `Kind: <kind>`. The kind is one of this fixed list:

  | Kind | The choice was about |
  |---|---|
  | `reading` | how a criterion, the brief or a decision was read |
  | `test` | how a test is written, where it goes, its helpers, mocks and guards |
  | `check` | how the work was verified: which command, what counts as passing |
  | `wording` | visible text, names, markup |
  | `structure` | where code lives, a signature, a data shape |
  | `scope` | something left unchanged, left out or deferred |
  | `environment` | the tools, the machine, a flaky run |

- **The `Choices:` lines** of implementers and the evaluator carry the kind first: `- test: <what>, <the options>, <the one taken>, <why>`. The orchestrator copies it into the record. A choice that fits no kind is `reading`: deciding what the brief meant is what most open choices come down to.
- **The event is unchanged.** `decided: judgement: <the choice, short>` keeps its form, so PU's `Classify` reads it as before. The kind lives in the record, which pu already opens for the reason (`JudgementCalls`, `HarnessSeries.cs`).
- **Test:** `test/orchestrator.test.ts` checks that the template has the `Kind:` line, that the seven kinds are listed, and that the `Choices:` form in the agent files starts with a kind.

## Constraints

- **The test-edit rule:** a set-up or helper in an existing test may change where a decision in this brief changes structure, with its assertions unchanged, and is listed in the PR. Changing an assertion is a hand-back.
- **Existing tests expected to break**, all through set-ups or fixtures, with their assertions unchanged:
  - `test/runtime.test.ts`, `test/intake.test.ts` and `test/lineage.test.ts` build `PLAN.md` fixtures and run them through the intake gate. With H1's check, each fixture task needs a `- Readers:` line (`- Readers: none (fixture)` is enough).
  - `test/orchestrator.test.ts:420`: the task-template section gains the `- Readers:` field. Its assertions (the `AC-1 (PD1)` line, `(C3, PD1)`) hold.
- **Expected to hold:**
  - `test/eval.test.ts:108`: an AC-naming failure is never rerun, and `attribution` stays `task`.
  - The deterministic no-AC failures in `test/eval.test.ts:143` ("--ci runs every stage") and `test/ci.test.ts:68` fail twice and still print `FAIL at …`. They take one extra run of a stage that exits at once.
- **New tests**, in the existing files:
  - **H1:** the gate's refusal and its line; `none (<why>)` accepted.
  - **H2:**
    - a stage that fails once and then passes, through a counter file, gives `pass`, `rerun: true`, `attribution: "environment"`, `flaky` with the parsed names, and a `.first.log`;
    - an AC-naming failure is not rerun;
    - a twice-failing stage gives today's result;
    - the schema accepts `environment` and `flaky`.
  - **H3:** as above.
  - **H5:** as above.
  - **H4:** the instructions carry the split thresholds and the turn-limit hand-back's estimate; `test/orchestrator.test.ts`.
- **Must not touch:**
  - the mandate levels, hard stops and budget (MD-H);
  - the PD id rules (PD-J);
  - the commit gate's marker;
  - the deny rules.
- `bin/` is rebuilt (`npm run check:bin`), and the version goes to 0.24.0 in `package.json` and wherever the release test reads it.

## What downstream reads (PreviouslyUpcoming pu and web)

- **`- Readers:`** in each task's section of `PLAN.md`: lines of `<file>: <what it reads> (code|test, holds|breaks: …)`, or `none (<why>)`. pu does not read it yet.
- **`attribution: "environment"`** and **`flaky[]`** in `eval.completed` and in the routing log's `eval_rounds`. pu syncs the routing log as written. Showing a flaky round in Cost or on the series page is HQ-P's to decide, not this brief's.
- **`Kind: <kind>`** on the line under a `JUDGEMENT-*.md` record's heading, one of the seven in H5. A record from before 0.24.0 has none.
- **`stages[].rerun`**: optional, true only on a stage that passed on its rerun.

## Out of scope

- Fixing the flaky tests themselves. H2 names them, and the person decides which ones get fixed.
- An event or a pu display for the readers search. The two lines in the session are the visible part for now.
- Installing dependencies before a run. A missing tool now stops with the folder named (H3); whether pu checks this at a run's start is HQ-P's or a later brief's.
- Raising the agents' turn limits. H4 makes tasks fit them instead; a limit can be raised later if split tasks still run out.
- Everything in HQ-P: run progress, the merge description and its parts, judgement-call kinds, the machine and start of a hand-back run.

## Sources

- **Hand-backs:**
  - `~/.harness/repos/previouslyupcoming-3dd629dc/handback/PLAN-103.6`, `PLAN-104.2`, `PLAN-105.2`, `PLAN-105.3`, `PLAN-106.1` and `PLAN-106.2` (the `HANDBACK-*.md` titles);
  - the series record `series/SERIES-41.json`.
- **SERIES-40 flaky rerun:** PLAN-101.4, the judgement record and the evaluator's Choices line, in `runs/PLAN-101-*.jsonl`.
- **Refused calls:** `~/.harness/repos/previouslyupcoming-3dd629dc/runs/*.jsonl`, searched on 2026-12-09:
  - the `harness-emit` command forms;
  - the "requires approval" results, including PLAN-76.6's at `PLAN-76-20261202T*.jsonl`.
- **Harness code:**
  - `src/cli/harness-eval.ts`;
  - `src/lib/eval.ts` (`runStages`);
  - `src/lib/home.ts:244` (`homeAllow`);
  - `src/hooks/session-start.ts:23`;
  - `schema/harness.events.v1.json:347`;
  - `test/setup.test.ts:341` (`allowedBy`);
  - `agents/orchestrator.md`, `agents/dispatcher.md`;
  - the format and the gate-line style of `docs/PD-JUDGEMENT.md`.
