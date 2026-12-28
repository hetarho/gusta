---
gusta-kind: review
---
# REVIEW token-cost-261224
> st:converted@261228 | scope:all | at:6196b8b | base:ARCH@26

## summary
- Four measured changes lower what a delegated task costs with the same checked result. The largest is the route: with the reviewer at high, one step below the planned one held on four past tasks, 17% to 44% cheaper.
- Biggest risk: the reviewer rule turns a lower worker effort into a max-effort review. With gpt-6.1-terra that review read over ten times the tokens and left two of three sonnet@medium loops unfinished; 10 of its 13 requests for changes on T135 named no defect that deserved one.
- With gpt-6-luna, the model the route picks for a sonnet@medium worker, the max-effort review read 3.4 times the tokens and missed a defect that landed in one of three loops.
- Since the measurement a delegated session runs at its tool's own setting by default (ARCH r39). F2, F3 and F4 concern tools routed by difficulty or with one model; F1 concerns every Claude loop unit; F6 is fixed.

## findings
- F1 [o] P2 src/agent-adapter.mjs:352: loop units write their prompt cache in the 1-hour class ← units whose waits stay under five minutes cost 18% to 24% less in the 5-minute class, for the same result →ARCH-29 →T691 →T692 →T693
- F2 [o] P2 src/vibe-loop.mjs:916: a review fix task is written without `run:` ← a fix unit without a route ran on the tool's own setting at $0.47 to $2.05, against $0.31 to $0.33 on its task's route →ARCH-15 →T690
- F3 [o] P2 src/agent-route.mjs:162: a reviewer's effort follows its worker's score up to max ← a sonnet@medium or opus@medium worker gets a max review; with gpt-6.1-terra at max on sonnet@medium work 2 of 3 loops ended parked →ARCH-15 →T689 →T693
- F4 [?] P2 skills/gusta-create-task/SKILL.md:39: the planner's `run:` sits one step above what finished the task ← with the reviewer at high, on four past tasks the step below kept every check and cost 17% to 44% less
- F5 [?] P3 src/agent-adapter.mjs:385: read-only roles start in plan mode, where the tool runs the balanced class for the smallest ← a `simple` scout or a small reviewer is billed as balanced
- F6 [o] P2 src/vibe-check.mjs:267: bug: the failed-test pattern lacks the mark `node --test` prints (✖) ← `failedTests` stayed empty in 9 of 9 failed checks, so each repair searches the log →T649

## notes

### method
- Baseline 91c1741 (0.25.4). Line numbers in the findings are at 6196b8b. Measured 261224 on one shared machine.
- Each run is a clean start of the kit's own `vibe loop` on a fixture: this repository at the commit before a past task, with that task open. Review is on for every task, with a codex reviewer.
- Tasks. T135 (planned claude/sonnet@high) was fixed before any hypothesis. T115 (claude/opus@medium) was named as the held-out task before any arm ran. T110 (sonnet@high) and T151 (opus@medium) were held out for the route question.
- Metrics, thresholds and each arm were written down before the arm ran. A win is a first-unit median at least 15% under the baseline with the quality line kept and no more fix rounds than the baseline; less is undecided.
- Quality line of a run: exit 0, objective complete, shared gate passed, and the task's oracle in full on the landed result; on T115 the baseline's 21 of 22.
- "Objective complete" joined the line before the T110 and T151 arms and is applied to the earlier arms too. By the line written before it ran, efR is 3 of 3 and loses on fix rounds.
- Oracles. T135: a behaviour probe of four checks. T115: the 22 tests of the accepted implementation. T110 and T151: a contract suite written from the task document alone (29 and 21 tests).
- The T110 and T151 contract suites caught every one of 12 planted wrong edits. The accepted implementation's own tests (20 and 78) are reported beside them as "original".
- Money is the list price of the tokens each Claude session reports. "First unit" is the session that implements the task; "closure" adds every later unit of the run. Codex use is given in tokens.
- List prices per million tokens, as input / 5-minute cache write / 1-hour cache write / cache read / output: sonnet 2 / 2.5 / 4 / 0.1 / 10, opus 4 / 5 / 8 / 0.2 / 20.
- The same for fable 8 / 10 / 16 / 0.2 / 40 and haiku 0.1 / 0.125 / 0.2 / 0.01 / 0.5. A haiku request whose whole input passes 100,000 tokens is billed at five times that rate in the tool's own cost report (fitted on nine sessions).
- These prices reproduce the cost the tool itself reports for every unit session of the 49 loops. They were not compared with a published price list.
- A six-day window of real sessions on the same machine (285 Claude sessions of this repository and two other projects) gives the share of each kind of session and the gaps between requests.
- 159 runs in all: 49 loops and 110 stand-alone reviews.

