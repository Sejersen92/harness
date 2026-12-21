# FN-1H: a series sitting held from the phone, one turn at a time

**Status:** DECIDED, 2026-12-21: Mikkel took FN-1 Q1–Q4 as recommended (asked in PreviouslyUpcoming's `briefs/FN-1P.md`). Q1 (a) puts the phone-sitting protocol here, in the Harness. **Read nothing outside this repository:** the protocol below is copied word for word into `briefs/FN-1P.md` in PreviouslyUpcoming, which builds the other side.

## Why

PreviouslyUpcoming's FN-1 lets Mikkel start a planning sitting (`SERIES: <brief>`) from his phone and answer its questions there. pu will run the orchestrator headless (`claude -p`, AskUserQuestion disallowed), publish each reply to the phone, and send each answer back with `claude -p --resume <session>`.

The orchestrator has no protocol for that today:
- Intake says "Run headless (`-p`), you can't ask: write the open questions as your reply and stop. Dispatch nothing." (`agents/orchestrator.md:39`). It gives no format, and nothing says how a later turn brings the answers.
- The score review says "Headless, or the person doesn't answer: record without `review`, which reads as not reviewed." (`agents/orchestrator.md:79`). Agreeing at the review is also what approves the plan's test edits (`:75`). A phone sitting would therefore end with an unreviewed plan and unapproved test edits, although a person answered.
- The series section assumes the person is at the keyboard: "every question the feature raises is asked now, or not at all" (`:116`), with "One score review for the whole series: one AskUserQuestion" (`:121`).

It has worked once by hand. GV1a (2026-11-06) ran `claude -p` with `SERIES: <brief>`, `--disallowedTools AskUserQuestion` and an extra instruction to write the questions as a numbered list and stop, then sent each answer with `claude -p --resume`. It took three turns: intake round 1, then the answers with round 2 and the tasks, then the score review (PreviouslyUpcoming `GV1-PLAN.md:26-34`). FN-1H writes that down as a mode of the orchestrator, so it doesn't depend on an instruction pu adds.

## Today (facts checked 2026-12-21 on `main` at 0b1fe11, plugin 0.24.1)

- `agents/orchestrator.md:6`: the orchestrator's tools include AskUserQuestion.
- `:37`: intake asks with AskUserQuestion, at most 4 questions per round, until ambiguity is at or under the threshold.
- `:39`: the headless rule quoted above.
- `:75-79`: the score review and how `task.scored` records `review` (`{"verdict":"agreed"|"overruled","by":"human",…}`), and the headless line.
- `:114-123`: the series section, `SERIES: <brief>`.
- `schema/harness.events.v1.json:218`: "Absent: not reviewed, as in a headless run." `test/intake.test.ts:101`: a review's `by` must be human.
- No file in this repository mentions `--resume`.

## The protocol (copied word for word into PreviouslyUpcoming's `briefs/FN-1P.md`)

- **S1. Start.** The first message is `SERIES: <brief path>, phone`. The session runs as `claude -p` with AskUserQuestion disallowed. Every later turn is `claude -p --resume <session>`, and its whole message is the person's answer, as typed.
- **S2. Asking.** Wherever a series sitting would call AskUserQuestion (intake rounds, the score review, anything else), a phone sitting writes the questions as its reply instead and stops. There are at most 4 questions per reply, numbered `1.`, `2.`…. Under each question are its options, one per line, as `(a) <text>`, with ` (recommended)` after the one recommended, and then one line of reason. The score review is one question: the task table as the series section asks for it, then `(a) Agree` and `(b) Adjust: say what to change`.
- **S3. The last line.** Every reply ends with exactly one of these lines, alone on the last line:
  - `SITTING: waiting` when the reply asks something,
  - `SITTING: done SERIES-n` when the series and its plans are written and scored,
  - `SITTING: stopped <one-line reason>` when the sitting can't go on (for example, the brief reads outside the repository).
- **S4. Answers.** The next message is the person's answer, in their own words. "Go with your recommendations" means the recommended option for every question in the last reply. An answer counts as given by the person at the keyboard: intake records the round as usual, and a score review answered "Agree" or with adjustments is recorded with `"by":"human"`, which approves the plan's test edits as at the keyboard.
- **S5. Unclear answers.** When an answer leaves a question unsettled, ask it again in the next reply. Never guess it.
- **S6. Nothing else changes.** A phone sitting dispatches nothing, as any series sitting. It writes the same `PLAN.md`, `SERIES-n.md` and events as a sitting at the keyboard.

## Success criteria

- C1. `agents/orchestrator.md` describes the phone mode (S1–S6). The headless line at `:79` reads so that a phone sitting's answered review is recorded as reviewed, and an unanswered headless one stays unreviewed.
- C2. A test in `test/` holds the orchestrator text to S1–S3: the start marker, the reply format and the three last lines. The existing intake test (`by` must be human) passes unchanged.
- C3. A sitting at the keyboard (`SERIES: <brief>` without `, phone`) behaves exactly as today.
- C4. The plugin version goes up by one minor version (0.25.0), with a CHANGELOG or README line naming the phone mode. PreviouslyUpcoming's pu checks for that version before it starts a phone sitting.

## Boundaries

- **Must not change:** `RUN:` runs; the event schema (no new fields: the answer's source is not recorded in FN-1); the dispatcher and implementers; a sitting at the keyboard.
- **Out of scope:** how pu launches, stores and resumes the session, the phone pages and the hub (FN-1P, FN-1A).

## Open questions for the planning sitting (not for Mikkel)

- Whether S1–S6 sit in the series section or as their own short section that the series section points to.
- How to test agent text without making the test brittle: the markers and the three last lines are exact, everything else is free.
