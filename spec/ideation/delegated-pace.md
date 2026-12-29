---
gusta-kind: ideation
---
# IDEATION delegated-pace
> st:open@261229 | stage:0 | One pure score chooses the tool of every agent session: performance for the work times the room left

## vision
Quota left unused at a reset is lost, and the order of the `agents` policy ignores it. ARCH-52 moves only the orchestrator of an automatic conversation. On 261229 agy stood at 12% used with its reset in 3 days and codex at 66% with its reset in 6 days, and reviews still went to codex. The owner wants one quantitative rule for every agent session, the orchestrator included. Target: an owner with several signed-in tools.

## explored
- [o] One rule for all roles: orchestrator, loop units, workers, reviewers, scouts, comparisons ← the owner asked for the same rule everywhere on 261229
- [o] A tool account with less than n% a day left until its reset is taken out first ← owner's rule
- [o] The others are ordered by a score: the performance of the model for the kind of work, with the room left as a coefficient ← owner's rule
- [o] The score is a pure function of stored figures, and no model judges it ← owner's rule
- [x] Only reviews and scouts move, or the pace rule of ARCH-52 is copied as it is ← the owner asked for a score over all roles
- [x] A fixed switch rule of 60% for now ← the owner chose to plan the extension alone
- [?] How strong the room counts: 0.85 to 1.15 (recommended, performance first) or 0.6 to 1.2 (usage first)

## shape
- flow: a session is dispatched → pins of the owner, sign-in, limits and the switch rule as today → accounts under n% a day drop out → each tool offers its model of the class the work needs → score → the highest runs, a tie follows the policy order
- score = F x R x I x K, computed per tool and account
- F, performance 0 to 100 for the kind of work: the weighted mean of the figures in the strengths table (ARCH-45). A rank counts 100 - 2 x (rank - 1), never under 0. A Terminal-Bench value counts as its share of the best one. A missing figure leaves its weight out
- F weights, a first proposal: implement = Terminal-Bench 50, agent_task_outcome 30, agent_tool_efficiency 20 · screen = webdev 50, Terminal-Bench 30, agent_task_outcome 20 · review = Terminal-Bench 40, agent 40, agent_steerability 20 · scout = agent_tool_efficiency 50, agent 50 · orchestrator = agent_steerability 50, agent 30, agent_tool_efficiency 20
- R, room: grows in a straight line from its low end at 7% a day to its high end at 21% a day and stays there. Even use of a week is 14.3% a day
- I, independence: 0.8 when a reviewer runs on the tool or on a model of the maker of the author, else 1
- K, keeping: 1.1 for the tool a conversation runs on, so that it does not change with every read, else 1
- recommended, not confirmed: n = 7, a setting. An account with a five-hour share of 90% or more, or with less than 3% left in all, drops out too
- recommended, not confirmed: when every account drops out, the one with the highest pace runs. The rule never stops work
- recommended, not confirmed: an account without a pace counts as even use. A model without figures takes the lowest F of its class
- recommended, not confirmed: the class still comes from the task `run:` or the difficulty, and the score chooses the tool. A `run:` names a class and an effort, and its tool gets no advantage. The largest class runs only where the work asks for it
- recommended, not confirmed: a model that an owner named still wins. A coordinator's preference multiplies the score by 1.1
- recommended, not confirmed: an orchestrator is scored by its picked model, else by the largest class of its tool, and keeps running at its own setting
- recommended, not confirmed: a group of models with its own window (agy with models of other makers) uses the pace of that window
- recommended, not confirmed: a comparison is scored at its first session alone. A running session or turn is never moved
- recommended, not confirmed: the result and the briefing show the score of each tool with F, R, I and K, and why a tool dropped out
- measured 261229 with claude2 at 12.8% a day, agy at 28.2% and codex out at 5.4%, performance first: implement claude/opus 93.4, agy/gemini-4-neon 90.1 · review of claude work agy 101.8, claude 74.6 · orchestrator claude 97.5, agy 68.1. Implementation goes to agy once claude is under 11.2% a day
- the same with usage first: implement agy 94.0, claude 81.4 · review agy 106.2, claude 65.0 · orchestrator claude 85.0, agy 71.0. Implementation goes to agy once claude is under 15.8% a day
- not in v1: figures learned from this project's own reviews and checks

## views
- -

## prototype
- -

## domains
- [o] ARCH: ARCH-52 becomes the one rule of all roles. ARCH-15 and ARCH-16 lose the policy order as the first choice and the line that the pace never orders tools. ARCH-45 loses the line that the strengths change no route

## open
- How strong does the room count against performance: performance first (0.85 to 1.15) or usage first (0.6 to 1.2)?
- A renewed table changes routes at once, where it was advice before. Recommended: the renewal keeps its checks, and the entry written by a session never enters the score, only the collected figures do