### T135, planned claude/sonnet@high
- Columns: runs with the quality line / first commits that pass the probe / reviews that asked for changes / first unit median (range) / closure mean / reviewer the run used / Codex input median.

| arm | what differs from the baseline | quality | first commit | changes asked | first unit | closure | reviewer | Codex input |
|---|---|---|---|---|---|---|---|---|
| cvp | nothing | 3/3 | 2/3 | 1 | $0.740 ($0.637–$0.836) | $1.393 | gpt-6.1-terra@high | 216k |
| clb | a unit closes in one call | 3/3 | 3/3 | 0 | $0.750 ($0.645–$0.803) | $0.733 | gpt-6.1-terra@high | 146k |
| ttl | units in the 5-minute cache class | 2/2 | 1/1 | 0 | $0.539, $0.682 billed | $0.611 billed | gpt-6.1-terra@high | 202k |
| hk | haiku@high | 0/3 | 0/3 | 0 | $0.144 ($0.088–$0.196) | $0.143 | gpt-6-luna@high | 180k |
| efm | sonnet@medium | 2/3 | 2/3 | 2 | $0.541 ($0.427–$0.548) | $0.670 | gpt-6-luna@max | 738k |
| efR | sonnet@medium, reviewer model named | 1/3 | 3/3 | 6 | $0.499 ($0.474–$0.556) | $1.597 | gpt-6.1-terra@max | 5,177k |
| efH | sonnet@medium, reviewer held | 3/3 | 3/3 | 1 | $0.489 ($0.452–$0.557) | $0.620 | gpt-6.1-terra@high | 233k |
| bsS | task document names the field contract, reviewer model named | 2/2 | 2/2 | 0 | $0.816 ($0.756–$0.875) | $0.816 | gpt-6.1-terra@high | 209k |
| hkS | that document, haiku@high, reviewer model named | 3/3 | 3/3 | 2 | $0.077 ($0.062–$0.245) | $0.167 | gpt-6.1-terra@high | 201k |

