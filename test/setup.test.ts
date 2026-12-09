// harness-doctor, harness-init (enrol) and harness-forget against throwaway repositories: what doctor
// finds in a bare one, that enrolling writes nothing into the repository and leaves one doctor passes,
// that the repository's own hooks keep running after the Harness's, and that forget puts it all back.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoHome } from "../src/lib/config.ts";
import { checkCommand, detectStages, homeAllow, homeDeny, stagesIn } from "../src/lib/home.ts";
import { checks, type CheckResult } from "../src/lib/setup.ts";
import { root } from "./validators.ts";
import { cleanEnv, spawnGit } from "./git.ts";

/** A routing.yaml whose one stage passes, so a commit's eval is quick and certain. */
const PASSING = [
  "version: 1",
  "mode: observe",
  "tiers:",
  "  T1: { max_score: 2,  agent: impl-t1, model: sonnet, effort: low }",
  "  T2: { max_score: 6,  agent: impl-t2, model: sonnet, effort: medium }",
  "  T3: { max_score: 9,  agent: impl-t3, model: sonnet, effort: high }",
  "  T4: { max_score: 12, agent: impl-t4, model: opus,   effort: medium }",
  "eval:",
  "  stages:",
  `    - { name: build, run: 'node -e "process.exit(0)"' }`,
  "",
].join("\n");

/** A repository with one commit, and a scratch ~/.harness outside it holding the plugin record. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "harness-setup-"));
  const harnessHome = mkdtempSync(join(tmpdir(), "harness-setup-home-"));
  writeFileSync(join(harnessHome, "plugin.json"), JSON.stringify({ root, version: "test" }));
  const env: NodeJS.ProcessEnv = {
    ...cleanEnv(), CLAUDE_PROJECT_DIR: dir, HARNESS_HOME: harnessHome,
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    spawnGit(["-C", dir, "-c", "core.autocrlf=false", ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  git(["init", "-q"]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "eslint", test: "vitest run", build: "next build", dev: "next dev" } }));
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "init"]);
  const run = (name: string, ...args: string[]) => spawnSync("node", [join(root, "bin", `${name}.mjs`), ...args], { cwd: dir, env, encoding: "utf8" });
  const setting = (key: string): string | null => {
    const result = git(["config", "--get", key]);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  return { dir, harnessHome, git, run, setting };
}

/** Points HARNESS_HOME at the test's scratch folder for code run in this process, never the machine's. */
function useHarnessHome(t: TestContext, harnessHome: string): void {
  const previous = process.env.HARNESS_HOME;
  process.env.HARNESS_HOME = harnessHome;
  t.after(() => (previous === undefined ? delete process.env.HARNESS_HOME : (process.env.HARNESS_HOME = previous)));
}

const status = (results: CheckResult[], name: string): CheckResult["status"] | undefined => results.find((r) => r.name === name)?.status;

test("doctor on a bare repository says it is not enrolled, and checks no layout it doesn't have", () => {
  const { run } = makeRepo();
  const result = run("harness-doctor");

  assert.equal(result.status, 1);
  assert.match(result.stdout, /fail\s+routing-yaml\s+not enrolled: there is no \S+routing\.yaml \(\/harness:init enrols the repository\)/);
  assert.match(result.stdout, /warn\s+spool-writable\s+not enrolled/);
  assert.doesNotMatch(result.stdout, /git-hooks|gitignore|permissions/);
});

