---
gusta-kind: ideation
---
# IDEATION two-yammy-runs
> st:converted@261230 | stage:3 | The owner starts a second Yammy run with another focus while the first one works

## vision
Request of the owner (261230): a project has one working Yammy run at a time, so another topic waits for up to `yammy-hours`. Allow two, only for runs the owner starts, each with a focus of its own.

## explored
- [o] Up to two working runs in a project, and only by the owner's start ← the owner chose it over a queue and over leaving it as it is
- [o] The second run needs a focus that differs from the first one ← the owner chose it: two runs that read the same product pick the same thing
- [x] One run and a reserved next focus ← not chosen by the owner
- [o] A new run is told the focus and topic of the working run and of each waiting proposal, so it proposes something else
- [o] A run at the interval stays as it is: left out while any run works or a proposal waits
- [o] The CLI refuses an empty focus and one with the same words. Whether two focuses mean the same is left to the planning agent, which knows both

## shape
- flow: one run works → the owner starts another → writes its focus → a second conversation with its own deadline, band and Stop
- v1: two runs, a required focus, each told of the other / not: three or more, a setting for the number, a queue, a second run at the interval

## views
- [o] b-one-sheet: one button with the number of working runs; its sheet lists them and starts another → two-yammy-runs/b-one-sheet.html
- [x] a-run-buttons: a button for each working run beside Yammy now ← not chosen by the owner; a narrow line cuts the focus and the tabs lead to the runs already

## prototype
- -

## domains
- [o] ARCH: the number of working runs, the required focus and what a run knows of the others →ARCH
- [o] WEB: the button above the input box and its sheet with one and two working runs →WEB

## open
- -
