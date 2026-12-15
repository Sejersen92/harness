// harness-eval: runs routing.yaml's stages against what is staged, and is the only writer of the pass
// marker the commit gate reads. Runs the bundled bin/ script against throwaway git repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, root, validatorFor, type Line } from "./validators.ts";
import { cleanEnv, git } from "./git.ts";
import { failingTests, namesTaskCriterion } from "../src/lib/eval.ts";

type Repo = { dir: string; g: (...args: string[]) => Buffer };

const SESSION = "11111111-2222-4333-8444-555555555555";

const pass = (name: string): string => `    - { name: ${name}, run: 'node -e "process.exit(0)"' }`;
const fail = (name: string, text: string = ""): string => `    - { name: ${name}, run: 'node -e "console.log(\\"${text}\\"); process.exit(1)"' }`;

function makeRepo(stageLines: string[], { mode = "observe" }: { mode?: string } = {}): Repo {
  const dir = mkdtempSync(join(tmpdir(), "harness-eval-"));
  const g = (...args: string[]): Buffer => git(["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q");
  writeFileSync(join(dir, ".gitignore"), ".harness/\n.harness-home/\n.claude/state/\n");
  writeFileSync(join(dir, "routing.yaml"), [
    "version: 1",
    `mode: ${mode}`,
    "eval:",
    stageLines.length ? "  stages:" : "  stages: []",
    ...stageLines,
    "",
  ].join("\n"));
  g("add", "-A");
  g("commit", "-q", "-m", "init");
  return { dir, g };
}

const run = (dir: string, args: string[] = [], { session = true, extraEnv = {} }: { session?: boolean; extraEnv?: NodeJS.ProcessEnv } = {}) => {
  const env: NodeJS.ProcessEnv = { ...cleanEnv(), CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_ROOT: root, HARNESS_HOME: join(dir, ".harness-home"), ...extraEnv };
  delete env.CLAUDE_CODE_SESSION_ID;
  if (session) env.CLAUDE_CODE_SESSION_ID = SESSION;
  return spawnSync("node", [join(root, "bin", "harness-eval.mjs"), ...args], { cwd: dir, env, encoding: "utf8" });
};

const stageChange = ({ dir, g }: Repo, name: string = "a.txt", text: string = "hello\n"): void => {
  writeFileSync(join(dir, name), text);
  g("add", name);
};

const marker = (dir: string): string => join(dir, ".claude", "state", "eval-pass.json");

const events = (dir: string): Line[] => {
  const path = join(dir, ".harness", "events");
  if (!existsSync(path)) return [];
  return readdirSync(path).flatMap((f) => readFileSync(join(path, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line));
};

function assertValid(event: Line | undefined): asserts event is Line {
  assert.ok(event, "the line is missing");
  const validate = validatorFor(event);
  assert.ok(validate(event), `${event.type} does not match its schema:\n  ${describe(validate)}`);
}

test("a pass writes the marker with the staged diff's hash and HEAD, and records both events", () => {
  const repo = makeRepo([pass("build"), pass("unit")]);
  stageChange(repo);

  const result = run(repo.dir, ["--task", "PLAN-1.1"]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PASS/);
  const written = JSON.parse(readFileSync(marker(repo.dir), "utf8"));
  const diff = git(["-C", repo.dir, "diff", "--cached", "--binary"]);
  assert.equal(written.diff_sha256, createHash("sha256").update(diff).digest("hex"));
  assert.equal(written.head, git(["-C", repo.dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
  assert.deepEqual(written.task_ids, ["PLAN-1.1"]);

  const [started, completed] = events(repo.dir);
  for (const e of [started, completed]) assertValid(e);
  assert.equal(started.type, "eval.started");
  assert.equal(started.data.ci, false);
  assert.equal(completed.type, "eval.completed");
  assert.equal(completed.task_id, "PLAN-1.1");
  assert.equal(completed.data.result, "pass");
  assert.deepEqual(completed.data.stages.map((s: Line) => [s.name, s.status]), [["build", "pass"], ["unit", "pass"]]);
});

test("a failing stage stops the run: later stages are skipped, AC ids are collected, and the old pass is revoked", () => {
  const repo = makeRepo([pass("build"), fail("unit", "FAILED PLAN-1.1/AC-2 shows the count"), pass("lint")]);
  stageChange(repo);
  // An earlier pass must not survive a failing run.
  mkdirSync(join(repo.dir, ".claude", "state"), { recursive: true });
  writeFileSync(marker(repo.dir), "{}");

  const result = run(repo.dir, ["--task", "PLAN-1.1"]);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL at unit/);
  assert.match(result.stdout, /PLAN-1\.1\/AC-2 shows the count/);
  assert.equal(existsSync(marker(repo.dir)), false);
  assert.match(readFileSync(join(repo.dir, ".harness", "state", "eval", "unit.log"), "utf8"), /AC-2/);

  const completed = events(repo.dir).find((e) => e.type === "eval.completed");
  assertValid(completed);
  assert.equal(completed.data.result, "fail");
  assert.deepEqual(completed.data.stages.map((s: Line) => [s.name, s.status]), [["build", "pass"], ["unit", "fail"], ["lint", "skipped"]]);
  assert.deepEqual(completed.data.failed_acs, ["PLAN-1.1/AC-2"]);
  assert.equal(completed.data.attribution, "task");
});

test("a commit runs only the stages whose paths a staged file matches; a stage without paths always runs", () => {
  const repo = makeRepo([
    "    - { name: cli, run: 'node -e \"process.exit(0)\"', paths: ['cli/**', CHANGELOG.md] }",
    "    - { name: web, run: 'node -e \"process.exit(1)\"', paths: ['web/**'] }",
    pass("always"),
  ]);
  mkdirSync(join(repo.dir, "cli", "src"), { recursive: true });
  stageChange(repo, "cli/src/a.cs");

  const result = run(repo.dir);

  // web would fail, so a pass proves it didn't run.
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /skipped +web +no staged file under its paths/);
  assert.ok(existsSync(marker(repo.dir)));
  const completed = events(repo.dir).find((e) => e.type === "eval.completed");
  assertValid(completed);
  assert.deepEqual(completed.data.stages.map((s: Line) => [s.name, s.status]), [["cli", "pass"], ["web", "skipped"], ["always", "pass"]]);
});

test("a docs-only commit that no stage's paths match passes without building, and says so", () => {
  const repo = makeRepo(["    - { name: cli, run: 'node -e \"process.exit(1)\"', paths: ['cli/**'] }"]);
  mkdirSync(join(repo.dir, "docs"), { recursive: true });
  stageChange(repo, "docs/notes.md");

  const result = run(repo.dir);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /no stage's paths match the 1 staged file/);
  assert.ok(existsSync(marker(repo.dir)));
});

test("--ci runs every stage, paths or not", () => {
  const repo = makeRepo(["    - { name: web, run: 'node -e \"process.exit(1)\"', paths: ['web/**'] }"]);

  const result = run(repo.dir, ["--ci"]);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL at web/);
});

test("paths must be a non-empty list of globs", () => {
  const repo = makeRepo(["    - { name: cli, run: 'node -e \"process.exit(0)\"', paths: 'cli/**' }"]);
  stageChange(repo);

  const result = run(repo.dir);

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /has paths that aren't a list of globs/);
});

test("globMatch: ** spans folders or none, * stays in one folder, the whole path must match", async () => {
  const { globMatch } = await import("../src/lib/eval.ts");
  assert.ok(globMatch("cli/**", "cli/a/b/c.cs"));
  assert.ok(globMatch("**/*.md", "README.md"));
  assert.ok(globMatch("**/*.md", "docs/a/README.md"));
  assert.ok(globMatch("CHANGELOG.md", "CHANGELOG.md"));
  assert.ok(!globMatch("CHANGELOG.md", "docs/CHANGELOG.md"));
  assert.ok(!globMatch("cli/*", "cli/a/b.cs"));
  assert.ok(!globMatch("cli/**", "clients/a.cs"));
  assert.ok(globMatch("a?.txt", "ab.txt"));
  assert.ok(!globMatch("a.txt", "abtxt"), "a dot is literal");
});

test("nothing staged is refused, not passed", () => {
  const repo = makeRepo([pass("build")]);
  const result = run(repo.dir);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /nothing is staged/);
  assert.equal(existsSync(marker(repo.dir)), false);
});

test("unstaged edits and untracked files are refused and listed, since they would be tested but not committed", () => {
  const repo = makeRepo([pass("build")]);
  stageChange(repo);
  writeFileSync(join(repo.dir, "a.txt"), "edited after staging\n");
  writeFileSync(join(repo.dir, "new.txt"), "never staged\n");

  const result = run(repo.dir);

  assert.equal(result.status, 2);
  assert.match(result.stdout, /modified: a\.txt/);
  assert.match(result.stdout, /untracked: new\.txt/);
  assert.equal(events(repo.dir).length, 0);
});

test("no stages is refused: an eval of nothing would be a hollow pass", () => {
  const repo = makeRepo([]);
  stageChange(repo);
  const result = run(repo.dir);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /no eval\.stages/);
});