test("init's dry run lists every change and makes none", (t) => {
  const { dir, harnessHome, git, run, setting } = makeRepo();
  useHarnessHome(t, harnessHome);
  const result = run("harness-init");

  assert.equal(result.status, 0);
  assert.match(result.stdout, /dry run: nothing is changed/);
  assert.match(result.stdout, /routing\.yaml \(mode observe; stages: lint, test, build\)/);
  assert.match(result.stdout, /git config core\.hooksPath \S+\/githooks in this clone \(it was unset/);
  assert.equal(existsSync(repoHome(dir)), false, "no home yet");
  assert.equal(setting("core.hooksPath"), null);
  assert.equal(git(["status", "--porcelain", "--ignored"]).stdout, "");
});

test("init --apply enrols with nothing in the repository, doctor passes, and again has nothing to do", (t) => {
  const { dir, harnessHome, git, run, setting } = makeRepo();
  useHarnessHome(t, harnessHome);
  const home = repoHome(dir);

  const applied = run("harness-init", "--apply");
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);

  const routing = readFileSync(join(home, "routing.yaml"), "utf8");
  assert.match(routing, /mode: observe/);
  assert.match(routing, /name: test\n\s+run: npm run test/);
  assert.doesNotMatch(routing, /npm run dev/);
  assert.match(routing, /strip_ai_attribution: false/);
  assert.equal(JSON.parse(readFileSync(join(home, "repo.json"), "utf8")).repo_dir, dir);

  const settings = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
  assert.deepEqual(settings.permissions.deny, homeDeny(home));
  assert.ok(settings.permissions.deny.every((rule: string) => !rule.startsWith("Write(")), "Edit rules only (S9)");
  // U1, H2: the allow-list a headless run needs, from this repository's stages and this plugin's folder.
  const allow: string[] = settings.permissions.allow;
  assert.ok(allow.includes(`Bash(node "${root.replace(/\\/g, "/")}/bin/*)`), "the plugin's own scripts, by path");
  assert.ok(allow.includes("Bash(npm run test*)"), "the detected test stage");
  assert.ok(allow.includes("Bash(git -C *)") && allow.includes("Bash(git commit *)"));
  assert.ok(!allow.includes("Bash(node *)"), "never node *, which allows node -e");
  assert.ok(!allow.some((rule) => /\b(push|gh|az|vercel)\b/.test(rule)), "nothing outward: pu pushes, after a DONE");
  for (const rule of ["Bash(gh *)", "Bash(az *)", "Bash(vercel *)", "Bash(git push -f*)", "Bash(git push *:main*)"]) assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.equal(settings.worktree.baseRef, "head");
  assert.deepEqual(settings.env, {
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  }, "each policy alias is pinned to its 5.5 model, and subagents run in the foreground");

  assert.deepEqual(readdirSync(join(home, "githooks")).sort(), ["commit-msg", "harness", "post-commit", "pre-commit"]);
  assert.equal(setting("core.hooksPath"), join(home, "githooks").replace(/\\/g, "/"));
  assert.equal(setting("harness.previousHooksPath"), "", "it was unset, and that is remembered");
  assert.match(readFileSync(join(harnessHome, "spools.json"), "utf8"), /"metadata_dir"/);

  const results = checks(dir, { pluginRoot: root, claudeVersion: "2.1.285 (Claude Code)" });
  assert.deepEqual(results.filter((r) => r.status !== "pass").map((r) => r.name), [], JSON.stringify(results, null, 1));

  assert.equal(git(["status", "--porcelain", "--ignored"]).stdout, "", "nothing in the repository, ignored files included");
  assert.match(run("harness-init").stdout, /nothing to do/);
});

