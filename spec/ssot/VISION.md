---
gusta-kind: ssot
gusta-parent: none
gusta-first: [1, 2, 3]
---
# VISION Product purpose
> r3 | Who this product serves, what it does and what must survive every trade-off.

## decisions
- VISION-1 [o] Product engineers need a way to keep decisions, implementation and evidence aligned across AI sessions.
- VISION-2 [o] Turn intent into a written spec and verifiable tasks. Let agents implement and review options that the owner can compare.
- VISION-3 [o] The owner chooses which proposals to adopt. Keep alternatives isolated and show the evidence and limits of each one.
  - Exception: in an omakase project →=ARCH-59 the owner approves the proposal of what to build. From then on an orchestrator chooses in the owner's place up to the deployment, and the owner judges the product.

## chg
- r3 261231 VISION-3✎ An orchestrator chose from the start of an omakase project → only after the owner approved what to build.
- r2 261231 VISION-3✎ The owner chooses every proposal → except in a project left whole to agents, up to its first deployment.
- r1 261221 Record the existing product purpose from README.md and CLAUDE.md.