test("a stage that changes the working tree voids the pass", () => {
  const repo = makeRepo([`    - { name: generate, run: 'node -e "require(\\"fs\\").writeFileSync(\\"gen.txt\\", \\"x\\")"' }`]);
  stageChange(repo);

  const result = run(repo.dir);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /changed while the eval ran/);
  assert.equal(existsSync(marker(repo.dir)), false);
});

test("outside Claude Code it still gates, but records nothing and counts no failure", () => {
  const repo = makeRepo([pass("build")]);
  stageChange(repo);

  const result = run(repo.dir, [], { session: false });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(existsSync(marker(repo.dir)));
  assert.equal(events(repo.dir).length, 0);
  assert.equal(existsSync(join(repo.dir, ".harness", "emit-failures")), false);
});

test("--ci evaluates the checkout as it is and writes no marker", () => {
  const repo = makeRepo([pass("build")]);
  const result = run(repo.dir, ["--ci"]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(marker(repo.dir)), false);
  const started = events(repo.dir).find((e) => e.type === "eval.started")!;
  assert.equal(started.data.ci, true);
});

test("with the Harness off there is nothing to gate", () => {
  const repo = makeRepo([fail("build")], { mode: "off" });
  stageChange(repo);
  const result = run(repo.dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /off/);
});