test("a repository set up the old way keeps its routing.yaml when it is enrolled; the copy moves, nothing is deleted", (t) => {
  const { dir, harnessHome, run } = makeRepo();
  useHarnessHome(t, harnessHome);
  writeFileSync(join(dir, "routing.yaml"), PASSING.replace("mode: observe", "mode: route"));

  const applied = run("harness-init", "--apply");
  assert.equal(applied.status, 0, applied.stdout);
  assert.match(applied.stdout, /copy routing\.yaml into \S+ \(the repository's copy is left as it is\)/);
  assert.match(readFileSync(join(repoHome(dir), "routing.yaml"), "utf8"), /mode: route/);
  assert.ok(existsSync(join(dir, "routing.yaml")), "the repository's own copy is not touched");
});

test("the repository's own hooks still run, after the Harness's, and a failing one stops the commit", (t) => {
  const { dir, harnessHome, git, run, setting } = makeRepo();
  useHarnessHome(t, harnessHome);
  // Its own hooks, the way husky keeps them: a folder named by core.hooksPath, relative to the tree.
  mkdirSync(join(dir, ".husky"));
  const log = join(harnessHome, "husky.log");
  writeFileSync(join(dir, ".husky", "pre-commit"), `#!/bin/sh\necho pre-commit >> "${log.replace(/\\/g, "/")}"\n[ "$HUSKY_FAIL" = "1" ] && exit 1\nexit 0\n`);
  writeFileSync(join(dir, ".husky", "pre-push"), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(dir, ".husky", "h"), "# a helper, not a hook\n");
  for (const f of ["pre-commit", "pre-push", "h"]) chmodSync(join(dir, ".husky", f), 0o755);
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "husky"]);
  git(["config", "core.hooksPath", ".husky"]);
  // A routing.yaml whose eval passes, already in the home, which enrolment keeps.
  mkdirSync(repoHome(dir), { recursive: true });
  writeFileSync(join(repoHome(dir), "routing.yaml"), PASSING);

  // Commits here are gated: this is the branch the Harness is started on.
  const applied = run("harness-init", "--apply", "--branch", git(["branch", "--show-current"]).stdout.trim());
  assert.match(applied.stdout, /then the repository's own pre-commit, pre-push/);
  assert.equal(setting("harness.previousHooksPath"), ".husky");
  assert.deepEqual(readdirSync(join(repoHome(dir), "githooks")).sort(), ["commit-msg", "harness", "post-commit", "pre-commit", "pre-push"], "its helper file is not taken for a hook");

  writeFileSync(join(dir, "a.txt"), "one\n");
  git(["add", "a.txt"]);
  const committed = git(["commit", "-q", "-m", "change\n\nCo-Authored-By: Claude <noreply@anthropic.com>"]);
  assert.equal(committed.status, 0, committed.stdout + committed.stderr);
  assert.match(committed.stderr, /running harness-eval now/, "the Harness's gate ran");
  assert.equal(readFileSync(log, "utf8").trim(), "pre-commit", "and then the repository's own hook");
  assert.match(git(["log", "-1", "--format=%B"]).stdout, /Co-Authored-By: Claude/, "a home leaves the message alone by default");

  writeFileSync(join(dir, "a.txt"), "two\n");
  git(["add", "a.txt"]);
  const refused = git(["commit", "-q", "-m", "refused"], { HUSKY_FAIL: "1" });
  assert.notEqual(refused.status, 0, "the repository's failing hook stops the commit");
});

test("outside Claude Code, only Harness branches are gated; any other commit goes straight through", (t) => {
  const { dir, harnessHome, git, run } = makeRepo();
  useHarnessHome(t, harnessHome);
  const main = git(["branch", "--show-current"]).stdout.trim();
  // An eval that always fails, so a gated commit can't pass and an ungated one shows it was never asked.
  mkdirSync(repoHome(dir), { recursive: true });
  writeFileSync(join(repoHome(dir), "routing.yaml"), PASSING.replace('process.exit(0)', 'process.exit(1)'));
  git(["switch", "-q", "-c", "feat/harness-work"]);
  const applied = run("harness-init", "--apply", "--branch", "feat/harness-work");
  assert.match(applied.stdout, /mark feat\/harness-work as a Harness branch/);
  assert.match(applied.stdout, /pass\s+git-hooks\s+.*commits are gated on feat\/harness-work/);

  writeFileSync(join(dir, "a.txt"), "one\n");
  git(["add", "a.txt"]);
  const gated = git(["commit", "-q", "-m", "on the Harness branch"]);
  assert.notEqual(gated.status, 0, "a Harness branch's commit needs a passing eval");
  assert.match(gated.stderr, /running harness-eval now/);

  git(["stash", "-q"]);
  git(["switch", "-q", main]);
  git(["stash", "pop", "-q"]);
  git(["add", "a.txt"]);
  const hotfix = git(["commit", "-q", "-m", "a hand fix on another branch"]);
  assert.equal(hotfix.status, 0, hotfix.stderr);
  assert.doesNotMatch(hotfix.stderr, /harness-eval/, "the eval was never run");
});

test("inside Claude Code, a commit on a branch not recorded yet is gated too", (t) => {
  // A branch is recorded as a Harness branch only after its first commit (post-commit), and the
  // in-session gate reads the session's project, which a `cd other-repo && git commit` leaves. So
  // without this, a session's first commit on a new branch went through unevaluated.
  const { dir, harnessHome, git, run } = makeRepo();
  useHarnessHome(t, harnessHome);
  mkdirSync(repoHome(dir), { recursive: true });
  writeFileSync(join(repoHome(dir), "routing.yaml"), PASSING.replace('process.exit(0)', 'process.exit(1)'));
  git(["switch", "-q", "-c", "feat/harness-work"]);
  run("harness-init", "--apply", "--branch", "feat/harness-work");
  git(["switch", "-q", "-c", "fix/brand-new"]);

  writeFileSync(join(dir, "a.txt"), "one\n");
  git(["add", "a.txt"]);
  const first = git(["commit", "-q", "-m", "first commit on a new branch"], { CLAUDE_CODE_SESSION_ID: "11111111-2222-4333-8444-555555555555" });
  assert.notEqual(first.status, 0, "the failing eval stops it");
  assert.match(first.stderr, /running harness-eval now/);
});

test("a Harness session's branch becomes a Harness branch, and deleted branches drop off the list", (t) => {
  const { dir, harnessHome, git, run } = makeRepo();
  useHarnessHome(t, harnessHome);
  mkdirSync(repoHome(dir), { recursive: true });
  writeFileSync(join(repoHome(dir), "routing.yaml"), PASSING);
  git(["switch", "-q", "-c", "old"]);
  run("harness-init", "--apply", "--branch", "old");
  git(["switch", "-q", "-c", "next"]);
  git(["branch", "-q", "-D", "old"]);

  const env: NodeJS.ProcessEnv = { ...cleanEnv(), CLAUDE_PROJECT_DIR: dir, HARNESS_HOME: harnessHome, CLAUDE_PLUGIN_ROOT: root };
  const start = spawnSync("node", [join(root, "bin", "hook-session-start.mjs")], { cwd: dir, env, input: "{}", encoding: "utf8" });
  assert.equal(start.status, 0, start.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(repoHome(dir), "repo.json"), "utf8")).harness_branches, ["next"]);
});

