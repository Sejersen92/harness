// The orchestrator's instructions show the events it emits as `harness-emit <type> --task|--plan <id> --data '<json>'`
// commands. Every complete one must be a valid v1 event once wrapped in an envelope, so the agent is never told
// to emit something the schema rejects. Elided examples (with `...`) are not JSON and are skipped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, root, validators, type Line } from "./validators.ts";
import { splitTestsWritten } from "../src/lib/tests-written.ts";

// The orchestrator records the plan, the scores and a person's decisions; the dispatcher records the dispatches.
const files = ["agents/orchestrator.md", "agents/dispatcher.md"];
const file = files.join(" and ");

type Example = { where: string; event: Line };

/** The placeholder ids in the instructions (PLAN-n, PLAN-n.m) stand for real ones, in the command and in its data. */
const placeholders = (s: string): string => s.replace(/PLAN-n\.m\b/g, "PLAN-7.1").replace(/PLAN-n\b/g, "PLAN-7");

/** Every `harness-emit` command in the file whose --data parses, wrapped as a full v1 event of its type. */
function emitExamples(): Example[] {
  const found: Example[] = [];
  for (const source of files) {
  const text = readFileSync(join(root, source), "utf8").replace(/\r\n/g, "\n");
  for (const m of text.matchAll(/harness-emit ([a-z]+(?:\.[a-z_]+)+) --(task|plan) (\S+) --data '([^']*)'/g)) {
    const [, type, flag, id, json = ""] = m;
    let data: unknown;
    try { data = JSON.parse(placeholders(json)); } catch { continue; }
    // tests.written is passed whole and written in parts by harness-emit (LN1): check what it writes.
    if (type === "tests.written") data = splitTestsWritten(data as Record<string, unknown>)[0];
    const line = text.slice(0, m.index).split("\n").length;
    const event: Line = {
      schema: "harness.events/v1",
      event_id: "01M5A2Q0000V8T7S6R5Q4P3N2M",
      ts: "2026-10-12T09:00:00Z",
      type,
      producer: { name: "harness", version: "0.8.2" },
      repo: { name: "previouslyupcoming", remote_sha256: "8870c7e3b16d6d10f365ee183b8906cfe8c76d6a9fd8229e1990e0247877a6e3" },
      mode: "route",
      session_id: "3f6a9c2e-7d41-4b8e-a5c0-1e2d3f4a5b6c",
      config_sha256: "9f811fd217cfa016d705daa56a07b63e731424ff9223514e5091e4d7802bdff5",
      data,
    };
    const real = placeholders(id ?? "");
    if (flag === "task") { event.task_id = real; event.plan_id = real.replace(/\..*$/, ""); }
    else event.plan_id = real;
    found.push({ where: `${source}:${line} (${type})`, event });
  }
  }
  return found;
}

/** The agent types a definition's `tools: Agent(...)` line allows. */
const agentsAllowed = (source: string): string[] => {
  const tools = readFileSync(join(root, source), "utf8").match(/^tools:.*$/m)?.[0] ?? "";
  return (tools.match(/Agent\(([^)]*)\)/)?.[1] ?? "").split(",").map((a) => a.trim()).filter(Boolean);
};

test("the orchestrator's Agent list allows the dispatcher and everything the dispatcher starts", () => {
  // The main thread's list is the whole session's: a nested agent can start nothing it leaves out.
  const session = agentsAllowed("agents/orchestrator.md");
  const workers = agentsAllowed("agents/dispatcher.md");
  assert.ok(session.includes("harness:dispatcher"), "the orchestrator can't start the dispatcher");
  assert.ok(workers.length >= 5, `the dispatcher's Agent list has only ${workers.length} agents`);
  for (const worker of workers) assert.ok(session.includes(worker), `${worker} is in the dispatcher's list but not the orchestrator's, so the dispatcher can't start it`);
});

const examples = emitExamples();
const ofType = (type: string): Line[] => examples.filter((e) => e.event.type === type).map((e) => e.event.data as Line);

test("PLAN-1.4/AC-5 the orchestrator's instructions hold complete emit examples, so the check cannot pass on nothing", () => {
  assert.ok(examples.length >= 5, `only ${examples.length} complete harness-emit examples found in ${file}`);
  assert.ok(ofType("task.scored").length >= 1, "no complete task.scored example");
  assert.ok(ofType("task.dispatched").length >= 1, "no complete task.dispatched example");
});

for (const { where, event } of examples) {
  test(`PLAN-1.4/AC-5 emit example at ${where} is a valid harness.events/v1 event`, () => {
    const validate = validators["harness.events/v1"];
    assert.ok(validate, "events schema not loaded");
    assert.ok(validate(event), `${where}:\n  ${describe(validate)}`);
  });
}

test("PLAN-1.4/AC-3 a task.scored example records the policy fit", () => {
  const withFit = ofType("task.scored").filter((d) => d.policy_fit !== undefined);
  assert.ok(withFit.length >= 1, `no task.scored example in ${file} carries policy_fit`);
});

