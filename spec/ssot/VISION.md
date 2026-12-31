---
gusta-kind: ssot
gusta-parent: none
gusta-first: [1, 2, 3]
---
# VISION Product purpose
> r2 | Who this product serves, what it does and what must survive every trade-off.

## decisions
- VISION-1 [o] Product engineers need a way to keep decisions, implementation and evidence aligned across AI sessions.
- VISION-2 [o] Turn intent into a written spec and verifiable tasks. Let agents implement and review options that the owner can compare.
- VISION-3 [o] The owner chooses which proposals to adopt. Keep alternatives isolated and show the evidence and limits of each one.
  - Exception: in a project that the owner left whole to agents →=ARCH-59, an orchestrator chooses in the owner's place up to the first deployment. The owner then judges the product.

## chg
- r2 261231 VISION-3✎ The owner chooses every proposal → except in a project left whole to agents, up to its first deployment.
- r1 261221 Record the existing product purpose from README.md and CLAUDE.md.