test("forget puts the clone back as it was, and its dry run changes nothing", (t) => {
  const { dir, harnessHome, git, run, setting } = makeRepo();
  useHarnessHome(t, harnessHome);
  git(["config", "core.hooksPath", ".husky"]);
  run("harness-init", "--apply");
  const home = repoHome(dir);
  assert.ok(existsSync(home));

  const dry = run("harness-forget");
  assert.match(dry.stdout, /dry run/);
  assert.match(dry.stdout, /git config core\.hooksPath "\.husky"/);
  assert.match(dry.stdout, /Not removed: what PU has already received/);
  assert.ok(existsSync(home), "a dry run deletes nothing");

  const forgot = run("harness-forget", "--yes");
  assert.equal(forgot.status, 0, forgot.stdout);
  assert.equal(existsSync(home), false);
  assert.equal(setting("core.hooksPath"), ".husky", "core.hooksPath is what it was before enrolment");
  assert.equal(setting("harness.previousHooksPath"), null);
  assert.doesNotMatch(readFileSync(join(harnessHome, "spools.json"), "utf8"), /"metadata_dir"/);
  assert.equal(git(["status", "--porcelain", "--ignored"]).stdout, "");
  assert.match(run("harness-forget").stdout, /nothing to do: this repository is not enrolled/);
});