test("PLAN-1.4/AC-3 a task.scored example shows a recommendation {model, effort, reason} with policy_fit recommended", () => {
  const recommended = ofType("task.scored").filter((d) => d.policy_fit === "recommended");
  assert.ok(recommended.length >= 1, `no task.scored example in ${file} has policy_fit "recommended"`);
  for (const d of recommended) {
    const r = d.recommendation as Line | undefined;
    assert.ok(r && typeof r === "object", "a recommended task.scored example has no recommendation");
    assert.equal(typeof r.model, "string", "recommendation.model missing");
    assert.equal(typeof r.effort, "string", "recommendation.effort missing");
    assert.ok(typeof r.reason === "string" && r.reason.length > 0, "recommendation.reason missing");
  }
});

test("PLAN-1.4/AC-4 a task.dispatched example records model_source", () => {
  const withSource = ofType("task.dispatched").filter((d) => d.model_source !== undefined);
  assert.ok(withSource.length >= 1, `no task.dispatched example in ${file} carries model_source`);
  for (const d of withSource) {
    assert.ok(["policy", "override"].includes(String(d.model_source)), `model_source ${String(d.model_source)} is not policy or override`);
  }
});

test("PLAN-1.4/AC-4 an overridden dispatch example asks for an alias, never inherit", () => {
  for (const d of ofType("task.dispatched").filter((x) => x.model_source === "override")) {
    assert.notEqual(d.model_requested, "inherit", "an override passes its alias as model, so model_requested is the alias");
  }
});

test("M5 criterion 4: a task re-run after a re-plan is recorded as task.redispatched with reason replan and its tier", () => {
  const replan = emitExamples().filter((e) => e.event.type === "task.redispatched" && (e.event.data as { reason?: string }).reason === "replan");
  assert.ok(replan.length > 0, "the dispatcher shows a task.redispatched replan example");
  for (const e of replan) assert.match(String((e.event.data as { tier?: string }).tier), /^T[1-4]$/, e.where);
});

test("M5 criterion 4: a task that stops a second time is the person's, and that choice comes first", () => {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const choices = text.slice(text.indexOf("**Then read the reports and the working tree, and choose one:**"));
  const first = choices.split("\n").find((l) => l.trim().startsWith("- **"));
  assert.match(first ?? "", /stopped before/, "the first choice after a stop is the second-stop rule");
  assert.match(first ?? "", /always the person's/);
  assert.match(first ?? "", /human\.intervention/);
});

test("every agent definition says to run git as git -C, and none shows cd … && git (U1, H4)", () => {
  // `cd X && git …` is a form no permission rule can allow, so an unattended run is refused it (S17, PLAN-15).
  // The rule's own wording names it with a placeholder (`cd <dir> && git`), which this doesn't count.
  const dir = join(root, "agents");
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".md"))) {
    const text = readFileSync(join(dir, name), "utf8");
    assert.match(text, /`git -C <dir> …`/, `${name} doesn't say to use git -C`);
    assert.doesNotMatch(text, /\bcd\s+(?!<)\S+\s*&&\s*git\b/, `${name} shows cd … && git`);
  }
});

test("the SERIES-n.md template's Plans line is the contract pu harness series run reads (U2, H6)", () => {
  // pu reads the plan ids in run order from this one line: `- Plans: PLAN-8, PLAN-9`, nothing else on it.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const template = text.split("## SERIES-n.md template")[1]?.split("## Unattended runs")[0] ?? "";
  assert.match(template, /^- Plans: PLAN-[a-z0-9]+(?:, PLAN-[a-z0-9]+)*$/m, "the template has no Plans line pu can read");
  assert.match(text, /\*\*At most 4 plans\.\*\*/, "the series cap (decision 4) is not in the definition");
});

test("SERIES mode's plan.created names the series and the plan's place in it, and the example is valid (U3, H7)", () => {
  // PU groups a series' runs and costs by the series that plan.created names; a plan.created without it is a plan on its own.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const series = text.split("## Planning a series")[1]?.split("## SERIES-n.md template")[0] ?? "";
  const example = series.match(/harness-emit plan\.created --plan PLAN-n --data '([^']+)'/)?.[1];
  assert.ok(example, "the SERIES section shows no plan.created to emit");
  const data = JSON.parse(example) as Record<string, unknown>;
  assert.match(String(data.series), /^SERIES-\d+$/);
  assert.equal(typeof data.series_position, "number");
  assert.match(series, /series number first/, "the series number must be chosen before the plans are recorded");
});

test("the PROGRAMME-n.md template carries the lines and tables pu harness programme new reads (G1, H8)", () => {
  // pu reads the phase ids in run order from the Phases line, each phase's Repository, Brief and Plans lines,
  // and the contracts' hashes, then refuses a programme whose phases break the caps or whose hashes don't match.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const template = text.split("## PROGRAMME-n.md template")[1]?.split("## Unattended runs")[0] ?? "";
  assert.match(template, /^- Phases: PHASE-\d+(?:, PHASE-\d+)*$/m, "the template has no Phases line pu can read");
  for (const line of ["Repository", "Brief", "Plans", "Takes in", "Publishes", "Ready when"]) {
    assert.match(template, new RegExp(`^- ${line}: `, "m"), `a phase has no ${line} line`);
  }
  assert.match(template, /^\| Contract \| Kind \| SHA-256 \| Published by \| Taken in by \|$/m);
  assert.match(template, /^\| Id \| Outside input \| Provided by \| Needed by \|$/m);
});

