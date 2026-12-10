# ARCH Architecture
> r1 | Architecture

## decisions
- ARCH-1 [o] runtime: node
- ARCH-2 [o] Verification runs in three tiers.
  - task, before done: `node --version`.
  - batch, before code push: `node --version`.
  - CI, after push: GitHub Actions.

## chg
- r1 261019 initial