test("forget --all removes every home, orphans included, and unsets a hooksPath that was unset", (t) => {
  const first = makeRepo();
  useHarnessHome(t, first.harnessHome);
  first.run("harness-init", "--apply");
  // An orphan: a home whose clone has gone.
  const orphan = join(first.harnessHome, "repos", "gone-00000000");
  mkdirSync(orphan, { recursive: true });
  writeFileSync(join(orphan, "repo.json"), JSON.stringify({ schema: "harness.repo/v1", repo_dir: join(tmpdir(), "no-such-clone"), enrolled: "2026-10-08T00:00:00Z" }));
  assert.equal(status(checks(first.dir, { pluginRoot: root, claudeVersion: "2.1.285" }), "orphans"), "warn");

  const forgot = first.run("harness-forget", "--all", "--yes");
  assert.equal(forgot.status, 0, forgot.stdout);
  assert.match(forgot.stdout, /forgot 2 repository/);
  assert.deepEqual(readdirSync(join(first.harnessHome, "repos")), []);
  assert.equal(first.setting("core.hooksPath"), null, "it was unset before, so it is unset again");
});

test("stages are found for npm scripts and for a .NET test project", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-stages-"));
  mkdirSync(join(dir, "cli", "Thing.Tests"), { recursive: true });
  writeFileSync(join(dir, "cli", "Thing.Tests", "Thing.Tests.csproj"), "<Project />");
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "package.json"), JSON.stringify({ scripts: { build: "next build", lint: "eslint" } }));

  assert.deepEqual(detectStages(dir), [
    { name: "cli-build", run: "dotnet build cli/Thing.Tests --nologo -v q" },
    { name: "cli-test", run: "dotnet test cli/Thing.Tests --no-build --nologo" },
    { name: "web-lint", run: "npm run lint", cwd: "web" },
    { name: "web-build", run: "npm run build", cwd: "web" },
  ]);
});

test("stages run a package.json script with the package manager the repository uses, not always npm", () => {
  const stage = (files: Record<string, string>, pkg: Record<string, unknown> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "harness-pm-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "eslint" }, ...pkg }));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
    return detectStages(dir)[0].run;
  };
  assert.equal(stage({}), "npm run lint", "nothing says otherwise: npm");
  assert.equal(stage({ "pnpm-lock.yaml": "" }), "pnpm run lint");
  assert.equal(stage({ "yarn.lock": "" }), "yarn run lint");
  assert.equal(stage({ "bun.lock": "" }), "bun run lint");
  assert.equal(stage({ "package-lock.json": "{}" }, { packageManager: "pnpm@11.8.0" }), "pnpm run lint", "the packageManager field wins over a stray lock file");

  // A workspace member has no lock file of its own: the root's decides.
  const dir = mkdtempSync(join(tmpdir(), "harness-pm-ws-"));
  writeFileSync(join(dir, "pnpm-lock.yaml"), "");
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "package.json"), JSON.stringify({ scripts: { build: "next build" } }));
  assert.deepEqual(detectStages(dir), [{ name: "web-build", run: "pnpm run build", cwd: "web" }]);
});

test("an old Claude Code fails the doctor; a missing one only warns", () => {
  const { dir } = makeRepo();
  assert.equal(status(checks(dir, { pluginRoot: root, claudeVersion: "2.1.236 (Claude Code)" }), "claude-code"), "fail");
  assert.equal(status(checks(dir, { pluginRoot: root, claudeVersion: null }), "claude-code"), "warn");
});

