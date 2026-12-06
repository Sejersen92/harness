> **Built as PD-J (Harness 0.23.0), 2026-12-06,** in `agents/orchestrator.md` (step 0's Decisions, step 1's citation rule, the brief and task templates, the **Judgement records** rule in "Unattended runs" and the JUDGEMENT template), `agents/impl-t1.md`–`impl-t4.md` and `agents/evaluator.md` (`Choices:`), `agents/dispatcher.md` (passes `Choices:` on), `src/lib/plan.ts` (`citationVerdict`), and the tests in `test/lineage.test.ts` and `test/orchestrator.test.ts`. Calls made while building, where the brief left room:
> - **The dispatcher carries `Choices:`.** The orchestrator never reads an implementer's or the evaluator's report itself; the dispatcher does. So the dispatcher's report gains the `Choices:` lines, word for word, under their task and report.
> - **Decisions added at a stop, by standing approval, under a mandate or from a person's `DECISION`** take the next free `PD<n>` too, and are cited or marked `(no criterion)`. Otherwise the gate would refuse the re-dispatch. `(no criterion)` goes last, after `(standing approval)` or `(mandate <level>, provisional)`.
> - **A brief-pointer item that carries an id anyway** still counts as a known id (a criterion may cite it, and it may not be given twice), but is never required to be cited.
> - **Only an all-ids group is a citation.** A criterion's leading group is read as citations only when every entry is a `C<n>` or a `PD<n>`; `AC-1 (when empty) …` cites nothing.
> - **The gate texts moved into `citationVerdict`.** Each problem is one line that ends with what to do; the hook prints `harness: intake gate: ` and the lines.
> - **A judgement record changes nothing in `PLAN.md`**: it is a record of a choice, not a decision written into the plan.

# PD-J: plan decisions with ids, and judgement records (Harness)

**Status:** decided by Mikkel on 2026-12-06. One branch, `feat/pd-judgement`, version 0.23.0.

## Why

Mikkel, 2026-12-06: "Being able to see EVERYTHING is all that matters. When we run --mandate judgement it is paramount we know when, why and how that judgement was made."

Two gaps stood in the way:

- **Plan decisions had no ids.** A decision was written `  - <question>: <the answer> (…)`. Readers downstream numbered them by position (PLAN-n/PD1…), so inserting one in a revision shifted every later number, and no acceptance criterion could say which decision shaped it.
- **Only stops were recorded.** MANDATE-, STANDING- and HANDBACK records exist for stops. The many smaller choices agents make that never become a stop (how to read a test, a field name, an order, an interpretation the brief didn't settle) lived only in run transcripts.

## H1. Plan decisions get written ids; criteria cite them; the intake gate enforces it

**The decision item** (the PLAN.md brief template):

```markdown
- Decisions:
  - PD1 <question>: <the answer> (the person | handed to the orchestrator: <what was chosen>)
  - PD2 <question>: <the answer> (the person | handed to the orchestrator: <what was chosen>) (no criterion)
```

- Ids are `PD1`, `PD2`… in order within the plan. A decision added in a revision takes the next free number. Numbers are never reused or renumbered.
- A decision that shapes no acceptance criterion (e.g. "one plan, one PR") ends its item with ` (no criterion)`.
- **Exception, unchanged:** an item that only points to the brief (its text after the first `": "` starts with ``as in `briefs/`` or `as in briefs/`) gets no id and is not checked.
- An item may run over several lines: lines indented deeper than its `  - ` continue it.

**The citing criterion** (the PLAN.md task template), for every plan:

```markdown
- Acceptance criteria:
  - AC-1 (PD1) <observable, testable statement>
  - AC-2 (C3, PD1) <…>   (a plan from a programme phase: its phase criteria first)
```

**The intake gate** (`citationVerdict` in `src/lib/plan.ts`, called for every Harness dispatch) refuses to start an agent on a plan when:

1. a Decisions item (other than a brief pointer) has no `PD<n>` id;
2. an id is given twice in the plan;
3. a `PD<n>` is cited by no acceptance criterion of the plan's tasks and its item isn't marked `(no criterion)`;
4. an acceptance criterion cites a `PD<n>` the plan's Decisions doesn't have.

The programme-phase rule stays: every criterion of a plan with `- From: PROG-n/PHASE-k` cites a phase criterion `C<n>`. PD ids may share its group, as long as one C id is there: `(C3, PD1)`.

The refusals, one line per problem after `harness: intake gate: `:

- `PLAN-n's Decisions has items with no PD id: "<question>", …. Add the next free PD<n> at the start of each item in PLAN.md, or ask the person if one isn't a decision of this plan.`
- `PLAN-n's Decisions gives PD2 more than once. Add a new PD number for each decision that has none of its own in PLAN.md (never renumber one a criterion cites), or ask the person which decision the id belongs to.`
- `No acceptance criterion of PLAN-n cites PD3. Add each to the criteria it shapes, as AC-k (PD<n>), or add (no criterion) to the end of its item, in PLAN.md, or ask the person which criteria it shapes.`
- `These acceptance criteria cite a PD id PLAN-n's Decisions doesn't have: PLAN-n.m/AC-2 (PD9). Add the decision in PLAN.md, or correct the citation, or ask the person which decision the criterion means.`
- (unchanged) `PLAN-n comes from PROG-n/PHASE-k, so each acceptance criterion cites the phase criterion it serves, as AC-k (C<n>). These don't: …. Add the citations in PLAN.md, or ask the person if an acceptance criterion serves no criterion of the phase.`

## H2. Under `mandate: judgement`, every unsettled choice is a JUDGEMENT record

- **Implementers and the evaluator** end every report with `Choices:`: each choice the brief, plan and criteria didn't settle (what, the options seen, the one taken, why), or `Choices: none`. The dispatcher copies them into its report.
- **The orchestrator**, in a run started `RUN: PLAN-n, unattended, mandate: judgement`, records each one (and its own):
  - the event `harness-emit human.intervention --task PLAN-n.m --data '{"reason":"decided: judgement: <the choice, short>"}'`. The prefix `decided: judgement: ` is fixed and overlaps neither `decided: mandate ` (a stop decided under a mandate, `decided: mandate <level>: …`) nor `decided: standing approval: ` nor `handback: `;
  - the file `<home>/handback/PLAN-n.m/JUDGEMENT-<UTC yyyyMMddTHHmmssZ>.md`, one per choice, in the HANDBACK.md shape:

    ```markdown
    # JUDGEMENT: PLAN-n.m — <the choice, in a few words>

    ## What was open
    <what the brief, the plan and the criteria left unsettled, and where it showed up: the file, the criterion as PLAN-n.m/AC-k, the test; who chose (implementer, evaluator or orchestrator) and at which step>

    ## Evidence
    - <the brief's or the plan's line, the agent's Choices line, the code or the test, quoted short>

    ## Question
    <the choice, as the one question it answered, in one or two sentences>

    ### Options
    - (a) <an option seen> — <what it means> (recommended) (taken: judgement)
    - (b) <…> — <…>

    ## Reason
    <why the option taken was taken, in one or two sentences>
    ```
- **A judgement record is not a stop.** It doesn't count toward the mandate budget (5 a run, 2 a task), changes nothing in `PLAN.md`, and the run goes on. Anything on the hard-stop list (security, scope, acceptance criteria, guarded changes, a contract or data change, a fact only the person has, anything the brief says to hand back) is still a stop, never a judgement record.
- **The report** (step 6) lists each judgement record like the mandate decisions: the task, the choice, the option taken, the record's path.
- **Under any other mandate, or none,** nothing changes: no judgement records, no `decided: judgement: ` events; the orchestrator may mention the reported choices.

## What downstream reads (PreviouslyUpcoming pu and web)

- **PD ids from the item start:** `^PD[1-9]\d*` at the start of each Decisions item's text; no longer numbered by position. Brief-pointer items carry none.
- **PD cites in AC groups:** the `PD<n>` entries of an acceptance criterion's leading group, `AC-2 (C3, PD1) …`, beside any `C<n>`.
- **`(no criterion)`** at the end of a decision item: a decision that deliberately shapes no criterion.
- **`decided: judgement: ` events:** `human.intervention` whose reason starts with that prefix is kind `judgement` (HarnessSeries.Classify), distinct from `decided: mandate <level>: `, `decided: standing approval: ` and `handback: `.
- **`JUDGEMENT-*.md` records** in `<home>/handback/PLAN-n.m/`, beside STANDING- and MANDATE-, with `## What was open`, `## Evidence`, `## Question`, `### Options` (`(taken: judgement)`, `(recommended)`) and `## Reason`.

## Out of scope

- Changing what a mandate may decide, its hard stops or its budget.
- Judgement records under `recommended` or with no mandate.
- Renumbering the decisions of plans written before 0.23.0: such a plan is refused by the gate until its decisions carry ids and are cited.
