> **Built as PF-R (Harness 0.24.1), 2026-12-15,** in `src/lib/eval.ts` (`namesTaskCriterion`, `runStages`' `taskIds` option), `src/cli/harness-eval.ts` (passes `taskIds`), the rebuilt `bin/harness-eval.mjs`, and the tests in `test/eval.test.ts`. Built by Claude in a session, not as a series: this checkout is the plugin a series runs on. Calls made while building:
> - **A task's id is matched whole:** `PLAN-1.12/AC-2` is not `PLAN-1.1`'s criterion.
> - **`failed_acs` and `attribution: "task"` still read the whole failing output (R3),** so a failure naming another plan's criterion is still listed with it, as before.

# PF-R: a failure that isn't the task's gets its one rerun, in a repository whose tests are all named after criteria (Harness)

**Status:** DECIDED, 2026-12-15. Mikkel asked for it after the preflight blocked three series runs in a day ("I find it worrisome that our Preflight is breaking now. How can we fix it?"). R1–R4 are Claude's calls, and Mikkel may strike any of them at review. The PreviouslyUpcoming half (the two timing-sensitive tests) is a separate brief, PF-T, in that repository.

## Why

HQ-H H2 gave a stage one rerun when its failure "names no acceptance criterion", so that a busy machine's timeout or a scanner's file lock isn't blamed on the task.

In PreviouslyUpcoming the rerun never happens, so every load-induced flake stops the run. On 2026-12-14 and 2026-12-15 the preflight (`harness-eval --ci`, started by `pu harness series run/resume`) failed three times on two tests that pass when run alone:
- `RunWatchdogTests.The_launcher_stops_a_heartbeat_only_run` (dotnet);
- `PLAN-52.3/AC-3 …` in `lineage-shell.test.ts` (Vitest, a 30 s timeout).

Each time, the run was only started with `--no-preflight`.

## Today (facts checked 2026-12-15 on `main` at 7400708, 0.24.0)

- `runStages` (`src/lib/eval.ts:149-195`) reruns a failed stage once when `!AC_ID_ONE.test(attempt.output)` (:171). It tests the stage's **whole output**, and `AC_ID_ONE = /PLAN-\d+(?:\.\d+)+\/AC-\d+/` (:212).
- In a repository whose tests are named after criteria, the output almost always matches, whatever failed:
  - dotnet test prints skipped tests by name, e.g. `PLAN-73.3/AC-3 … [SKIP]`, and the tests around a failure carry `PLAN-n.m/AC-k` names.
  - The watchdog test's own name holds no criterion, and its failure was still not rerun.
  - The lineage test's name holds a criterion, `PLAN-52.3/AC-3`, but of a plan finished long ago, not of the task being evaluated.
- `failingTests(output)` (:225-241) already reads the failing tests' names from Vitest, node:test and dotnet test output.
- `harness-eval` takes `--task PLAN-n.m[,…]` (`src/cli/harness-eval.ts:29`, `taskIds`):
  - The evaluator's EVALUATE passes it.
  - The preflight (`--ci`, from pu) and the commit gate's own run don't.
- The H2 tests are in `test/eval.test.ts:326-405`.

## Decisions (Claude's calls; Mikkel may strike any)

- **R1. The rerun is decided by the failing tests, not the whole output.**
  - `runStages` reads `failingTests(first)`.
  - A failure blocks the rerun only when one of the failing tests' names holds the criterion of a task being evaluated: `PLAN-n.m/AC-k`, where `PLAN-n.m` is one of `taskIds`.
  - Anything else is rerun once:
    - a failing test naming another plan's criterion;
    - a failing test naming no criterion;
    - output whose failing tests can't be read.
- **R2. Without `--task`, every failure gets its one rerun.** The preflight (`--ci`) and a run with no task have no "task's own test", so no failure is the task's. `runStages` gains the task ids as an option, defaulting to none.
- **R3. Everything after the rerun stays as H2 made it:**
  - a second failure stands;
  - a pass on the rerun is a pass, recorded in `flaky` with the first attempt's failing tests, and `attribution: "environment"`;
  - `<stage>.first.log` keeps the first attempt;
  - the line reads `(failed, passed on rerun: …)`.
  - `failed_acs` and `attribution: "task"` on a failure are unchanged. They still come from the failing output's criteria.
- **R4. Release 0.24.1:** the version in `package.json`, `package-lock.json` and `.claude-plugin/plugin.json`, and a line at the top of this brief saying it was built, as HQ-H's has.

## Success criteria

- **(C1)** With `--task PLAN-1.1`, a stage whose failing test is `✖ PLAN-1.1/AC-2 shows the count` is not rerun. This is today's test, `HQ-H H2: a failure naming an acceptance criterion is never rerun`, unchanged.
- **(C2)** With `--task PLAN-1.1`, a stage that first fails on `✖ PLAN-52.3/AC-3 renders the trace` (another plan's criterion) and then passes is rerun, passes, and is recorded flaky with that test.
- **(C3)** With `--task PLAN-1.1`, a stage whose first output names `PLAN-73.3/AC-3 … [SKIP]` and `PLAN-9.9/AC-1` in passing lines, and whose only failing test, `Failed SL the real launcher kills a heartbeat-only run [3 s]`, names no criterion, is rerun and passes as flaky.
- **(C4)** With `--ci` (no task), a stage that first fails on `✖ PLAN-1.1/AC-2 shows the count` is rerun and passes as flaky.
- **(C5)** A stage that fails twice still fails, with nothing flaky, in each of C2–C4's shapes.
- **(C6)** `npm test` and `npm run typecheck` pass. Every existing test passes unedited.

## Boundaries

- In scope:
  - `src/lib/eval.ts` (`runStages`, the rerun condition and its option);
  - `src/cli/harness-eval.ts` (passing `taskIds` into `runStages`);
  - `test/eval.test.ts` (new tests);
  - the version (R4) and this brief's built line.
- Must not touch:
  - the stages' configuration (`routing.yaml`) and how stages apply to paths;
  - the marker and the gate;
  - the agents' prompts;
  - `failingTests`' patterns, unless C3's dotnet line isn't read today, and then only to read it;
  - the `eval.completed` event's schema.
- No dependency changes.

## After merge (Mikkel)

- `pu harness --update` on the work PC, so its plugin checkout has 0.24.1.
- The next preflight that meets a load flake prints `(failed, passed on rerun: …)` and goes on, instead of stopping.