// PLAN-1.1: a git hook exports GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE and GIT_PREFIX. A stage that
// inherits them runs its git commands against that repository instead of its own. harness-eval runs
// here with --ci --config, so its only git commands are the stage's; the GIT_* variables below are
// set on the harness-eval child alone and always point at a throwaway repository, never this one.

/** Everything in a repository a stray git command could rewrite: its config, refs, HEAD and index bytes. */
const snapshot = ({ dir, g }: Repo) => ({
  config: readFileSync(join(dir, ".git", "config"), "utf8"),
  refs: g("for-each-ref").toString(),
  head: readFileSync(join(dir, ".git", "HEAD"), "utf8"),
  index: createHash("sha256").update(readFileSync(join(dir, ".git", "index"))).digest("hex"),
});

test("PLAN-1.1/AC-2 a stage's git commands run in the evaluated repository, not one inherited GIT_* variables point at", () => {
  const repo = makeRepo([
    "    - { name: git-writes, run: 'git branch harness-probe && git rm -q --cached routing.yaml && git config core.bare true' }",
  ]);
  const other = makeRepo([pass("build")]);
  const before = snapshot(other);

  const result = run(repo.dir, ["--ci", "--config", "routing.yaml"], {
    session: false,
    extraEnv: {
      GIT_DIR: join(other.dir, ".git"),
      GIT_INDEX_FILE: join(other.dir, ".git", "index"),
      GIT_WORK_TREE: other.dir,
    },
  });

  const after = snapshot(other);
  assert.equal(after.config, before.config, "PLAN-1.1/AC-2 the stage rewrote the other repository's config");
  assert.equal(after.refs, before.refs, "PLAN-1.1/AC-2 the stage changed the other repository's refs");
  assert.equal(after.head, before.head, "PLAN-1.1/AC-2 the stage changed the other repository's HEAD");
  assert.equal(after.index, before.index, "PLAN-1.1/AC-2 the stage rewrote the other repository's index");
  // And the stage did run, in its own repository, so an unchanged repository above is not a vacuous pass.
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(readFileSync(join(repo.dir, ".git", "config"), "utf8"), /bare = true/);
  assert.match(repo.g("for-each-ref").toString(), /refs\/heads\/harness-probe/);
});

