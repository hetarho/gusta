---
gusta-kind: settings
---
# SETTINGS
> Show or change settings with /gusta config (`vibe settings`). Decide unset (?) keys with /gusta init. Missing keys inherit global settings, then package defaults.

- land: develop  # branch finished work lands on (gusta-start session end, gusta-self-improve-remote, work groups); current = stay on the branch the work was done on
- version: auto  # auto = when vibe push or vibe deploy moves the release branch (deploy, else land) it adds a commit raising the root package.json version: minor when a SSOT decision is new, else patch; a version a person changed stands (the only way to a major); never with land-via pr; off = the CLI never touches the version
- agent-block: true  # true = gusta keeps its managed block (between the gusta:begin/gusta:end comments) in this project's CLAUDE.md/AGENTS.md — run gusta agent-block after setting it; false = it never writes those files (gusta agent-block --remove deletes an existing block)
- auto-call: true  # with agent-block true: true = the managed block tells a conversation to invoke the gusta skill first for a request that changes the project, never for a question; false = GUSTA skills are opt-in, used only when the message names gusta (/gusta) — run gusta agent-block after changing it
- agents: claude,codex,agy  # AI tools gusta runs and recommends for tasks (gusta agents lists their models), comma-separated in fallback order; a tool at its usage limit falls back only within this list
- coord: gusta-coord  # coordination branch: an orphan branch holding SESSIONS.md alone (running sessions and their claims, inbox, log, finished tasks not landed yet); the CLI reads and writes it with Git plumbing — never check it out, merge it or use it for code
- push: true  # true = push land to the remote once at session end or loop stop (every push runs remote CI)
- deploy: main  # branch the deploy command (vibe deploy, '배포해줘') fast-forwards to land; - = land is the release branch
- agents-models: claude:difficulty,codex:difficulty  # what each tool runs in delegated sessions (loop units, work workers and reviewers, scouts, variants): - or a tool not named = the own setting of the tool (a session takes the model and the effort of a preference or of its task run: on the tool these name, and none otherwise), <tool>:difficulty = the task run: or the difficulty of the work, <tool>:<model> = that model in place of the one of a task run:; an explicit --model or --effort wins
