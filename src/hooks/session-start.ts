// SessionStart: when the repo has a routing.yaml, tells the session the Harness is active and
// how to call harness-emit (Bash commands can't see CLAUDE_PLUGIN_ROOT, so this hands over the
// absolute path). Silent when the Harness is off.
//
// It also records where the plugin lives (~/.harness/plugin.json), whatever the mode, so a
// repository's git hooks can find it when a commit is made outside Claude Code.
import { join } from "node:path";
import { loadConfig, pluginRoot, producer } from "../lib/config.ts";
import { checkCommand, currentBranch, recordBranch } from "../lib/home.ts";
import { recordPluginRoot } from "../lib/spool.ts";
import { readHookInput } from "./input.ts";

await readHookInput();
recordPluginRoot(pluginRoot(), producer().version);
const config = loadConfig();
if (config.mode !== "off") {
  // The branch a Harness session starts on is a Harness branch: its commits are gated outside Claude Code too.
  if (config.layout.kind === "home") recordBranch(config.layout.root, config.dir, currentBranch(config.dir));
  const slashed = (path: string): string => path.replace(/\\/g, "/");
  const bin = (name: string): string => slashed(join(pluginRoot() ?? "", "bin", `${name}.mjs`));
  const context = [
    `The Harness is active in this repository (mode: ${config.mode}).`,
    `Record Harness events with: node "${bin("harness-emit")}" <type> --task PLAN-n.m --data '<json>'`,
    `Run the eval on what is staged with: node "${bin("harness-eval")}" --task PLAN-n.m (a pass is what allows a commit)`,
    // HQ-H H3: every call above is its own Bash call, in exactly this form; anything else is refused in a headless run.
    "Run harness-emit and harness-eval each as its own Bash call, exactly as written here: never in a shell variable, a function, a loop or a heredoc, and never joined to another command with ;, && or a new line. A headless run's allow-list matches only these forms.",
    // HQ-H H3: the eval stages as ready checks, so no agent invents its own form (--prefix, npm ci, a script).
    ...(config.stages.length
      ? ["Check work with the eval stages, each as its own Bash call exactly as written (its folder, then its command; never --prefix, never an install):", ...config.stages.map((s) => `  ${s.name}: ${checkCommand(config.dir, s)}`)]
      : []),
    // The orchestrator reads both and writes the plan. In a home they are outside the repository, so
    // nothing else could tell it where they are.
    `This repository's plan is ${slashed(config.layout.planPath)} and its routing config is ${slashed(config.layout.routingYaml)}.`,
    "Only the harness:orchestrator and harness:dispatcher agents record plan and task events.",
  ].join("\n");
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
}
process.exit(0);