test("PLAN-1.1/AC-1 a stage gets no inherited GIT_* variable but GIT_CONFIG_*, and its own env is applied after", () => {
  const repo = makeRepo([
    "    - name: env-probe",
    "      run: node env-probe.cjs",
    "      env: { GIT_AUTHOR_NAME: from-the-stage, GIT_COMMITTER_NAME: only-in-the-stage }",
  ]);
  writeFileSync(join(repo.dir, "env-probe.cjs"), [
    "const fs = require(\"fs\");",
    "const seen = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^GIT_/i.test(k)));",
    "fs.writeFileSync(\"env-probe.json\", JSON.stringify(seen));",
    "",
  ].join("\n"));
  // None of these is a real repository: the values only have to be recognisable if they leak through.
  const nowhere = join(tmpdir(), "harness-no-such-repo");

  const result = run(repo.dir, ["--ci", "--config", "routing.yaml"], {
    session: false,
    extraEnv: {
      GIT_DIR: join(nowhere, ".git"),
      GIT_INDEX_FILE: join(nowhere, ".git", "index"),
      GIT_WORK_TREE: nowhere,
      GIT_PREFIX: "sub/",
      GIT_AUTHOR_NAME: "from-the-hook",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "harness.probe",
      GIT_CONFIG_VALUE_0: "kept",
    },
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  const seen = JSON.parse(readFileSync(join(repo.dir, "env-probe.json"), "utf8")) as Record<string, string>;
  assert.deepEqual(seen, {
    GIT_AUTHOR_NAME: "from-the-stage",
    GIT_COMMITTER_NAME: "only-in-the-stage",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "harness.probe",
    GIT_CONFIG_VALUE_0: "kept",
  }, "PLAN-1.1/AC-1 the stage's GIT_* environment");
});

// HQ-H H2: a failure that names no acceptance criterion is rerun once; a pass on the rerun is the environment's.

/** A stage that fails the first time it runs (printing `firstOutput`) and passes after, counted in a file outside the repository. */
function flakyStage(name: string, firstOutput: string): string {
  const scripts = mkdtempSync(join(tmpdir(), "harness-flaky-"));
  const script = join(scripts, "flaky.mjs").split("\\").join("/");
  const counter = join(scripts, "ran").split("\\").join("/");
  writeFileSync(script, [
    'import { existsSync, writeFileSync } from "node:fs";',
    `if (existsSync(${JSON.stringify(counter)})) process.exit(0);`,
    `writeFileSync(${JSON.stringify(counter)}, "1");`,
    `console.log(${JSON.stringify(firstOutput)});`,
    "process.exit(1);",
  ].join("\n"));
  return `    - { name: ${name}, run: 'node "${script}"' }`;
}

test("HQ-H H2: a stage that fails naming no criterion and passes on its rerun is a pass, recorded as the environment's", () => {
  const repo = makeRepo([pass("build"), flakyStage("unit", "✖ heatmap labels stay put (12ms)\nfile lock held by another process"), pass("lint")]);
  stageChange(repo);

  const result = run(repo.dir, ["--task", "PLAN-1.1"]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /pass\s+unit\s+\S+s {2}\(failed, passed on rerun: heatmap labels stay put\)/);
  assert.match(result.stdout, /PASS \(1 stage passed only on a rerun: the environment, not the task\)/);
  assert.ok(existsSync(marker(repo.dir)), "the pass writes the marker as any pass does");
  assert.match(readFileSync(join(repo.dir, ".harness", "state", "eval", "unit.first.log"), "utf8"), /file lock held/);

  const completed = events(repo.dir).find((e) => e.type === "eval.completed");
  assertValid(completed);
  assert.equal(completed.data.result, "pass");
  assert.equal(completed.data.attribution, "environment");
  assert.deepEqual(completed.data.flaky, [{ stage: "unit", tests: ["heatmap labels stay put"] }]);
  assert.deepEqual(completed.data.stages.map((s: Line) => [s.name, s.status, s.rerun ?? false]), [["build", "pass", false], ["unit", "pass", true], ["lint", "pass", false]]);
});

test("HQ-H H2: a failure naming an acceptance criterion is never rerun", () => {
  const repo = makeRepo([flakyStage("unit", "✖ PLAN-1.1/AC-2 shows the count (3ms)")]);
  stageChange(repo);

  const result = run(repo.dir, ["--task", "PLAN-1.1"]);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL at unit/);
  assert.doesNotMatch(result.stdout, /rerun/);
  assert.equal(existsSync(join(repo.dir, ".harness", "state", "eval", "unit.first.log")), false);
  const completed = events(repo.dir).find((e) => e.type === "eval.completed");
  assertValid(completed);
  assert.equal(completed.data.attribution, "task");
  assert.equal(completed.data.flaky, undefined);
});

test("HQ-H H2: a stage that fails twice fails as before, with no attribution and nothing flaky", () => {
  const repo = makeRepo([fail("unit", "always broken"), pass("lint")]);
  stageChange(repo);

  const result = run(repo.dir, ["--task", "PLAN-1.1"]);

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL at unit/);
  assert.match(readFileSync(join(repo.dir, ".harness", "state", "eval", "unit.first.log"), "utf8"), /always broken/, "the first attempt is kept");
  const completed = events(repo.dir).find((e) => e.type === "eval.completed");
  assertValid(completed);
  assert.equal(completed.data.result, "fail");
  assert.equal(completed.data.attribution, undefined);
  assert.equal(completed.data.flaky, undefined);
  assert.deepEqual(completed.data.stages.map((s: Line) => [s.name, s.status]), [["unit", "fail"], ["lint", "skipped"]]);
});

