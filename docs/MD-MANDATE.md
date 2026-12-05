<!-- Copied from PreviouslyUpcoming briefs/MD.md (merged in PR #265, 2026-12-04), so the Harness holds its own record. -->

> **Built as MD-H (Harness 0.22.0), 2026-12-05,** in `agents/orchestrator.md` ("Unattended runs", the **Mandate** rule) and `test/orchestrator.test.ts`. Calls made while building, where the brief left room:
> - **Where the mandate applies:** the stops step 5 would put to the person, which are "what is to be built has to change" and rule S1. A tier raised counts as a recommendable option.
> - **Not decided under a mandate,** in addition to D2's list: rules S3 and S5 (the gate or a tool refused), which the orchestrator never works around.
> - **A security or privacy trade-off** is a hard stop too, not only an S6 finding, so a mandate never reaches further on security than standing approval does.
> - **The budget's counting:** under a mandate, standing approvals count toward both the 5-a-run and the 2-a-task limits. With no mandate, standing approval's own limit is unchanged, so C1 holds.
> - **"Per plan run"** is read as one `RUN:` session. A `DECISION` run carries the same mandate as the run it continues.
> - **An unknown level after `mandate:`** means no mandate, and the report says so.
> - **The Judgement reason** goes in a `## Reason` section after `### Options` in the `MANDATE-*.md` record.

# MD: a decision mandate for unattended runs (Harness + pu)

**Status:** agreed by Mikkel on 2026-12-04: three named levels, the hard stops, and D3–D8. Runs before NAV and EV, so their long runs can go overnight under a mandate. It spans two repositories, so it splits into MD-H (Harness) then MD-P (pu) (D8). Each part reads nothing outside the repository it is planned in.

## Why

Mikkel, 2026-12-04: "It would be silly to ask an agent to run a 12 hour run overnight, but because it lacked mandate, it stopped 5 minutes into it."

A hand-back in an unattended run waits for the person. Overnight, that's the rest of the night. The person reviews every pull request before anything is merged, so a decision the agent takes and records can be confirmed or reversed in the morning. That costs some rework when it's wrong, not a lost night. The safety comes from the human merge, and from a short list of things no mandate ever covers.

## Today (Harness 0.21.3 at de48724; pu `main` at 857d06b)

- **Stops** (`agents/dispatcher.md`, rules S1–S6) come back to the orchestrator. In an unattended run, every choice the orchestrator would ask the person about becomes a hand-back (`agents/orchestrator.md`, "Unattended runs").
- **Standing approval** (H12, `orchestrator.md`, "Standing approval") already lets an unattended run decide two kinds of stop itself:
  1. a scope widening inside the feature;
  2. a protected test corrected with no production change.

  It records `human.intervention` with `decided: standing approval: …`, writes `<home>/handback/PLAN-n.m/STANDING-<ts>.md`, and allows at most two for one task.
- **It never covers:**
  - a fact only the person has;
  - a security or privacy trade-off;
  - a contract or data change;
  - a choice between two designs that both hold;
  - anything the brief says to hand back.
- **pu** starts an unattended run with `RUN: PLAN-n, unattended` (`HarnessRun.Prompt`). pu builds the pull request's Steering section from the hand-back and standing approval records (`HarnessSeries.cs:714-751`). It tells a hand-back from a decision by the `handback: ` and `decided: ` prefixes.

## Decisions

- **D1. Three named levels**. The flag is `--mandate <level>` on `pu harness run`, `pu harness series run` and `pu harness series resume`:

  | Level | Flag | What the agent may decide |
  |---|---|---|
  | Ask | none (default) | As today: standing approval only. |
  | Recommended | `--mandate recommended` | Also any stop where it would recommend one of the options, outside the hard stops: a behavior chosen between two readings, a design choice between options that both hold, a criterion clarified or added. It takes the option it recommends. |
  | Judgement | `--mandate judgement` | Also stops with no clear recommendation. It chooses an option or writes its own, with the reason in one or two sentences. |

- **D2. Hard stops, at every level**. These are always hand-backs:
  - **Security:** a high finding, or a medium still open after its fix round (S6). Never re-planned or fixed under mandate.
  - **Scope:** anything outside the repository, or outside the brief.
  - **Acceptance criteria:** a criterion dropped, weakened or reworded so it's easier to pass, or a test changed to pass, beyond standing approval's test correction (at most two per task, as today).
  - **Guarded changes:** credentials, deleting data, the commit gate (`routing.yaml`'s eval), design contracts, new packages or dependency changes, and pushing anywhere but the run's own branch.
  - **A contract or data change:** an API contract, schema, migration or stored data.
  - **A fact only the person has:** an id, a name, an account, a production value.
  - **Anything the brief says to hand back.**
- **D3. Every mandate decision is provisional and recorded**.
  - It's recorded like a standing approval, with its own prefix: `human.intervention` with `decided: mandate <level>: <the option, short>`.
  - It writes `<home>/handback/PLAN-n.m/MANDATE-<UTC ts>.md` in the HANDBACK.md template: the question, every option, the one taken marked `(taken: mandate <level>)`, and for Judgement the reason.
  - The plan's Decisions gain `(mandate <level>, provisional)` after it.
  - The run then continues from the baseline, as after a person's decision.
- **D4. A budget**.
  - At most **5 mandate decisions per plan run**, and at most **2 per task**, the same as standing approval and counted together with it. The next stop after either limit is a hand-back.
  - A task that stops again after a mandate decision is a hand-back, as the orchestrator's existing rule says ("a second stop says the first re-plan was wrong").
  - Many forks in one night usually means the brief was vague. Continuing would stack decisions on decisions.
- **D5. The pull request makes them reviewable**.
  - The Steering section lists mandate decisions under their own heading, "Decided by the agent under mandate (provisional)".
  - Each one gets a tick box ("confirmed"), the question, the options, the one taken, and the record's path.
  - The merge description's first lines say how many there are, so none is missed.
  - EV's series page shows them as "Agent, under mandate". EV-P publishes them with the other hand-backs.
- **D6. pu says the level out loud**.
  - **At the start:** `mandate       recommended: the agent takes its recommended option at a stop, up to 5 a plan; hard stops still hand back`.
  - **For each decision taken:** `decided       PLAN-n.m under mandate: <the option, short>`.
  - The level is part of the series state (`SERIES-n.json`), so `series resume` keeps it unless a new flag is given.
  - **The prompt:** `RUN: PLAN-n, unattended, mandate: <level>`. With no flag, the prompt is unchanged.
- **D7. pu refuses a mandate the Harness can't honor**. With `--mandate`, pu checks the installed Harness is at least MD-H's version. If not, it stops before launch and says to run `pu harness --update`, as the decision door checks for 0.18.1. An older Harness would read the prompt and ignore the mandate silently.
- **D8. Two parts, in this order**. Each part is safe alone: MD-H adds a mode nobody asks for yet, and MD-P asks for it.
  - **MD-H (Harness):**
    - `orchestrator.md`'s unattended section reads the mandate from the prompt and applies D1–D4.
    - The `MANDATE-*.md` record.
    - Tests for each level and each hard stop.
    - Version 0.22.0.
  - **MD-P (pu):**
    - The flag, D6's lines and the prompt.
    - The level kept in the series state.
    - D7's Harness version check.
    - The Steering section's mandate heading (D5).
    - Version bump.

## Acceptance criteria (sketch, finished per part)

- (C1) Without `--mandate`, a run's prompt, behavior and records are exactly as today. The existing tests pass unchanged.
- (C2) Under `recommended`, a stop whose choice is a design choice with a recommended option is decided, recorded (D3) and continued. The same stop under no mandate is a hand-back.
- (C3) Under `judgement`, a stop with no recommendation is decided with a written reason. Under `recommended`, the same stop is a hand-back.
- (C4) **Every hard stop in D2 is a hand-back at both levels.** There's at least one test per hard stop, including a security high, a criterion weakened, a new package, and a fact only the person has.
- (C5) The sixth mandate decision in a plan, or the third in a task (standing approvals counted), is a hand-back.
- (C6) The pull request's Steering section lists each mandate decision under its heading, with a tick box, and the merge description's first lines give their count.
- (C7) `series resume` keeps the series' level, and pu refuses `--mandate` with a Harness older than MD-H's version, starting nothing.
- (C8) **A rehearsal before the first real overnight run:**
  - On a scratch repository, a brief that is deliberately ambiguous runs under `recommended`.
  - It decides at least one stop, hands back on a planted hard stop (a new package), and its pull request shows both.

## Out of scope

- Mandates for interactive sittings: a person is there to ask.
- Merging, deploying, or anything after the pull request is opened.
- Changing standing approval's two kinds or its limit.
- A per-repository default mandate. It can come later, as a Harness policy in Settings, the way auto-apply did.
