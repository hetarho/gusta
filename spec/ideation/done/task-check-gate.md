---
gusta-kind: ideation
---
# IDEATION task-check-gate
> st:converted@261228 | stage:3 | A task whose own check failed does not reach the integration branch unseen

## vision
The integration branch gathers the work of concurrent sessions so the full check runs once, at the closing. That is fast only when each task arrives with its affected tests passing. Today the host runs nothing but the declared task command (spec lint) itself. The affected tests are chosen, run and judged by the worker. The host records each run of `vibe check --tier task` with its result and uses the record for timing alone. A task whose last test run failed is closed and merged when the worker judges the failure as older than the task or as caused by the environment, and nobody checks that judgement. A wrong judgement shows at the closing, where the repair costs more time and tokens than at the task.

Observed: a fix task was closed and merged after two failed runs of its affected tests, on the worker's word that the failures came from the environment.

## explored
- [o] At the done of a task the host reads the last run of each recorded task check. A command whose last run failed is run again by the host on the commit before the task ← one test run and no model, and only when a run failed
- [o] A failure the task added keeps the task out of the integration branch. The unit gets one turn to repair it, then the task is parked ← the owner: a failing test is repaired, by the code or by the test
- [o] A failure the commit before shows too lets the task pass, and the host creates one repair task for it ← the owner chose it over a record alone and over repair inside the unrelated task
- [o] A task that changes code and records no check besides the declared task command gets a line in the report and is merged ← which files count as code differs by project, so no block
- [x] A failed last run always keeps the task out ← a test that already fails on land stops every task that runs it
- [x] The host only names the failed run in the report and at the closing ← the wrong judgement is still found only at the closing
- [x] Work is pushed to land and land itself is checked later ← land is where deploy and new sessions start, and a moving branch has no fixed commit to check

## shape
- flow: unit ends a task → host reads the recorded task checks → last run of a command failed → compare with the commit before the task → added(repair turn, then parked) | older(merge, one repair task)
- v1: the loop's units and the workers of a work group / not: the full check of the closing, the reviewer, CI

## domains
- [o] ARCH: what the host does with a task's own checks and what may be merged into the integration branch →ARCH

## open
- -
