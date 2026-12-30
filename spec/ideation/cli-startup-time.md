---
gusta-kind: ideation
---
# IDEATION cli-startup-time
> st:open@261230 | stage:1 | Cut the start time of every `gusta` command without changing any output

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

## explored
- [o] Split the import boundaries first: `verificationTiers` out of `src/vibe-brief.mjs`, and the push record (`PUSH_REPORT`, `recordPush`) out of `src/web-workspaces.mjs` ← the first edge alone brings 77 of the 98 modules of lint, and the second brings 50 of the 96 of brief
- [o] A small test counts or names the modules that lint and brief may load ← the graph grew unseen
- [?] Compile cache switched on in `bin/gusta.mjs` ← on the baseline it saves about 26 ms on lint and 23 ms on brief, more than their spread, and nothing measurable on status, format and loop. Measure again after the split and keep it only if it still saves more than the spread
- [x] A bundler or a new npm dependency ← excluded by the request
- [x] Speeding up `vibe loop --dry-run` through module loading ← loading is 5% of it
- [x] Skills or tools of pstack in the product ← it is a set of agent skills, not a start-up tool. Only its measuring checklist was used: name the limiter, alternate the sides, compare outputs

## shape
- flow: baseline → import split + guard test → measure → compile cache on top → measure → keep or drop the cache → table of before and after
- v1: one branch with the split, the guard test, the cache only if it wins, and the measurements / not: landing, Git and network time, screens
- cache, if kept: skipped silently where `module.enableCompileCache` is missing (added in Node 22.8.0, absent in 20) and where the folder cannot be used
- cache, if kept: one folder per OS user, never the shared temporary folder. Used only when it is a real folder, not a symlink, owned by this user and writable by nobody else
- cache, if kept: Windows with Node 24.0-24.14 stays without it ← another CLI reported a start-up hang there (openclaw/openclaw#89799)
- cache, if kept: old versions are bounded. One filled cache of a command is 0.1-0.8 MB
- proof: same output and exit code before and after for each command. The output of `vibe loop --dry-run` changes at every run, so its changing fields are masked before comparing
- limit: the whole run uses at most 15% of the weekly quota (claude2 read 32% at the start)

## domains
- [?] ARCH: whether the compile cache and its folder rules become a decision, only if the cache is kept

## open
- Does the cache still save more than the spread after the split?
