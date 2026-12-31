---
gusta-kind: ssot
gusta-parent: VISION
gusta-first: [1, 2]
---
# EVAL Engineering judgement
> r3 | Compare the speed and judgement of a conversation and the quality of the work it sets in motion.

## decisions
- EVAL-1 [o] The owner can compare ways of assigning work on the same request, including giving it directly to a strong model at high effort. Judge each by the result for the owner and the cost of the next change.
  - A useful design meets stated needs, preserves existing commitments and accounts for likely changes. Credit a simpler solution when it suffices. No framework, architecture, database, optimization or refactor earns points by its presence.
  - Test both what the owner wants and what already exists. Vary one while keeping the other fixed. Include an ordinary change to sound code and a product that stays small.
- EVAL-2 [o] The coordinator facing the owner should respond quickly, recognize a reason to investigate and make the recommendation. It need not be the strongest model. Test this division of work independently of the model that implements the change.
  - With the request, known constraints and a short account of the project, the coordinator can proceed, ask for a missing fact that changes the choice, or refer a concrete suspicion and a bounded question. A routine request needs no deep review.
  - A sign of structural trouble is enough to refer. A strong reader checks the current spec, code and relevant history. It names the evidence, alternatives including keeping the structure, trade-offs, uncertainty and when to reconsider. It can rule out the suspected problem.
  - The coordinator weighs the evidence against the request. It can narrow or reject advice, state what remains unknown or recommend a larger change for the owner's choice →~VISION-3. Neither referral nor recommendation authorizes a refactor.
  - Test missed referrals, unnecessary referrals and unjustified conclusions separately. Include convincing advice that conflicts with the evidence and a review that fails to return. A missing review never counts as confirmation.
- EVAL-3 [o] Compare direct high-effort Astra and the current GUSTA workflow first. Keep the model and effort doing the same work fixed wherever possible. Identify a replay of selected instructions separately from an actual workflow run.
  - Compare a faster coordinator candidate and a strong reference on the same cases, with the same expert, worker, facts and review policy. Give both the same recorded review in a separate test of judgement after referral.
  - Measure the time from the request to the first useful response, to a recommendation and to completed work separately. A greeting or progress notice alone does not count. A session's elapsed time cannot substitute for time to first response.
  - To test engineering aids, compare better context alone, then add risk-specific checks, a code index, and both to that same context. Compare reuse against naming conventions and ordinary search. An index must match the tested tree.
  - Check observable risks such as lost writes, query growth, avoidable rendering work or a stale response undoing a later action. Credit evidence for the risk, including why it does not apply.
- EVAL-4 [o] Freeze the request, starting files, permitted clarification answers, hidden follow-up, grading rules, model settings and bounds before a comparison. Separate an answer the owner could give from facts the agents should find themselves.
  - Only the checklist conditions show the agent risk prompts. Keep grading probes, answer keys and future requests out of all working copies and agent inputs until the relevant stage. Never reveal a grading probe or key to a participant.
  - A clarification can supply only a frozen owner fact. Release the follow-up as the next request after preserving the first result. These requests define the permitted scope of the changes.
  - Use independent checks of behavior and a blinded assessment for judgement. Do not grade by an agent's own tests or agreement with a preferred implementation.
  - Start each trial clean. Give the next request to a fresh session on that trial's own result with its current spec. Check the old behavior again. Measure additional work, regressions, duplicate responsibilities, unjustified complexity and disagreements between decisions and code.
  - Rotate order across repetitions. Report outcomes per case, sample counts, variation, owner interventions, elapsed time and available usage for every role. Keep failed, incomplete, unavailable and unmeasured results visible. Missing cost is unknown.
- EVAL-5 [o] Recommend the quickest coordinator among those that meet the predeclared judgement and correctness requirements. Report unresolved trade-offs when the evidence cannot distinguish them.
  - Reject a speed gain that loses an essential requirement, conceals a missed serious risk or recommends an unsupported major change. Keep the costs of waiting for experts and of incorrect referrals visible.
  - Propose a workflow change only for a repeatable improvement against its control. Preserve limitations, conflicting results and the option to keep current behavior. Recheck an aid on new cases or model changes before treating its benefit as general.
- EVAL-6 [o] Evaluation is a maintainer activity on isolated, synthetic projects. Ordinary conversations, implementation checks and CI never start live evaluation runs. A live run has an explicit scope and a limit on calls and time.
  - Respect configured tools, accounts and limits →~ARCH-15. Record the actual model and effort or mark them unknown. Never silently substitute a different combination. Do not publish trial work or identify an external project in a report.
  - On the owner's explicit request a study may also use copies of public projects, each fixed at one commit and kept outside every working project. Its report names them by their kind alone, and the copies are removed at the end. ← a synthetic project alone does not show how a session finds its way in a large one
  - Evaluation changes no production routing, owner settings, approval rights, project decisions or installed skills. The score of an automatic conversation →~ARCH-52 is distinct from the model it actually runs.

## flow
- Comparison: fixed cases → initial response → optional clarification or expert evidence → recommendation → first change → fresh follow-up → independent assessment → comparison with limits

## chg
- r3 261231 EVAL-6✎ Synthetic projects only → also copies of public projects on the owner's explicit request.
- r2 261231 EVAL-4✎ Ambiguous ban on checks → allow the intervention's risk prompts while withholding grading probes and staging the owner's answers and follow-up.
- r1 261231 EVAL-1+ EVAL-2+ EVAL-3+ EVAL-4+ EVAL-5+ EVAL-6+ Define a comparison of engineering judgement, delegation, speed and later changes.