test("each eval stage is allowed by its exact command, and again with its env in front", () => {
  const allow = homeAllow(String.raw`C:\tools\harness`, [
    { run: "dotnet test DocumentService.sln --no-build --nologo" },
    { run: "npm run build", env: { ALLOW_LOCAL_UPSTREAM: 1 } },
  ]);
  assert.ok(allow.includes('Bash(node "C:/tools/harness/bin/*)'));
  assert.ok(allow.includes("Bash(dotnet test DocumentService.sln --no-build --nologo*)"));
  assert.ok(allow.includes("Bash(npm run build*)"));
  assert.ok(allow.includes("Bash(ALLOW_LOCAL_UPSTREAM=1 npm run build*)"));
  assert.equal(allow.length, new Set(allow).size, "no rule twice");
});

/** Whether Claude Code would allow a command under these rules: every part of it matches one, `*` matching anything. */
function allowedBy(rules: readonly string[], command: string): boolean {
  const patterns = rules.filter((r) => r.startsWith("Bash(")).map((r) =>
    new RegExp(`^${r.slice(5, -1).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "s"));
  // Split at && || ; | outside quotes, as Claude Code splits a compound command before matching each part.
  const parts = command.match(/(?:"[^"]*"|'[^']*'|[^"'&|;])+/g) ?? [];
  return parts.map((part) => part.trim().replace(/\s*2>$/, "").replace(/\s*2>&1$/, "")).filter((p) => p && p !== "1")
    .every((part) => patterns.some((p) => p.test(part)));
}

test("the checks U1's first acceptance run was refused are allowed; node -e and unknown commands still are not", () => {
  // harness-scratch's one stage, and what its agents ran on 2026-10-28 (PLAN-8, six permission denials).
  const allow = homeAllow(String.raw`C:\src\privateProjects\harness`, [{ run: "npm run test" }]);
  for (const command of [
    "cd C:/src/privateProjects/harness-scratch/test/fixtures; head -c 1500 notes.v1.json; echo; echo ----; head -c 1500 notes.v2.json",
    "node --test C:/src/privateProjects/harness-scratch/test/tags.test.js 2>&1 | grep -E \"^not ok|^ok\" | head -40",
    "node --test C:/src/privateProjects/harness-scratch/test/tags.test.js",
    "npm --prefix C:/src/privateProjects/harness-scratch test",
    "npm test",
    "git log --oneline -2 && git show --stat HEAD | tail -5 && git status --short && npm test 2>&1 | tail -8 && printf -- '---\\n' && git diff HEAD~1 --stat -- test",
    'node "C:/src/privateProjects/harness/bin/harness-emit.mjs" task.completed --task PLAN-8.1',
  ]) assert.ok(allowedBy(allow, command), command);

  for (const command of [
    "node -e \"require('fs').writeFileSync('x', '')\"",
    "npm run deploy",
    "npx some-tool",
    "curl https://example.com",
    "bash scripts/anything.sh",
  ]) assert.ok(!allowedBy(allow, command), command);

  // pu harness denials on SERIES-13 (2026-11-23): mkdir -p and sed -n are allowed; sed -i (edits in place) is not.
  for (const command of ["mkdir -p /tmp/rd491/t/Fixtures/runs", "sed -n 3548,3576p cli/Program.cs"]) assert.ok(allowedBy(allow, command), command);
  for (const command of ["sed -i 's/a/b/' f.cs", "mkdir x"]) assert.ok(!allowedBy(allow, command), command);

  const dotnet = homeAllow("/p", [{ run: "dotnet test DocumentService.sln --no-build --nologo" }]);
  assert.ok(allowedBy(dotnet, "dotnet test DocumentService.Tests --filter Name~Digest"));
  assert.ok(allowedBy(dotnet, "dotnet restore"));
  assert.ok(!allowedBy(homeAllow("/p", [{ run: "bash scripts/check.sh" }]), "bash -c anything"), "an unknown stage stays exact");
});

test("HQ-H H3: every harness-emit example in the agents is allowed in the quoted form; the forms SERIES-41's agents invented are not", () => {
  const plugin = String.raw`C:\src\private\harness`;
  const allow = homeAllow(plugin, [{ run: "npm run test" }]);
  // The command as the session context hands it out (src/hooks/session-start.ts).
  const emit = `node "C:/src/private/harness/bin/harness-emit.mjs"`;
  let examples = 0;
  for (const name of ["orchestrator", "dispatcher"]) {
    const text = readFileSync(join(root, "agents", `${name}.md`), "utf8");
    for (const m of text.matchAll(/`harness-emit ([a-z]+(?:\.[a-z_]+)+ --(?:task|plan) \S+ --data '[^']*')`/g)) {
      examples++;
      const command = `${emit} ${m[1]}`;
      assert.ok(allowedBy(allow, command), `${name}: ${command}`);
    }
  }
  assert.ok(examples >= 20, `only ${examples} harness-emit examples found`);

  // What the runs show agents doing instead (SERIES-41 and before, <home>/runs/*.jsonl): each is refused.
  const data = `--task PLAN-1.1 --data '{"reason":"handback: x"}'`;
  for (const command of [
    `E='node C:/src/private/harness/bin/harness-emit.mjs'\n$E human.intervention ${data}`,
    `j(){ node "C:/src/private/harness/bin/harness-emit.mjs" "$@"; }; j human.intervention ${data}`,
    `for r in a b; do node "C:/src/private/harness/bin/harness-emit.mjs" human.intervention ${data}; done`,
    `node C:/src/private/harness/bin/harness-emit.mjs human.intervention ${data}`,
    // PLAN-76.6: the quoted form, joined to a command the list doesn't allow, is refused as a whole.
    `${emit} tests.written --task PLAN-1.1 --data '{"gaps":0}'; awk -F: '$1>930' x`,
  ]) assert.ok(!allowedBy(allow, command), command);
});

