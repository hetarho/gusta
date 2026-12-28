---
gusta-kind: ideation
---
# IDEATION plan-amount-steps
> st:open@261228 | stage:2 | The plan of a turn follows the real state of the work and shows how much of the whole is done

## vision
The owner saw a plan at 0/4 with "Preparing" as its current step while the conversation had already reported the second step as finished and reviewed. The running task line under it ("T078 review · 2/3") was right, because the command that runs the work writes it. The step titles and the finished count are written by the coordinator's model, which did not raise the count during a turn of 43 minutes.
The owner also sees plans of five steps that take one minute, one minute, one minute, one hour and one minute. The owner wants to know how much of the whole work is done, so a count of such steps says little.

## explored
- [o] The coordinator divides the work into steps and gives them to the CLI by a command, over writing a file itself ← the owner's instruction
- [o] The CLI moves a step on from the real state of the tasks the step names; the coordinator finishes a step without tasks by the same command ← the model forgot to raise the count; the interpretation of "the CLI updates the steps" is the coordinator's and waits for the owner's word
- [o] Short work (preparing, reporting) is no step of its own: it joins a large step, so a step stands for a real share of the whole ← the owner's instruction
- [o] The bar and the number count the amount of work, over the number of large steps ← the owner wants to know how much of the whole is done; steps of one minute and of one hour must not count alike

## shape
- flow: coordinator declares large steps with their tasks → delegated commands report task state → CLI finishes a step when its tasks are integrated → the plan shows the share done
- v1: the command for the plan, steps bound to tasks, the grouping rule in the coordinator's instruction, the plan sheet and the pill / not: an estimate of time left

## views
- [o] a-amount: the bar has one part for each step as wide as the tasks it covers, the number is the share done → plan-amount-steps/a-amount.html
- [x] b-steps: large steps counted alike as 1/3, the current step shows its own tasks on a small bar ← the number stands still through a long step and tells little of the whole

## prototype
- -

## domains
- [o] ARCH: ARCH-8, steps come by a command and follow task state; "the coordinator's own plan steps stay as written" changes
- [o] WEB: WEB-28, what the plan sheet and the pill count

## open
- -