test("HQ-H H2: --ci reruns the same way", () => {
  const repo = makeRepo([flakyStage("unit", "not ok 3 - parses the record")]);

  const result = run(repo.dir, ["--ci"]);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /failed, passed on rerun: parses the record/);
  assert.match(result.stdout, /PASS \(1 stage passed only on a rerun: the environment, not the task\) \(ci, no marker written\)/);
});

// PF-R: the rerun is decided by the failing tests, and only the evaluated tasks' own criteria block it.

/** A stage that fails every time it runs, printing `output`, from a script file so the output can span lines. */
function brokenStage(name: string, output: string): string {
  const scripts = mkdtempSync(join(tmpdir(), "harness-broken-"));
  const script = join(scripts, "broken.mjs").split("\\").join("/");
  writeFileSync(script, `console.log(${JSON.stringify(output)});\nprocess.exit(1);\n`);
  return `    - { name: ${name}, run: 'node "${script}"' }`;
}

// C3's first attempt: dotnet names skipped and passing tests after criteria; the one failing test names none.
const DOTNET_FIRST = [
  "  Skipped PLAN-73.3/AC-3 a symbolic link to the clone is an overlap [1 ms]",
  "  Passed PLAN-9.9/AC-1 the store keeps the order [4 ms]",
  "  Failed SL the real launcher kills a heartbeat-only run [3 s]",
].join("\n");