test("HQ-H H3: every eval stage's check command, as the session context lists it, is allowed", () => {
  const repo = String.raw`C:\src\private\previouslyupcoming`;
  const stages = [
    { name: "cli-build", run: "dotnet build cli/PreviouslyUpcoming.Cli --nologo" },
    { name: "web-lint", run: "npm run lint", cwd: "previouslyupcoming" },
    { name: "web-test", run: "npm test", cwd: "previouslyupcoming" },
    { name: "web-build", run: "npm run build", cwd: "previouslyupcoming", env: { ALLOW_LOCAL_UPSTREAM: 1 } },
  ];
  const allow = homeAllow(String.raw`C:\tools\harness`, stages, repo);
  assert.deepEqual(stages.map((s) => checkCommand(repo, s)), [
    `cd "C:/src/private/previouslyupcoming" && dotnet build cli/PreviouslyUpcoming.Cli --nologo`,
    `cd "C:/src/private/previouslyupcoming/previouslyupcoming" && npm run lint`,
    `cd "C:/src/private/previouslyupcoming/previouslyupcoming" && npm test`,
    `cd "C:/src/private/previouslyupcoming/previouslyupcoming" && ALLOW_LOCAL_UPSTREAM=1 npm run build`,
  ]);
  for (const s of stages) assert.ok(allowedBy(allow, checkCommand(repo, s)), checkCommand(repo, s));
});

