import { existsSync, readFileSync } from "node:fs";
import { taskIdsIn } from "./ids.ts";

/** One item under a plan brief's `- Decisions:`, its continuation lines joined to it. */
interface DecisionItem { text: string; id: string | null; briefPointer: boolean; noCriterion: boolean }

const PD = /^PD([1-9]\d*)(?=[\s:]|$)/;
/** The ids a criterion's leading group may hold: a criterion C<n> or decision D<n> of the brief, or a plan decision PD<n>. */
const ID = /^(?:C|D|PD)[1-9]\d*$/;

/**
 * The items of a plan brief's `- Decisions:` list. An item starts at `  - ` (indented deeper than the
 * `- Decisions:` line); a non-blank line indented deeper than the item's dash continues it; the list ends at the
 * first non-blank line indented no deeper than `- Decisions:`, or at a heading. Only lines before the first task
 * heading are read: the Decisions belong to the brief.
 */
function decisionItems(body: string[]): DecisionItem[] {
  const indent = (l: string): number => l.match(/^\s*/)?.[0].length ?? 0;
  const items: { text: string[] }[] = [];
  let listIndent = -1;
  let itemIndent = -1;
  for (const line of body) {
    if (/^#{1,6}\s/.test(line)) { if (listIndent >= 0 || /^###\s+PLAN-/.test(line)) break; continue; }
    if (listIndent < 0) {
      if (/^\s*-\s*Decisions:\s*$/.test(line)) listIndent = indent(line);
      continue;
    }
    if (!line.trim()) continue;
    const at = indent(line);
    if (at <= listIndent) break;
    const item = line.match(/^(\s*)-\s+(.*)$/);
    if (item && (itemIndent < 0 || at <= itemIndent)) {
      itemIndent = at;
      items.push({ text: [item[2] ?? ""] });
    } else items.at(-1)?.text.push(line.trim());
  }
  return items.map(({ text }) => {
    const joined = text.join(" ").trim();
    const answer = joined.includes(": ") ? joined.slice(joined.indexOf(": ") + 2) : "";
    return {
      text: joined,
      id: joined.match(PD)?.[0] ?? null,
      briefPointer: /^as in `?briefs\//.test(answer),
      noCriterion: /\(no criterion\)\.?$/.test(joined),
    };
  });
}

/** The ids in an acceptance criterion's leading group, `(C3, PD1)`; none when there is no group of ids only. */
function citedIds(rest: string): string[] {
  const group = rest.match(/^\(([^)]*)\)/)?.[1];
  if (group === undefined) return [];
  const ids = group.split(",").map((s) => s.trim());
  return ids.length && ids.every((id) => ID.test(id)) ? ids : [];
}

/**
 * Whether a plan's agents may start, by what its brief's Decisions and its tasks' acceptance criteria cite.
 *
 * - Every plan (PD-J): each Decisions item starts with its id, `PD1 <question>: <answer> (…)`, numbered within the
 *   plan, and each id is cited by an acceptance criterion it shapes, `AC-2 (C3, PD1) …`, unless its item ends with
 *   `(no criterion)`. An item that only points to the brief (its answer starts with ``as in `briefs/``) needs no
 *   id and isn't checked. Refused: an item with no id, an id given twice, an id no criterion cites, and a criterion
 *   citing an id the Decisions don't have.
 * - A plan made from a programme phase (LN1) says so in its brief, `- From: PROG-n/PHASE-k`, and then every
 *   acceptance criterion cites the phase criterion it serves, `AC-1 (C3) …`, PD ids allowed beside it.
 * - Every task (HQ-H H1) has a `- Readers:` field: what reads what it changes, or `none (<why>)`. Only that the
 *   field is there is checked; whether the list is complete is the person's, at the score review.
 *
 * A PLAN.md that isn't there, or has no section for the plan, isn't checked (the intake gate speaks for that).
 * `detail` holds one line per problem, each saying what to do about it.
 */
export function citationVerdict(path: string, planId: string): { allowed: boolean; uncited: string[]; problems: string[]; detail: string } {
  const allowed = { allowed: true, uncited: [] as string[], problems: [] as string[], detail: "" };
  if (!existsSync(path)) return allowed;
  const lines = readFileSync(path, "utf8").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${planId}\\b(?!\\.)`).test(l));
  if (start < 0) return allowed;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  const body = lines.slice(start + 1, end < 0 ? undefined : end);

  const from = body.find((l) => /^\s*-\s*From:\s*PROG-\d+\/PHASE-\d+/.test(l))?.match(/PROG-\d+\/PHASE-\d+/)?.[0];

  const uncited: string[] = [];
  const cites = new Map<string, string[]>();
  const tasks: string[] = [];
  const withReaders = new Set<string>();
  let task: string | null = null;
  for (const line of body) {
    const heading = line.match(/^###\s+(PLAN-\d+(?:\.\d+)+)\b/);
    if (heading) { task = heading[1] ?? null; if (task) tasks.push(task); continue; }
    if (task && /^-\s*Readers:/.test(line)) withReaders.add(task);
    const ac = line.match(/^\s+-\s+(AC-\d+)\b\s*(.*)$/);
    if (!ac || !task) continue;
    const where = `${task}/${ac[1]}`;
    const ids = citedIds(ac[2] ?? "");
    if (from && !ids.some((id) => id.startsWith("C"))) uncited.push(where);
    for (const id of ids.filter((i) => i.startsWith("PD"))) cites.set(id, [...(cites.get(id) ?? []), where]);
  }

  const problems: string[] = [];
  if (from && uncited.length) {
    problems.push(`${planId} comes from ${from}, so each acceptance criterion cites the phase criterion it serves, as AC-k (C<n>). These don't: ${uncited.join(", ")}. Add the citations in PLAN.md, or ask the person if an acceptance criterion serves no criterion of the phase.`);
  }

  const items = decisionItems(body);
  const question = (text: string): string => {
    const q = text.includes(": ") ? text.slice(0, text.indexOf(": ")) : text;
    return `"${q.length > 60 ? `${q.slice(0, 57)}...` : q}"`;
  };
  const noId = items.filter((i) => !i.id && !i.briefPointer);
  if (noId.length) {
    problems.push(`${planId}'s Decisions has items with no PD id: ${noId.map((i) => question(i.text)).join(", ")}. Add the next free PD<n> at the start of each item in PLAN.md, or ask the person if one isn't a decision of this plan.`);
  }
  const counts = new Map<string, number>();
  for (const i of items) if (i.id) counts.set(i.id, (counts.get(i.id) ?? 0) + 1);
  const twice = [...counts].filter(([, n]) => n > 1).map(([id]) => id);
  if (twice.length) {
    problems.push(`${planId}'s Decisions gives ${twice.join(", ")} more than once. Add a new PD number for each decision that has none of its own in PLAN.md (never renumber one a criterion cites), or ask the person which decision the id belongs to.`);
  }
  const unshaped = [...new Set(items.filter((i) => i.id && !i.briefPointer && !i.noCriterion && !cites.has(i.id)).map((i) => i.id as string))];
  if (unshaped.length) {
    problems.push(`No acceptance criterion of ${planId} cites ${unshaped.join(", ")}. Add each to the criteria it shapes, as AC-k (PD<n>), or add (no criterion) to the end of its item, in PLAN.md, or ask the person which criteria it shapes.`);
  }
  const known = new Set(counts.keys());
  const unknown = [...cites].filter(([id]) => !known.has(id)).flatMap(([id, at]) => at.map((w) => `${w} (${id})`));
  if (unknown.length) {
    problems.push(`These acceptance criteria cite a PD id ${planId}'s Decisions doesn't have: ${unknown.join(", ")}. Add the decision in PLAN.md, or correct the citation, or ask the person which decision the criterion means.`);
  }

  const unread = tasks.filter((t) => !withReaders.has(t));
  if (unread.length) {
    problems.push(`${unread.join(", ")} ${unread.length === 1 ? "has" : "have"} no Readers. Search the code and tests for what reads what the task changes and list them under - Readers: in PLAN.md (or - Readers: none (<why>)), or ask the person.`);
  }

  if (problems.length === 0) return allowed;
  return { allowed: false, uncited, problems, detail: problems.join("\n") };
}

/** What the routing log takes from a task's PLAN.md section. */
export interface PlanSection {
  declaredFiles: number;
  dependsOn: string[];
  parallelGroup: string | null;
  criteria: number;
  justifications: Record<string, string>;
}

const DIMENSIONS = ["ambiguity", "blast", "coupling", "novelty", "reversibility", "verification"];

/**
 * The parts of a task's PLAN.md section that the routing log needs. The section starts at
 * "### PLAN-7.2 — title" and runs to the next heading; the bullet format is the orchestrator's
 * template (agents/orchestrator.md). Returns null when the section isn't there.
 */
export function planSection(path: string, taskId: string): PlanSection | null {
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, "utf8").replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => new RegExp(`^#{2,4}\\s+${taskId.replace(".", "\\.")}\\b`).test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^#{1,4}\s/.test(l));
  const body = lines.slice(start + 1, end < 0 ? undefined : end);

  const field = (name: string): string => body.find((l) => new RegExp(`^\\s*-\\s*${name}\\s*:`, "i").test(l))?.replace(/^[^:]*:\s*/, "") ?? "";
  const listUnder = (name: string): string[] => {
    const at = body.findIndex((l) => new RegExp(`^\\s*-\\s*${name}\\s*:\\s*$`, "i").test(l));
    if (at < 0) return [];
    const items: string[] = [];
    for (const l of body.slice(at + 1)) {
      if (/^\s{2,}-\s+/.test(l)) items.push(l.replace(/^\s+-\s+/, ""));
      else if (l.trim()) break;
    }
    return items;
  };

  const scope = field("Scope");
  const justifications: Record<string, string> = {};
  for (const item of listUnder("Justifications")) {
    const [name, ...reason] = item.split(":");
    const key = (name ?? "").trim().toLowerCase();
    if (DIMENSIONS.includes(key) && reason.join(":").trim()) justifications[key] = reason.join(":").trim().slice(0, 200);
  }
  return {
    declaredFiles: scope && !/^none$/i.test(scope.trim()) ? scope.split(",").filter((s) => s.trim()).length : 0,
    dependsOn: taskIdsIn(field("Depends on")),
    parallelGroup: field("Parallel group").trim() || null,
    criteria: listUnder("Acceptance criteria").filter((l) => /^AC-\d+/.test(l)).length,
    justifications,
  };
}