test("PROGRAMME mode decides nothing vague, tags every criterion and records no events (G1, H8)", () => {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const programme = text.split("## Planning a programme")[1]?.split("## PROGRAMME-n.md template")[0] ?? "";
  assert.match(programme, /you record no events/);
  assert.match(programme, /Never turn a vague, unmeasurable or missing item into a criterion/);
  assert.match(programme, /\*\*Mark every criterion `\[built\]`\*\*/);
  assert.match(programme, /\*\*at most 4 plans\*\*/);
  assert.match(programme, /Plan no series and dispatch nothing/);
  assert.doesNotMatch(programme, /harness-emit /, "a programme folder has no home, so the sitting can't record events");
});

test("an unattended hand-back's human.intervention reason always starts with handback: (U3, H7)", () => {
  // PU lists hand-backs by this prefix; every other human.intervention is a decision made at the keyboard.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const handback = text.split("## Unattended runs")[1] ?? "";
  assert.match(handback, /harness-emit human\.intervention --task PLAN-n\.m --data '\{"reason":"handback: /);
  assert.match(handback, /\*\*always starts with `handback: `\*\*/);
});

test("HANDBACK.md has the fixed Question and Options shape pu reads (H11)", () => {
  // pu harness offers the options to pick from in the terminal: it reads `## Question`, then `- (a) …` under `### Options`.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const template = text.split("### HANDBACK.md template")[1] ?? "";
  assert.ok(template.length > 0, "the unattended section has no HANDBACK.md template");
  for (const heading of ["# HANDBACK: PLAN-n.m — ", "## What stopped", "## Evidence", "## Left behind", "## Question", "### Options"])
    assert.ok(template.includes(heading), `the template has no ${heading}`);
  assert.match(template, /^- \(a\) .+ \(recommended\)$/m);
  assert.match(template, /^- \(b\) /m);
  assert.match(template, /mark at most one `\(recommended\)`/);
  assert.match(template, /leave the `### Options` section out/);
});

test("a DECISION line is recorded as the person's, written into the plan, and dispatched; a vague one is handed back (H11)", () => {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const decision = text.split("### A person's decision: `DECISION PLAN-n.m: …`")[1]?.split("### HANDBACK.md template")[0] ?? "";
  assert.ok(decision.length > 0, "the unattended section has no DECISION mode");
  assert.match(decision, /`DECISION PLAN-n\.m: <their decision>`/);
  assert.match(decision, /don't guess: hand back again/);
  assert.match(decision, /harness-emit human\.intervention --task PLAN-n\.m --data '\{"reason":"decided: /);
  assert.match(decision, /never starts with `handback: `/);
  assert.match(decision, /into the brief's Decisions/);
  assert.match(decision, /Test edits go to the evaluator's WRITE-TESTS/);
  assert.match(decision, /`HANDBACK: <path>`/);
  assert.match(decision, /\*\*Leave the moved `HANDBACK\.md` where it is\*\*/);
  // The earlier attempt is the baseline the decision corrects: kept in the tree, never stashed or rebuilt (H11.1).
  assert.match(decision, /\*\*The earlier attempt's work is still in the working tree\*\*/);
  assert.match(decision, /\*\*Continue from the baseline, never over it\.\*\*/);
  assert.match(decision, /Don't stash, revert or delete it, and never ask for the task to be redone from scratch/);
  assert.doesNotMatch(decision, /so the tree is clean/);
  // The order matters: a decision is recorded and planned before anything is dispatched.
  assert.ok(decision.indexOf("**Record it") < decision.indexOf("**Write it into the plan") &&
    decision.indexOf("**Write it into the plan") < decision.indexOf("**Dispatch as planned"));
});

test("PROGRAMME mode reads a gov-os delivery bundle with the stories as the backbone (G1.5, H9)", () => {
  // pu harness programme new --bundle (P7) starts the sitting on <file>.delivery-bundle.json with STORIES.md next to
  // it, and after the sitting checks coverage: every S-id cited or under Not doing, every criterion citing a known id.
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const programme = text.split("## Planning a programme")[1]?.split("## PROGRAMME-n.md template")[0] ?? "";
  const bundle = programme.split("### From a gov-os delivery bundle")[1] ?? "";
  assert.ok(bundle.length > 0, "PROGRAMME mode has no section for a delivery bundle");
  assert.match(bundle, /\.delivery-bundle\.json/);
  assert.match(bundle, /STORIES\.md/);
  // LN1 (0.20.0): the citation follows the criterion's id, which pu 1.42.0 reads.
  assert.match(bundle, /`- \[built\] C\d+ \(S3\) /, "the criterion citation form is not shown");
  assert.match(bundle, /`- \[built\] C\d+ \(A1\) /, "the citation form for an addition is not shown");
  assert.match(bundle, /## Added by the sitting/);
  assert.match(bundle, /Never invent a story/);
  assert.doesNotMatch(bundle, /harness-emit /);
});

test("the PROGRAMME-n.md template carries what the coverage check reads for a bundle (G1.5, H9)", () => {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const template = text.split("## PROGRAMME-n.md template")[1]?.split("## Unattended runs")[0] ?? "";
  assert.match(template, /^- Bundle: /m, "the template has no Bundle line");
  assert.match(template, /^## Added by the sitting$/m);
  assert.match(template, /^\| Id \| What \| Why \| Phase \|$/m);
  assert.match(template, /^- S\d+: /m, "Not doing shows no story line");
});

test("the plugin's version is the one that brings plan-decision ids and judgement records (PD-J)", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"));
  assert.equal(pkg.version, "0.24.1");
  assert.equal(plugin.version, "0.24.1");
});

test("a task's scope includes its wiring: implementers change it without escalating, the evaluator accepts it (H12)", () => {
  // SERIES-1 stopped five times on Program.cs, registration, interfaces and Result.cs: files every feature touches.
  for (const tier of ["impl-t1", "impl-t2", "impl-t3", "impl-t4"]) {
    const text = readFileSync(join(root, `agents/${tier}.md`), "utf8").replace(/\r\n/g, "\n");
    assert.match(text, /\*\*The scope includes its wiring\*\*/, `${tier} doesn't take its wiring`);
    assert.match(text, /under `Wiring:`/, `${tier} doesn't report its wiring`);
    assert.match(text, /"must not touch" always wins/, `${tier} lets wiring override must not touch`);
    assert.match(text, /If the change needs other files outside the scope[^.]*stop and escalate/, `${tier} no longer escalates beyond the wiring`);
  }
  const evaluator = readFileSync(join(root, "agents/evaluator.md"), "utf8").replace(/\r\n/g, "\n");
  assert.match(evaluator.split("## EVALUATE")[1] ?? "", /its wiring \(the files the implementer lists under `Wiring:`/);
  const orchestrator = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  assert.match(orchestrator, /in scope \(the \*\*areas\*\* the work may touch/);
  assert.match(orchestrator, /a scope widened \(beyond its wiring, which is never a widening\)/);
});

test("WRITE-TESTS checks that each protected test can pass against the dependency versions in use (H12)", () => {
  // PLAN-2.1/AC-5 asserted a PrivateKeyStatus that ECDsaSecurityKey 8.23.0 never reports: a test no code could pass.
  const text = readFileSync(join(root, "agents/evaluator.md"), "utf8").replace(/\r\n/g, "\n");
  const write = text.split("## WRITE-TESTS")[1]?.split("## EVALUATE")[0] ?? "";
  assert.match(write, /\*\*Then check that each test can pass\.\*\*/);
  assert.match(write, /the package version in its lock or project file/);
  assert.match(write, /is a broken test, not a failing one/);
  assert.match(write, /keep its criterion's meaning/);
});

test("an unattended run takes a standing approval for two kinds of decision, records it, and never for the rest (H12)", () => {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  const unattended = text.split("## Unattended runs")[1]?.split("### A person's decision")[0] ?? "";
  const standing = unattended.split("**Standing approval")[1]?.split("- **Hand back** like this")[0] ?? "";
  assert.ok(standing.length > 0, "the unattended section has no standing approval");
  assert.match(standing, /\*\*A scope widening inside the feature\*\*/);
  assert.match(standing, /no new or changed contract, no data, schema or migration change, nothing under must not touch, and no security trade-off/);
  assert.match(standing, /\*\*A protected test corrected, with no production change\*\*/);
  assert.match(standing, /harness-emit human\.intervention --task PLAN-n\.m --data '\{"reason":"decided: standing approval: /);
  assert.match(standing, /handback\/PLAN-n\.m\/STANDING-<UTC yyyyMMddTHHmmssZ>\.md/);
  assert.match(standing, /Never take a standing approval for anything else: a fact only the person has/);
  assert.match(standing, /\*\*at most two\*\* for one task: a third stop on the same task is a hand-back/);
  assert.ok(unattended.indexOf("**Standing approval") < unattended.indexOf("- **Hand back** like this"), "the standing approval comes before the hand-back");
});

// ---- MD-H: a decision mandate for unattended runs (briefs/MD.md in PreviouslyUpcoming, D1-D4) ----

function unattendedSection(): string {
  const text = readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
  return text.split("## Unattended runs")[1]?.split("### A person's decision")[0] ?? "";
}

function mandateRule(): string {
  return unattendedSection().split("- **Mandate: ")[1]?.split("- **Hand back** like this")[0] ?? "";
}

test("MD-H D1: the RUN line may carry a mandate; none, or a level it doesn't know, means none (C1)", () => {
  const unattended = unattendedSection();
  assert.match(unattended, /`RUN: PLAN-n, unattended, mandate: recommended` or `RUN: PLAN-n, unattended, mandate: judgement`/);
  assert.match(unattended, /With no mandate, or with any other word after `mandate:`, you have none/);
  assert.match(unattended, /A `DECISION` run's first line carries the same mandate as the run it continues/);
  assert.match(unattended, /Every other choice in step 5 is a hand-back, unless standing approval or the run's mandate \(both below\) covers it/);
});

test("MD-H C1: standing approval is unchanged and comes first; the mandate sits between it and the hand-back", () => {
  const unattended = unattendedSection();
  const standing = unattended.indexOf("- **Standing approval: ");
  const mandate = unattended.indexOf("- **Mandate: ");
  const handback = unattended.indexOf("- **Hand back** like this");
  assert.ok(standing >= 0 && standing < mandate && mandate < handback, "order: standing approval, mandate, hand back");
  assert.match(mandateRule(), /Standing approval comes first: a stop it covers is a standing approval, at every level/);
  assert.match(mandateRule(), /only when the first line gives one/);
});

test("MD-H D1 C2: under recommended, a stop the person would decide takes the option the orchestrator recommends", () => {
  const rule = mandateRule();
  assert.match(rule, /at a stop that step 5 would put to the person \(what is to be built has to change, or rule S1\)/);
  assert.match(rule, /\*\*`recommended`\*\*: when you would recommend one of the options \([^)]*a design choice between options that both hold[^)]*\), take the option you recommend/);
});

test("MD-H D1 C3: only judgement decides a stop with no clear recommendation, and gives its reason", () => {
  const rule = mandateRule();
  assert.match(rule, /\*\*`judgement`\*\*: as `recommended`, and also when no option is clearly better: choose one, or write your own, and give the reason in one or two sentences/);
  assert.doesNotMatch(rule.split("**`judgement`**")[0] ?? "", /no option is clearly better/, "recommended must not reach stops with no recommendation");
  assert.match(rule, /under `judgement`, a `## Reason` section after the options with your reason/);
});

const hardStops: [string, RegExp][] = [
  ["a security finding (S6)", /\*\*Security:\*\* rule S6, a high finding or a medium still open after its fix round\. It is never re-planned or fixed under a mandate\./],
  ["a security or privacy trade-off", /So is any security or privacy trade-off, as for standing approval\./],
  ["anything outside the repository or the brief", /\*\*Scope:\*\* anything outside the repository, or outside the brief\./],
  ["a criterion weakened or a test changed to pass", /\*\*Acceptance criteria:\*\* a criterion dropped, weakened, or reworded so it's easier to pass, or a test changed so it passes, beyond standing approval's test correction\./],
  ["credentials", /\*\*Guarded changes:\*\* credentials or secrets,/],
  ["deleting data", /\*\*Guarded changes:\*\*[^\n]*deleting data,/],
  ["the commit gate", /\*\*Guarded changes:\*\*[^\n]*the commit gate \(`routing\.yaml`'s `eval`\),/],
  ["a design contract", /\*\*Guarded changes:\*\*[^\n]*a design contract,/],
  ["a new package", /\*\*Guarded changes:\*\*[^\n]*a new package or a dependency changed,/],
  ["a push elsewhere", /\*\*Guarded changes:\*\*[^\n]*a push anywhere but the run's own branch\./],
  ["a contract or data change", /\*\*A contract or data change:\*\* an API contract, a schema, a migration or stored data\./],
  ["a fact only the person has", /\*\*A fact only the person has:\*\* an id, a name, an account, a production value\./],
  ["what the brief says to hand back", /\*\*Anything the brief says to hand back\.\*\*/],
  ["a refused gate or tool (S3, S5)", /the gate or a tool refused \(rules S3 and S5\)/],
  ["a second stop after a mandate decision", /the same task stops again after a mandate decision on it/],
];

for (const [name, pattern] of hardStops) {
  test(`MD-H D2 C4: a hard stop at both levels - ${name}`, () => {
    const rule = mandateRule();
    const hard = rule.split("**Hard stops: never decided under a mandate, at either level.**")[1]?.split("**A budget.**")[0] ?? "";
    assert.ok(hard.length > 0, "the mandate has no hard-stop list");
    assert.match(hard, /Each of these is a hand-back/);
    assert.match(hard, pattern);
  });
}

test("MD-H D4 C5: at most 5 a run and 2 a task, standing approvals counted together; unchanged without a mandate", () => {
  const rule = mandateRule();
  assert.match(rule, /Take at most \*\*5\*\* mandate decisions in one run and at most \*\*2\*\* for one task/);
  assert.match(rule, /Standing approvals count toward both, together with the mandate decisions, in a run that has a mandate; with no mandate, standing approval's own limit is unchanged/);
  assert.match(rule, /The next stop after either limit is a hand-back, with every decision taken so far in its evidence/);
});

test("MD-H D3: a mandate decision is provisional and recorded like a standing approval, with its own prefix and file", () => {
  const rule = mandateRule();
  assert.match(rule, /harness-emit human\.intervention --task PLAN-n\.m --data '\{"reason":"decided: mandate recommended: <the option, short>"\}'/);
  assert.match(rule, /handback\/PLAN-n\.m\/MANDATE-<UTC yyyyMMddTHHmmssZ>\.md/);
  assert.match(rule, /the one you took marked `\(taken: mandate <level>\)`/);
  assert.match(rule, /with `\(mandate <level>, provisional\)` after it in the brief's Decisions/);
  assert.match(rule, /continue from the baseline in the tree/);
  assert.match(rule, /In your report \(step 6\), list each mandate decision/);
  // A mandate decision is a decision, not a wait: it must never read as a hand-back to PU.
  assert.doesNotMatch(rule, /"reason":"handback: /);
});

// ---- PD-J: plan decisions with ids that criteria cite (H1), judgement records under mandate: judgement (H2) ----

const orchestratorText = (): string => readFileSync(join(root, "agents/orchestrator.md"), "utf8").replace(/\r\n/g, "\n");
const between = (text: string, from: string, to: string): string => text.split(from)[1]?.split(to)[0] ?? "";

test("PD-J H1: the brief template writes every decision with its PD id, and one shaping no criterion marked so", () => {
  const brief = between(orchestratorText(), "## PLAN.md brief template", "## PLAN.md task template");
  assert.match(brief, /^ {2}- PD1 <question>: <the answer> \(the person \| handed to the orchestrator: <what was chosen>\)$/m);
  assert.match(brief, /^ {2}- PD2 <question>: <the answer> \([^\n]*\) \(no criterion\)$/m);
  assert.doesNotMatch(brief, /^ {2}- <question>: /m, "a decision item without an id is left in the template");
});

test("PD-J H1: decisions are numbered in order, new ones take the next free number, none is renumbered; brief pointers excepted", () => {
  const intake = between(orchestratorText(), "0. **Intake", "1. **Plan.**");
  assert.match(intake, /\*\*Every decision has an id\*\*: its item starts with `PD1`, `PD2`… in order within the plan/);
  assert.match(intake, /takes the next free number: numbers are never reused or renumbered/);
  assert.match(intake, /ends its item with ` \(no criterion\)`/);
  assert.match(intake, /answer starts with ``as in `briefs\/`` \(or `as in briefs\/`\): it gets no id and nothing cites it/);
});

test("PD-J H1: every plan's acceptance criteria cite the decisions that shape them, beside any C ids, and the gate says so", () => {
  const text = orchestratorText();
  const plan = between(text, "1. **Plan.**", "2. **Score**");
  assert.match(plan, /\*\*Every acceptance criterion cites the plan decisions that shape it\*\*/);
  assert.match(plan, /`AC-4 \(PD2\) …`, or `AC-2 \(C3, PD1\) …`/);
  assert.match(plan, /cited by at least one acceptance criterion of the plan's tasks, or its item ends with `\(no criterion\)`/);
  assert.match(plan, /The intake gate refuses to start any agent on a plan while a Decisions item has no `PD<n>`/);
  assert.match(between(text, "## Planning a series", "## SERIES-n.md template"), /`AC-2 \(C3, PD1\) …`/, "the programme-phase citation rule shows PD ids beside C ids");
  const task = between(text, "## PLAN.md task template", "Prefer the cheapest tier");
  assert.match(task, /^ {2}- AC-1 \(PD1\) <observable, testable statement>$/m);
  assert.match(task, /`\(C3, PD1\)`/);
});

test("PD-J H1: a decision added at a stop or from a person's DECISION takes the next free PD id and is cited", () => {
  const text = orchestratorText();
  assert.match(between(text, "5. **When it returns `ESCALATE: PLAN-n`**", "6. **Report**"), /a new item in the brief's Decisions with the next free `PD<n>`, cited by the acceptance criteria it changes \(or marked `\(no criterion\)`\)/);
  assert.match(between(text, "### A person's decision", "### HANDBACK.md template"), /with the next free `PD<n>` and cited by the acceptance criteria it shapes \(or marked `\(no criterion\)`\)/);
});

function judgementRule(): string {
  return between(orchestratorText(), "- **Judgement records: ", "- **Hand back** like this");
}

test("PD-J H2: under mandate judgement every unsettled choice is recorded with the fixed decided: judgement: prefix", () => {
  const rule = judgementRule();
  assert.ok(rule.length > 0, "no judgement-record rule in the unattended section");
  assert.match(rule, /^under `mandate: judgement`, every choice nobody settled is on the record, stop or not\.\*\*/);
  assert.match(rule, /harness-emit human\.intervention --task PLAN-n\.m --data '\{"reason":"decided: judgement: <the choice, short>"\}'/);
  // PU classifies by prefix: a judgement record must never read as a mandate decision, a standing approval or a hand-back.
  const prefix = "decided: judgement: ";
  for (const other of ["decided: mandate ", "decided: standing approval:", "handback: "]) {
    assert.ok(!prefix.startsWith(other) && !other.startsWith(prefix), `${prefix} overlaps ${other}`);
  }
  assert.match(rule, /never with `decided: mandate ` or `decided: standing approval: `/);
  assert.doesNotMatch(rule, /"reason":"handback: /);
});

test("PD-J H2: the judgement record is a JUDGEMENT file in the HANDBACK shape, with what was open and a reason", () => {
  const text = orchestratorText();
  assert.match(judgementRule(), /`<home>\/handback\/PLAN-n\.m\/JUDGEMENT-<UTC yyyyMMddTHHmmssZ>\.md`, one file per choice/);
  const template = between(text, "### JUDGEMENT template", "## Shell commands");
  assert.match(template, /^# JUDGEMENT: PLAN-n\.m — <the choice, in a few words>$/m);
  const headings = template.match(/^#{2,3} .+$/gm) ?? [];
  assert.deepEqual(headings, ["## What was open", "## Evidence", "## Question", "### Options", "## Reason"]);
  assert.match(template, /the file, the criterion as PLAN-n\.m\/AC-k, the test/);
  assert.match(template, /^- \(a\) .*\(recommended\) \(taken: judgement\)$/m);
});

test("PD-J H2: a judgement record is not a stop, is outside the budget, and never covers a hard stop", () => {
  const rule = judgementRule();
  assert.match(rule, /\*\*A judgement record is not a stop\.\*\* It doesn't count toward the mandate's budget \(5 a run, 2 a task\)/);
  assert.match(rule, /the run goes on/);
  assert.match(rule, /A choice that falls on the hard-stop list above \(security, scope, acceptance criteria, guarded changes, a contract or data change, a fact only the person has, anything the brief says to hand back\) is never a judgement record: it is a stop/);
  assert.match(rule, /Under any other mandate, or none, write no judgement records and record no `decided: judgement: ` event/);
});

test("PD-J H2: the report lists each judgement record like the mandate decisions", () => {
  const text = orchestratorText();
  assert.match(judgementRule(), /In your report \(step 6\), list each judgement record as you list the mandate decisions: the task, the choice, the option taken, and the record's path/);
  assert.match(between(text, "6. **Report**", "## Planning a series"), /under `mandate: judgement`, list every judgement record/);
});

test("PD-J H2: implementers and the evaluator end every report with Choices:, and the dispatcher passes them on", () => {
  for (const name of ["impl-t1", "impl-t2", "impl-t3", "impl-t4", "evaluator"]) {
    const text = readFileSync(join(root, "agents", `${name}.md`), "utf8").replace(/\r\n/g, "\n");
    assert.match(text, /\*\*End every report with `Choices:`\*\*, after everything else/, `${name} doesn't ask for Choices:`);
    assert.match(text, /the options you saw, the one you took, and why\. Write `Choices: none` when there were none\./, name);
    assert.match(text, /in a run under `mandate: judgement`, each becomes a judgement record/, name);
    assert.ok(text.indexOf("`Choices:`") < text.lastIndexOf("Nothing comes before") || name === "evaluator", `${name}: Choices sits with the report format`);
  }
  const dispatcher = readFileSync(join(root, "agents/dispatcher.md"), "utf8").replace(/\r\n/g, "\n");
  const report = between(dispatcher, "## Your report", "## Recording events");
  assert.match(report, /`Choices:` from every implementer and evaluator report, word for word, each under its task/);
  assert.match(judgementRule(), /under `Choices:` \(the dispatcher passes them on in its report\)/);
});

test("HQ-H H1: the planner names each task's readers, says so while it searches, and routes the tests that break to the person", () => {
  const text = orchestratorText();
  const plan = between(text, "1. **Plan.**", "2. **Score**");
  assert.ok(plan.includes("**Every task names its readers (HQ-H H1).**"));
  assert.ok(plan.includes("`Reading the codebase to find what PLAN-n.m's change breaks…`"));
  assert.ok(plan.includes("`PLAN-n.m: <k> readers, <j> tests expected to break (<their files>)`"));
  assert.ok(plan.includes("`PDn Test edits allowed: <file>: <the assertion, and what it becomes>; …`"));
  assert.ok(plan.includes("Any other assertion change is still a hand-back."));
  assert.ok(plan.includes("The intake gate refuses to start any agent on a plan while one of its tasks has no `- Readers:` field."));
  const task = between(text, "## PLAN.md task template", "Prefer the cheapest tier");
  assert.ok(task.includes("- Readers:\n  - app/work/work-picker.test.ts: asserts the heading"), task);
  assert.ok(between(text, "**Then ask the person to review the scores", "   - Agreed:").includes("`7 files · 4 criteria · 6 tests · 2 test edits`"));
});

test("HQ-H H4: a task too big for its agent's turns is split at planning, with the thresholds", () => {
  const plan = between(orchestratorText(), "1. **Plan.**", "2. **Score**");
  for (const rule of [
    "it changes more than 5 files beyond its wiring",
    "it has more than 8 acceptance criteria;",
    "one criterion needs more than 5 separate tests",
    "`Kept whole: <why>`",
    "**A T1 task touches at most 3 files beyond its wiring**",
  ]) assert.ok(plan.includes(rule), rule);
});

test("HQ-H H5: a judgement record names its kind, and every Choices line starts with one", () => {
  const text = orchestratorText();
  assert.ok(between(text, "### JUDGEMENT template", "## Recording events").includes("Kind: <reading | test | check | wording | structure | scope | environment>"));
  assert.ok(text.includes("**Every record names its kind** on the `Kind:` line under its heading, one of seven:"));
  for (const name of ["impl-t1", "impl-t2", "impl-t3", "impl-t4", "evaluator"]) {
    const agent = readFileSync(join(root, "agents", `${name}.md`), "utf8");
    assert.ok(agent.includes("Start each line with its kind, `- <kind>: …`, one of `reading`, `test`, `check`, `wording`, `structure`, `scope` or `environment`"), name);
  }
});

test("HQ-H H2 and H3: the agents run harness-emit alone and as given, run checks from their folder, and pass flaky stages on", () => {
  for (const name of ["orchestrator", "dispatcher"]) {
    const agent = readFileSync(join(root, "agents", `${name}.md`), "utf8");
    assert.ok(agent.includes("Each event is its own Bash call: `node \"<the path the session context gives>/harness-emit.mjs\""), name);
    assert.ok(agent.includes("When a call is refused, don't try another form: report it."), name);
  }
  for (const name of ["impl-t1", "impl-t2", "impl-t3", "impl-t4"]) {
    const agent = readFileSync(join(root, "agents", `${name}.md`), "utf8");
    assert.ok(agent.includes("never reach another folder with `--prefix`"), name);
    assert.ok(agent.includes("**A missing tool is a stop, not a job.**"), name);
  }
  const evaluator = readFileSync(join(root, "agents", "evaluator.md"), "utf8");
  assert.ok(evaluator.includes("**It reruns a flaky stage itself.**"));
  assert.ok(evaluator.includes("`Flaky: <stage>: <the tests>`"));
  assert.ok(readFileSync(join(root, "agents", "dispatcher.md"), "utf8").includes("every `Flaky:` line from an EVALUATE report"));
});

// ---- FN-1H: a series sitting held from the phone (docs/FN-1H-PHONE-SITTING.md S1-S6). PD2: exact markers only. ----

const phoneHeading = "## A series sitting from the phone: `SERIES: <brief>, phone`";
/** The phone section: from its heading to `## Planning a programme` (PD2). */
const phoneSection = (): string => between(orchestratorText(), `\n${phoneHeading}\n`, "## Planning a programme");

test("PLAN-1.1/AC-1 the phone section has its own heading after the SERIES-n.md template, the series section points to it, and no S1-S6 labels", () => {
  const text = orchestratorText();
  const at = text.indexOf(`\n${phoneHeading}\n`);
  assert.ok(at >= 0, "no section headed exactly " + phoneHeading);
  const fence = text.indexOf("\n```\n", text.indexOf("```markdown", text.indexOf("## SERIES-n.md template")));
  assert.ok(fence >= 0 && fence < at && at < text.indexOf("## Planning a programme"), "the phone section is not between the SERIES-n.md template's closing fence and ## Planning a programme");
  assert.match(between(text, "## Planning a series: `SERIES: <brief>`\n", "\n1. **Split"), /phone/, "the series section's opening paragraph doesn't point to the phone section");
  assert.doesNotMatch(phoneSection(), /\bS[1-6]\b/, "the phone rules are labelled S1-S6, which name the dispatcher's stop rules");
});

test("PLAN-1.1/AC-2 the phone section names the start line and the resume command", () => {
  const phone = phoneSection();
  for (const marker of ["`SERIES: <brief path>, phone`", "`claude -p`", "AskUserQuestion", "`claude -p --resume <session>`"])
    assert.ok(phone.includes(marker), `the phone section doesn't say ${marker}`);
});

test("PLAN-1.1/AC-3 the phone section gives the reply's question format and the score review's two options", () => {
  const phone = phoneSection();
  for (const marker of ["at most 4", "`1.`", "`2.`", "`(a) <text>`", "` (recommended)`", "`(a) Agree`", "`(b) Adjust: say what to change`"])
    assert.ok(phone.includes(marker), `the phone section doesn't say ${marker}`);
});

test("PLAN-1.1/AC-4 the three SITTING: last lines are in the phone section and nowhere else in the file", () => {
  const text = orchestratorText();
  const phone = phoneSection();
  for (const marker of ["`SITTING: waiting`", "`SITTING: done SERIES-n`", "`SITTING: stopped <one-line reason>`"])
    assert.ok(phone.includes(marker), `the phone section doesn't say ${marker}`);
  const rest = text.replace(phone, "");
  for (const line of ["SITTING: waiting", "SITTING: done", "SITTING: stopped"])
    assert.ok(!rest.includes(line), `${line} appears outside the phone section`);
});

test("PLAN-1.1/AC-5 the phone section reads Go with your recommendations and records an answered review as the person's", () => {
  const phone = phoneSection();
  for (const marker of ["Go with your recommendations", "\"by\":\"human\""])
    assert.ok(phone.includes(marker), `the phone section doesn't say ${marker}`);
});

test("PLAN-1.1/AC-6 the phone section writes the same PLAN.md and SERIES-n.md as a sitting at the keyboard", () => {
  const phone = phoneSection();
  for (const marker of ["`PLAN.md`", "`SERIES-n.md`"])
    assert.ok(phone.includes(marker), `the phone section doesn't name ${marker}`);
});

test("PLAN-1.1/AC-7 step 0's headless bullet points to the phone section, and step 2's last bullet is the PD4 text", () => {
  const text = orchestratorText();
  const headless = between(text, "0. **Intake", "1. **Plan.**").split("\n").find((l) => l.startsWith("   - **Run headless")) ?? "";
  assert.ok(headless.includes("write the open questions as your reply and stop. Dispatch nothing."), "step 0's headless sentence changed");
  assert.match(headless, /phone/, "step 0's headless bullet doesn't point to the phone section");
  const last = between(text, "2. **Score**", "3. **Hand the plan over.**").trimEnd().split("\n").at(-1);
  assert.equal(last, "   - Headless with no one to answer, or the person doesn't answer: record without `review`, which reads as not reviewed. A phone sitting's score review is answered in its next turn (its section, below): record it as above, agreed or overruled, with `\"by\":\"human\"`, and it approves the test edits as at the keyboard.");
});

test("PLAN-1.1/AC-8 a sitting at the keyboard still asks with AskUserQuestion, and the README names the phone mode at 0.25.0", () => {
  const text = orchestratorText();
  assert.ok(between(text, "## Planning a series", "## SERIES-n.md template").includes("one AskUserQuestion listing every task of every plan"));
  assert.ok(between(text, "0. **Intake", "1. **Plan.**").includes("with AskUserQuestion"));
  const readme = readFileSync(join(root, "README.md"), "utf8").replace(/\r\n/g, "\n").split("\n");
  assert.ok(readme.some((l) => l.includes("SERIES: <brief>, phone") && l.includes("0.25.0")), "README.md has no line naming the phone mode with SERIES: <brief>, phone and 0.25.0");
});