const PF_R_SHAPES: { name: string; args: string[]; first: string; test: string }[] = [
  { name: "C2 another plan's criterion, with --task", args: ["--task", "PLAN-1.1"], first: "✖ PLAN-52.3/AC-3 renders the trace (31000ms)", test: "PLAN-52.3/AC-3 renders the trace" },
  { name: "C3 dotnet: criteria only on skipped and passing lines, with --task", args: ["--task", "PLAN-1.1"], first: DOTNET_FIRST, test: "SL the real launcher kills a heartbeat-only run" },
  { name: "C4 the task's criterion, but --ci has no task", args: ["--ci"], first: "✖ PLAN-1.1/AC-2 shows the count (3ms)", test: "PLAN-1.1/AC-2 shows the count" },
];

for (const shape of PF_R_SHAPES) {
  test(`PF-R ${shape.name}: the stage is rerun, and a pass on the rerun is recorded flaky with the failing test`, () => {
    const repo = makeRepo([flakyStage("unit", shape.first)]);
    if (!shape.args.includes("--ci")) stageChange(repo);

    const result = run(repo.dir, shape.args);

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /failed, passed on rerun/);
    assert.ok(result.stdout.includes(shape.test), `the flaky line names ${shape.test}: ${result.stdout}`);
  });

  test(`PF-R C5 ${shape.name}: a stage that fails twice still fails, with nothing flaky`, () => {
    const repo = makeRepo([brokenStage("unit", shape.first)]);
    if (!shape.args.includes("--ci")) stageChange(repo);

    const result = run(repo.dir, shape.args);

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /FAIL at unit/);
    assert.doesNotMatch(result.stdout, /passed on rerun/);
    assert.ok(existsSync(join(repo.dir, ".harness", "state", "eval", "unit.first.log")), "the first attempt is kept, so it was rerun");
  });
}

test("PF-R namesTaskCriterion: only a failing test naming an evaluated task's criterion counts", () => {
  assert.equal(namesTaskCriterion("✖ PLAN-1.1/AC-2 shows the count (3ms)", ["PLAN-1.1"]), true);
  assert.equal(namesTaskCriterion("✖ PLAN-1.12/AC-2 another task, a longer id (3ms)", ["PLAN-1.1"]), false);
  assert.equal(namesTaskCriterion("✖ PLAN-52.3/AC-3 renders the trace (3ms)", ["PLAN-1.1"]), false);
  assert.equal(namesTaskCriterion(DOTNET_FIRST, ["PLAN-73.3", "PLAN-9.9"]), false);
  assert.equal(namesTaskCriterion("✖ PLAN-1.1/AC-2 shows the count (3ms)", []), false);
  assert.equal(namesTaskCriterion("something broke, no test named", ["PLAN-1.1"]), false);
});

test("HQ-H H2: failingTests reads the failing test names of Vitest, node:test and dotnet test, at most 10, each at most 160 characters", () => {
  const output = [
    "\u001b[31m FAIL \u001b[39m app/today-v2.test.ts > heatmap > labels stay put",
    "   × keeps the legend in Inter 14ms",
    "✖ parses the record (3.2ms)",
    "not ok 7 - counts the rounds",
    "  Failed PreviouslyUpcoming.Cli.Tests.HarnessRunTests.Locks_the_file [41 ms]",
    "✔ passes anyway (1ms)",
    "✖ parses the record (3.2ms)",
  ].join("\n");
  assert.deepEqual(failingTests(output), [
    "app/today-v2.test.ts > heatmap > labels stay put",
    "keeps the legend in Inter",
    "parses the record",
    "counts the rounds",
    "PreviouslyUpcoming.Cli.Tests.HarnessRunTests.Locks_the_file",
  ]);
  assert.equal(failingTests(Array.from({ length: 14 }, (_, i) => `not ok ${i} - test ${i}`).join("\n")).length, 10);
  assert.equal(failingTests(`not ok 1 - ${"x".repeat(300)}`)[0]!.length, 160);
  assert.deepEqual(failingTests("Error: something went wrong\n  at somewhere"), []);
});
