# T<###> <title>
> st:todo | ssot:<ID>-<n> <ID>-<n> | base:<ID>@<rev> | dep:- | touches:- | lane:- | explore:- | run:<tool>/<model>@<effort> or -> | ref:- | kit:-

## goal
<one line>

## acceptance
- [ ] <verifiable check>
- [ ] <behavioral evidence and owner/stage: use existing affected checks; add a small test only for a real invariant gap; hand off integration-stage agent AC truthfully, with its owner (unit|runner|host|human — whoever can really execute it) and chosen E2E replacement scope>

## impl notes
- <schema/contract/library decided at gusta-create-task, with reason>

## result
- outcome: <what works now>
- at: <git commit SHA the checks ran on, or ->
- verified: <the checks that actually ran>
- limits: <what is still open, or ->
- agent-acceptance: <AC scenario/steps/expected/observed/evidence/status and replaced E2E scope, or not applicable; integration-stage not-run names its owner and reason>