- cvp is the baseline fixed in advance. Its second run needed one fix round, and that fix unit ran on the tool's own setting (fable, $1.968): closure $2.604 against $0.836 and $0.740.
- ttl. The same tokens cost $0.678 and $0.842 in the 1-hour class (−20.5% and −19.0%). No cache entry expired inside a session. One first commit was not scored.
- hk. All three runs chose a whole-list field contract, passed tests, gate and review, and failed the probe 2 of 4. The reviewer followed the worker down to the smallest class.
- efm. One run landed with a real defect (an all-projects save starts from the project's choices) that its reviewer did not report.
- efR. Two runs spent two fix rounds each on findings that were minor or outside the task and ended parked, objective not complete. Their closures were $2.009 and $2.226.
- hkS. All three landed results pass the probe. One of them keeps a regression the probe does not cover: a fix the reviewer demanded dropped an inherited choice, and the loop ended with it.
- hk and hkS differ in two things: the task document and the reviewer, gpt-6-luna@high as routed against gpt-6.1-terra@high as named.
- Pooled over ten runs on the planned route (cvp, clb, bsS and ttl priced in the 1-hour class) the first unit is $0.753 ($0.637–$0.875). Nine sonnet@medium runs give $0.499 ($0.427–$0.557), −34%.
- First commits passed the probe in 8 of 9 scored runs on either route.
- Wall time, median per run: cvp 553 s, clb 667 s, efm 1,011 s, efR 1,682 s, efH 662 s.

### T115, planned claude/opus@medium
| arm | what differs from the baseline | result, of 22 | changes asked | first unit | closure | reviewer | Codex input |
|---|---|---|---|---|---|---|---|
| fna | nothing | 21, 21 | 1 | $1.016, $0.944 | $1.016, $1.412 | gpt-6.1-terra@max | 2,059k, 1,984k |
| fnc | one-call close, 5-minute units, fix task on its task's route | 21, 21 | 1 | $0.705, $0.746 billed | $0.705, $0.993 billed | gpt-6.1-terra@max | 1,884k, 3,140k |
| t5s | sonnet@high, reviewer model named | 21, 21 | 0 | $0.824, $0.693 | $0.824, $0.693 | gpt-6.1-terra@high | 132k, 167k |
| t5h | haiku@high, reviewer model named | 20, 20 | 0 | $0.317, $0.412 | $0.317, $0.412 | gpt-6.1-terra@high | 166k, 235k |

- An independent implementation misses one reference test through wording, in every arm. Arms are compared with each other, as fixed in advance.
- fnc. Priced in the 1-hour class its first units are $0.932 and $0.973, 2.8% under fna. The tokens are about the same and the class makes the rest: −24.4% and −23.3% on its own tokens, −26% billed against fna.
- The fix unit of the second fna run cost $0.467 without a route (opus at the tool's own effort). That of the second fnc run cost $0.247 on its task's route, $0.332 in the 1-hour class.
- t5s is 22.6% under fna on the first unit, with the same reference result. To closure it is 37.5% under; the difference is the one fix unit ($0.467) that the baseline's max-effort reviewer asked for.
- t5h. Both runs miss a second test through a real defect, and the reviewer approved both. The second did not land: its shared gate failed on an unrelated timing test that passes alone 3 of 3. Its commit is scored.
- The max-effort reviewer asked for changes once in fna and once in fnc: one P2 each, the same race between a new conversation and an opening engine. Each worker fixed it with a regression test. Nobody judged whether it deserved a block.

### T110, planned claude/sonnet@high, and T151, planned claude/opus@medium
- The reviewer is held at codex gpt-6.1-terra@high in every arm, through a harness-only copy of the kit. Two runs per arm. Every run was approved at the first review.

| task | arm | route | contract | original | first unit | Codex input |
|---|---|---|---|---|---|---|
| T110 | x0p | sonnet@high | 29/29, 29/29 | 18/20, 19/20 | $0.623, $0.548 | 114k, 108k |
| T110 | x0m | sonnet@medium | 29/29, 29/29 | 19/20, 19/20 | $0.336, $0.324 | 131k, 111k |
| T110 | x0h | haiku@high | 29/29, 29/29 | 19/20, 19/20 | $0.217, $0.062 | 121k, 112k |
| T151 | x1p | opus@medium | 21/21, 21/21 | 78/78, 78/78 | $0.963, $0.959 | 160k, 159k |
| T151 | x1s | sonnet@high | 21/21, 21/21 | 78/78, 78/78 | $0.785, $0.820 | 163k, 88k |
| T151 | x1m | sonnet@medium | 21/21, 21/21 | 78/78, 78/78 | $0.534, $0.514 | 123k, 231k |

- T110 reading. The task note and HYPER-10 name different floors for one value (`size-target`). A contract in either reading counts as full; this was written down before any lower-arm result was read.
- The first x0p run took the HYPER-10 reading and said so in its result (27 of 29 in the note's reading). Every other T110 run took the note's reading.
- x0m is 43.7% under x0p. x1s is 16.5% and x1m 45.5% under x1p. No lower arm needed a fix round.
- x1m is two steps below the planned route and was added after the first x1p and x1s results were known. One step below on the four tasks is 16.5% (T151), 22.6% (T115), 33.8% (T135) and 43.7% (T110).
- x0h. First commits are scored. The first run's shared gate failed on an unrelated timing test that passes alone 3 of 3, so that run did not land.

### fix task route
- A fix unit for a sonnet@high task on the tool's own setting (fable): $2.049. Three with that task's route given on the command line: $0.322, $0.313, $0.306. All four landed with the probe passed and were approved.
- Fixture of these four: the second baseline run's first commit with its review fix task open.
- The variant that carries the route in the fix task ran once, in the second fnc run ($0.247 billed).
- These ran before a session without `run:` got a model by difficulty. Under that rule such a fix unit starts at opus@high, which no run here priced.

### reviewers alone
- The same reviewer job the loop saves, run stand-alone on fixed commit ranges of T135: five with one known defect each (three seeded, two real) and one clean.
- Columns: defect runs with a P1 or P2 finding that names the defect / runs that named it at any priority / clean runs approved / per review.

| reviewer | blocked | named | clean approved | per review |
|---|---|---|---|---|
| claude sonnet@high | 19/24 | 23/24 | 4/4 | $0.344 median, 58–122 s |
| claude sonnet@medium | 11/15 | 14/15 | 2/2 | $0.216 median, 31–54 s |
| claude haiku@high, outside plan mode | 11/15 | 14/15 | 2/2 | $0.016 median, 52–126 s |
| codex gpt-6.1-terra@high | 14/15 | 14/15 | 1/2 | 108k–267k input (median 134k), 13–23 s |
| codex gpt-6.1-terra@max | 4/4 | 4/4 | 0/3 | 0.5M–2.3M input (median 2.1M), 117–248 s |
| codex gpt-6-luna@max | 4/6 | 4/6 | – | 301k–633k input, 155–269 s |

- By verdict gpt-6.1-terra@high asked for changes in 15 of 15 defect runs and gpt-6-luna@max in 5 of 6: one run each blocked on another finding.
- A Claude reviewer often names a defect as P3 and approves. That is why "named" is above "blocked" for all three.
- Seven of the ten runs that named a defect as P3 and approved are on one seeded defect. Without its range the blocked column is 18/21, 11/12, 10/12, 12/12 and 3/3 for the first five rows.
- A haiku reviewer asked for in plan mode was answered by sonnet; those eight runs are counted in the sonnet@high row. The haiku row comes from a harness-only copy that starts read-only tools without plan mode.
- Not every reviewer ran on every range: sonnet@medium has no run on one real defect and gpt-6.1-terra@max none on one seeded defect.
- gpt-6-luna@max ran on the two real defects only, where gpt-6.1-terra@high blocked 6 of 6.
- The two first hk results (whole-list contract, tests passing) were reviewed three times per reviewer. sonnet@high and haiku@high approved 6 of 6 each; gpt-6.1-terra@high approved 3 of 6.

### what the reviews found
- Six sessions classed the 57 findings of 22 T135 reviews against the code: the 13 loop reviews that had a finding, the seven stand-alone max reviews and the two stand-alone high reviews of the clean range.
- A judge then ran the save scenarios on the commits and tried to overturn every finding classed as deserving a block, every theme two checkers had classed differently and the two-user class. Three classes changed. None states something false.

| reviewer | reviews | findings | deserved a block | minor | older or outside the task | asked for changes | justified |
|---|---|---|---|---|---|---|---|
| gpt-6.1-terra@max in loops | 6 | 24 | 0 | 11 | 13 | 6 | 0 |
| gpt-6.1-terra@max alone | 7 | 24 | 3 | 1 | 20 | 7 | 3 |
| gpt-6.1-terra@high | 6 | 6 | 3 | 2 | 1 | 5 | 3 |
| gpt-6-luna@max | 2 | 2 | 0 | 1 | 1 | 2 | 0 |

- One more review has no recorded model: it approved with one minor finding. Totals: 6 deserved a block, 16 minor, 35 older or outside the task.
- The judge classed one seeded defect (a refused save still writes the Yammy level; the probe fails on it) as minor, its closest call. Counted as deserving a block, the max-alone row is 4 / 0 / 20 with 4 of 7 justified and the totals are 7 / 15 / 35. High effort found it in 2 of 3 runs.
- Loop reviews without a finding are not in the table. With them gpt-6.1-terra@max asked for changes in 6 of 7 loop reviews, gpt-6-luna@max in 2 of 5 and gpt-6.1-terra@high in 4 of 19. The twentieth review of those arms has no recorded model, and the four reviews of the fix-route runs are not counted.
- The 22 reviews are of T135 and its two fix tasks. The T115 reviews and the other stand-alone runs were not classed.
- 29 of those 35 are one older fact about a two-user server, where the server acts as the service user and project sessions as the project user: 20 about settings, 9 about the model list the sheet shows (see the last notes). Every one was raised at max effort.
- On T135, dropping max loses no finding that deserved a block: each of the three was also found at high effort on the same commit, in 10 of 10 runs.
- At gpt-6.1-terra@high 3 of 16 first reviews of a T135 commit in loops asked for changes, 2 of them rightly. The 13 approved commits hold none of the four defects classed as deserving a block.
- The three gpt-6-luna@high first reviews approved the hk commits, which fail the probe.
- In the two parked loops 9 of the 15 findings of later rounds exist only in code the reviewer had demanded one round earlier, and the other 6 partly.
- By the rule measured here an opus@medium worker gets a max review as well. The six-day window holds 33 Claude reviews at max effort (77% of what Claude reviewers cost) and 46 Codex reviews at gpt-6.1-terra@max (86.6M input tokens), plus 3 at gpt-6-luna@max.

### cache class of a unit
- Replay of the 87 real units of the six-day window (two projects, 1,844 requests), billed $155.72 in the 1-hour class.

| assumption | against billed |
|---|---|
| every write in the 5-minute class, measured gaps ($126.52) | −18.7% |
| the same, sessions that start after another one's cache has gone start cold | −18.4% |
| the same, every session starts cold | −17.5% |
| every gap 1.25 times as long | −18.1% |
| every gap twice as long | −12.5% |

- Of 1,757 gaps between requests none passed 300 s and 3 passed 240 s. The saving ends at 65 expiries (0.7 per unit), or with every gap three times as long.
- One expiry costs about $0.45; a unit without one saves about $0.34.
- The design notes hold an earlier replay of 30 days to 12-17: +4% for units, the cache written again after long waits for a check. The later window has no such gap.
- A later look at the 94 Claude units this clone had kept by about 08:10Z on 12-24 found one wait over five minutes: 610 s after a command, inside a unit that three quiet units preceded.
- So the class has to follow measured waits, not a fixed choice: one wait over five minutes in most units turns the saving into a loss.

### the six-day window
- By list price the conversations with the owner are the largest kind of session in the window, before their sub-agents.
- Of the unit dollars, units that started without a route: request planning $30.32, gate repairs $14.34, tasks without `run:` $4.64.

### findings, one by one
- F1. Supported by the ttl and fnc rows and the replay. Variant commit eac528de sets the class for every unit, without a guard.
- F2. Supported by the fix task rows. Variant commit b109c4b9 changes the review fix only; the other callers of `queueRepair` were not run.
- F3. Supported by efm, efR and efH, the stand-alone rows and the finding classes. Harness commit d46d0097 holds the reviewer's effort for a run.
- F3 rule. The decision keeps the reviewer's class at its worker's and takes the effort down to high. Measured: a balanced reviewer at high for haiku, sonnet and opus workers. Not measured: a larger reviewer class at high.
- F3 limit. That max adds nothing is shown on T135 only. On T115 the max review raised the race above, no review at high read those commits, and the high-effort reviewer approved both haiku results that miss a reference test.
- F4. Supported by x0m, x1s, t5s and the pooled T135 rows. Two runs per arm show a 30% effect, not a 15% one, and two of the four savings are under 30%.
- F4. With the reviewer at gpt-6.1-terra@high no run of these arms fell below the quality line (efH, x0m, x1s, x1m; t5s at its baseline's 21 of 22). The haiku arms did under a high-effort reviewer (hk, t5h).
- F4 depends on F3: with the reviewer as routed at 6196b8b, the same lower effort lost one run in three (efm). It stays open until the reviewer rule has landed.
- F5. Supported by the reviewer rows. Harness commit a90b88f8 starts read-only tools without plan mode. It stays open: no scout run measured the smallest class.
- F6. `failedTests` was empty in all 9 failed checks of the window and in both gate failures of these runs. Arithmetic puts the extra search at about $0.45 a window, at most $0.84.

### state on 261228
- The decisions and tasks were written against develop at 9f650a5 (0.29.0, ARCH r66). The findings keep their line numbers of 6196b8b; the tasks name today's places.
- ARCH r39 made the tool's own setting the default of a delegated session, with `agents-models` naming the tools routed by difficulty or with one model. F2, F3 and F4 concern those tools.
- No run measured the tool's own setting as that default. The nearest figures are the fix units: $0.47 to $2.05 on the tool's own setting against $0.31 to $0.33 on the task's route.
- ARCH r57 lets the owner set a reviewer's effort (`agents-efforts`, `--reviewer-effort`). The setting changes the effort alone: by difficulty and with a list whose efforts reach max, reviewer effort high gives a sonnet@medium worker the smallest class at high and an opus@medium worker the balanced class.
- F3 still holds on develop for tools routed by difficulty: a sonnet@medium worker gets the smallest class at max and an opus@medium worker the balanced class at max (read from the router with a four-class list per tool whose efforts reach max, no model call).
- F6 was fixed on 261228 by T649, planned apart from this review: a failed `node --test` run names its failed tests.
- F1 and F2 are unchanged on develop: reviewers alone open at the 5-minute lifetime, and a review fix task is written with `run:-`, no route.

### rejected
- Closing a unit in one call instead of two: +1.4% on the first unit (clb), no saving.
- The smallest class as implementer by default: out on T135 as planned (hk) and on T115 (t5h).
- The smallest class held where the task document fixes the data shape and the rule (hkS by probe, x0h first commits). That is a property of the document, and hkS shows its limit.
- A max-effort reviewer and a smaller reviewer at max, by the efR, efm and stand-alone rows.
- Rejected after reading published measurements, no run here: output-compressing proxies (−9% to +8% of total cost), terse-answer prompts (+0.06%), code graphs, prompt compression, model routers.

### not measured
- Scout difficulty tiers. Nine questions with 41 keyed facts over the baseline tree, six arms and the scoring were fixed in advance. The question set was ready too late and no run was made.
- Limiting P1 and P2 to defects the change introduced or its task requires, with older ones as notes. Evidence is the finding classes above; no loop ran with such a rule.
- Re-running the failed files alone before a gate repair is queued. 3 of 7 gate repairs in the window ($12.79) followed load or timing failures.
- Two of those three name machine load as the cause ($8.98); the third ($3.81) fixed a real lock race and three deterministic failures.
- Arithmetic only: kit CLI refusals, help lookups and a long launcher ($2.39 a window), worktree paths 30 characters shorter ($0.65), memory loaded by headless sessions (about $4), unused tool definitions ($0.6 to $0.7).
- The conversation that coordinates, the largest kind of session in the window. No controlled comparison of a coordinator conversation exists here or in what was read.
- The tool's own setting as the default of every delegated session, which came after these runs.

### outside this review
- Seen at 6196b8b and not checked again on 261228: `size-target` in src/hyper-catalog.json has a floor of 1.6875rem (27 px), where HYPER-10 asked for touch targets of at least 36 CSS px.
- Two-user server, read from code at 6196b8b and never run on such a host. The server reads and writes settings as the service user; project sessions read the project user's.
- Known: a room's Save for this project fails, because the service user cannot write in the project folder. Parked since T073.
- In no record before: a Save for all projects lands in the service user's file, which no project session reads, and the sheet shows it as saved.
- In no record before: the same split can stop Yammy in a room (the policy stamp differs), and a room starts with the server's permission mode and tool.
- Missing decision → gusta-update-ssot: which global settings file counts on a two-user server. No decision named it at 6196b8b.

### limits
- One repository and four tasks; the other projects in the window have no fixture. One to three runs per arm.
- Runs shared a loaded machine. Two gate failures passed alone 3 of 3 and are counted as noise, not as a loss.
- Seeded defects flatter small reviewers, so no reviewer below the balanced class is proposed.
- The budget written down at the start (26 loops after the baseline, 24 stand-alone reviews, 6 hours) was passed: 46 loops, 110 reviews, 6 h 23 min. Later arms were added as results came in, each written down before it ran.
- Bench Claude sessions load no user memory and no project instructions; bench Codex sessions load the fixture's AGENTS.md. Run receipts and scripts are kept outside the repository.
- Four things cannot be worked out again from the kept receipts: the Codex input tokens of the stand-alone reviews (read from the tool's session logs), the first-unit dollars of runs with more than one unit (the kept loop record holds run totals), the text of the two T115 findings (the kept record shows one fix round per arm), and the score of the t5h commit that did not land.
- The reference branches `backup/token-cost-261224/*` hold the variant and harness commits for reading only. None is merged and none is to be merged.
- `variant-c` stacks the rejected one-call close (31dd14e3) under eac528de and b109c4b9. `harness-reader-mode` and `harness-reviewer-effort` each read an unchecked `BENCH_` environment variable.