test("SERIES-14's refused checks are allowed: npm test's other forms, its runner from another folder, and git rm; rm still is not", () => {
  // PreviouslyUpcoming's web stages as written in its routing.yaml, and what PLAN-51 and PLAN-52 were refused (2026-11-23).
  const allow = homeAllow("/p", [{ run: "npm run lint" }, { run: "npm test" }, { run: "npm run build", env: { ALLOW_LOCAL_UPSTREAM: 1 } }]);
  const web = "C:/src/privateProjects/PreviouslyUpcoming/previouslyupcoming";
  for (const command of [
    `npm --prefix ${web} test`,
    `npm --prefix ${web} run test`,
    `npm run --prefix ${web} test`,
    `npm --prefix ${web} test -- lib/text/text.test.ts`,
    `npm --prefix ${web} test 2>&1 | tail -40`,
    `npx --prefix ${web} vitest run --root ${web}`,
    `cd ${web} && npx vitest run lib/text/text.test.ts 2>&1 | tail -40`,
    `npx vitest run --root previouslyupcoming lib/text/text.test.ts`,
    `npx --prefix ${web} tsc --noEmit -p ${web}`,
    `npx --prefix ${web} eslint "${web}/app"`,
    `git rm "${web}/app/programmes/[slug]/lineage/[prog]/Panel.tsx"`,
    // SERIES-15 (2026-11-24): its one refused read.
    `cd ${web} && git grep -n "useEffect" -- app/components`,
  ]) assert.ok(allowedBy(allow, command), command);

  for (const command of [
    `rm "${web}/app/programmes/[slug]/lineage/probe-tmp.test.ts"`,
    `env ALLOW_LOCAL_UPSTREAM=1 npm --prefix ${web} run build`,
    "npm run deploy",
    "npx --prefix /p some-tool",
  ]) assert.ok(!allowedBy(allow, command), command);
});

test("SERIES-16's refused checks are allowed: a stage's runner by its node_modules/.bin path, relative and in this clone; other binaries are not", () => {
  // PreviouslyUpcoming's web stages, cwd as in its routing.yaml, and what PLAN-55 to 58 were refused (2026-11-24).
  const repo = "C:/src/privateProjects/PreviouslyUpcoming";
  const web = `${repo}/previouslyupcoming`;
  const stages = [
    { run: "npm run lint", cwd: "previouslyupcoming" },
    { run: "npm test", cwd: "previouslyupcoming" },
    { run: "npm run build", cwd: "previouslyupcoming", env: { ALLOW_LOCAL_UPSTREAM: 1 } },
  ];
  const allow = homeAllow("/p", stages, repo);
  for (const command of [
    `cd ${web} && node_modules/.bin/tsc --noEmit -p . 2>&1 | head -30`,
    `cd ${web} && node_modules/.bin/tsc --noEmit -p . 2>&1 | tail -20`,
    `cd ${web} && node_modules/.bin/tsc --noEmit -p . 2>&1 | head -20; node_modules/.bin/eslint app/components/look-back-v2-components.test.ts 2>&1 | tail -15`,
    `${web}/node_modules/.bin/tsc --noEmit -p ${web}`,
    `${web}/node_modules/.bin/tsc --noEmit -p ${web}/tsconfig.json`,
    `${web}/node_modules/.bin/vitest run lib/text/text.test.ts`,
  ]) assert.ok(allowedBy(allow, command), command);

  for (const command of [
    `node ${web}/node_modules/typescript/bin/tsc --noEmit -p ${web}/tsconfig.json`,
    "node_modules/.bin/some-tool --write",
    `C:/elsewhere/node_modules/.bin/tsc --noEmit`,
    `${web}/node_modules/.bin/next build`,
    "bash -c node_modules/.bin/tsc",
  ]) assert.ok(!allowedBy(allow, command), command);

  // Without the clone's folder (the doctor in a test, an old caller) only the relative form is added.
  const relative = homeAllow("/p", stages);
  assert.ok(allowedBy(relative, "node_modules/.bin/tsc --noEmit -p ."));
  assert.ok(!allowedBy(relative, `${web}/node_modules/.bin/tsc --noEmit`));
});

test("a routing.yaml's stages are read for the allow-list, and an unreadable one gives none", () => {
  assert.deepEqual(stagesIn("eval:\n  stages:\n    - { name: test, run: npm test }\n    - { name: empty, run: '' }\n").map((s) => s.run), ["npm test"]);
  assert.deepEqual(stagesIn("eval: [unclosed"), []);
  assert.deepEqual(stagesIn(""), []);
});
