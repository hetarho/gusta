---
gusta-kind: task
---
# T<###> <title>
> st:todo | ssot:<ID>-<n> <ID>-<n> | base:<ID>@<rev> | dep:- | touches:- | lane:- | explore:- | run:<tool>/<model>@<effort> or -> | kind:<kind> or - | ref:- | kit:-

## goal
<one line>

## acceptance
- [ ] <verifiable check>
- [ ] <behavioral evidence and owner/stage: use existing affected checks; add a small test only for a real invariant gap; never a whole-suite pass or an E2E run>

## impl notes
- <schema/contract/library decided at gusta-create-task, with reason>

## result
- outcome: <what works now>
- at: <git commit SHA the checks ran on, or ->
- verified: <the checks that actually ran>
- limits: <what is still open, or ->
