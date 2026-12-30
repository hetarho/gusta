---
gusta-kind: ideation
---
# IDEATION cli-startup-time
> st:converted@261230 | stage:1 | Cut the start time of every `gusta` command without changing any output

## vision
- Sessions, loop units and hooks start a new `gusta` process for each `vibe` and `lint` call, so a small saving per call repeats in all work.
- Output, exit codes and behavior stay as they are. No new npm dependency and no bundler.
- Baseline at 4ad59f34b, Node 24.24.0, 8 cores, 15 interleaved rounds, medians in ms (interquartile range of the whole time). Loading = importing the same modules alone, less an empty Node process (25.5). Warm = the whole time with `NODE_COMPILE_CACHE` on a filled folder, cold = on an empty one.

| command | modules | whole | loading | Git (network part) | cold | warm |
|---|---|---|---|---|---|---|
| `lint` | 100 | 255.5 (248-262) | 105 | 0 | 265.0 | 228.4 |
| `vibe brief T894 --summary` | 99 | 236.8 (231-244) | 111 | 20 (0) | 251.2 | 218.0 |
| `vibe status --section summary` | 99 | 873.3 (829-899) | 111 | 565 (454) | 844.7 | 841.2 |
| `vibe format --section ideation` | 12 | 59.0 (57-62) | 15 | 2 (0) | 59.9 | 57.2 |
| `vibe loop --dry-run` | 128 | 2534.4 (2476-2635) | 137 | 792 (645) | 2537.5 | 2475.5 |

- Result of the split (commit "Load only what lint and brief need"), same machine, 15 rounds alternating with the baseline, medians in ms (interquartile range):

| command | modules before → after | before | after | after, filled cache |
|---|---|---|---|---|
| `lint` | 100 → 26 | 251.5 (241-255) | 183.4 (180-189) | 180.1 (177-182) |
| `vibe brief T894 --summary` | 99 → 53 | 228.6 (227-235) | 178.3 (175-180) | 170.7 (167-176) |
| `vibe format --section ideation` | 12 → 12 | 58.2 (55-59) | 56.2 (55-57) | 54.9 (53-57) |
| `vibe status --section summary` | 99 → 88 | 789.1 (761-819) | 775.8 (758-795) | not measured |
| `vibe loop --dry-run` | 128 → 118 | 2417.5 (2402-2487) | 2436.0 (2370-2507) | not measured |

- lint is 27% and brief 22% faster. The other three show no measurable difference.

## explored
- [o] The owner adopted the branch as built on 261230 → T912, `sketch/cli-startup-time` ← no decision changes, so no SSOT is written
- [o] Split the import boundaries first: `verificationTiers` out of `src/vibe-brief.mjs`, and the push record (`PUSH_REPORT`, `recordPush`) out of `src/web-workspaces.mjs` ← the first edge alone brings 77 of the 98 modules of lint, and the second brings 50 of the 96 of brief
- [o] A small test counts or names the modules that lint and brief may load ← the graph grew unseen
- [x] Compile cache switched on in `bin/gusta.mjs` ← after the split it saves 1.8% on lint and 4.3% on brief, below the 10% set for it before measuring. That does not pay for the folder rights, the cleaning and the version exceptions
- [x] A bundler or a new npm dependency ← excluded by the request
- [x] Speeding up `vibe loop --dry-run` through module loading ← loading is 5% of it
- [x] Skills or tools of pstack in the product ← it is a set of agent skills, not a start-up tool. Only its measuring checklist was used: name the limiter, alternate the sides, compare outputs

## shape
- flow: baseline → import split + guard test → measure → table of before and after
- v1: one branch with the split, the guard test and the measurements / not: compile cache, landing, Git and network time, screens
- proof: same output and exit code before and after for each command. The output of `vibe loop --dry-run` changes at every run, so its changing fields are masked before comparing
- limit: the whole run uses at most 15% of the weekly quota (claude2 read 32% at the start)

## domains
- [o] ARCH: the core records a push without loading a module of the screen, which ARCH-43 already asks →ARCH

## open
- -
