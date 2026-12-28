---
gusta-kind: ideation
---
# IDEATION agent-strengths
> st:converted@261228 | stage:3 | The orchestrator assigns work by the current usage, reset times and strengths of the models of Claude, Codex and agy, the same on every platform, and the strengths are renewed weekly.

## vision
A coordinator can list tools, models and usage with `gusta agents`, but nothing tells it what a model is good at, and agy always shows its usage as unknown. So agy serves only as the fallback of the other two, and nobody assigns by strength.
Owner requirements, kept as said:
- The orchestrator receives the current usage of the agents, their reset dates and the strengths and weaknesses of each model, and assigns the work well.
- It works the same on whichever platform GUSTA runs.
- Review the supported products only (Codex, Claude, agy) closely and write down what each does well.
- If possible, collect the data of well-known agent ranking sites periodically, for example once a week, hand it to the default CLI agent and renew the strengths of each model.
- Never "this work must run on this model": agy is at its limit right now, and planning must still be possible without it.

## explored
- [o] A strength is advice. The coordinator names a preferred tool or model and the CLI passes over one that is at its limit, signed out or not allowed ← owner: a fixed assignment stops the work when a tool is full
- [x] A setting that fixes a tool per kind of work ← owner: planning would stop while agy is full
- [o] One machine-wide table and one CLI command give usage, reset times and strengths to every coordinator: terminal, Chat, Hyper lobby and rooms, and a session that called a skill ← owner: the same on every platform
- [o] agy's usage is read with `agy usage --output-format json`, which calls no model. A session counts the windows of the model group it runs ← measured 261228: Gemini 5-hour window 0% left while GUSTA said unknown; changes ARCH-16, which keeps whole-tool windows only
- [o] The table ships with the package, so a machine works without any renewal
- [o] The renewal collects by plain requests, then one short session of the default agent writes the table. The CLI checks its form. A failed renewal keeps the table before it ← owner: hand the collected data to the default CLI agent
- [x] Scraping arena.ai pages ← its terms forbid automated access; the same boards are a CC BY 4.0 dataset on Hugging Face
- [x] BenchLM and SWE-bench data as a source ← non-commercial licenses
- [o] The coordinator chooses the model by strength too, also at the tool's own setting. A tool whose model the owner named keeps that model ← owner 261228: otherwise the strengths of single models would not be used
- [o] The renewal runs by itself once a week and its result counts at once. A setting turns it off ← owner 261228: the strengths are advice, so a wrong line stops nothing
- [x] Artificial Analysis through its free API in v1 ← needs a key of the owner and a visible credit

## shape
- flow: coordinator starts → reads usage, reset times and strengths by one command → names a preference for a piece of work → CLI runs the preferred one, else the next suitable one → the answer names what ran and why it differs
- flow: once a week → collect rankings → one short session writes strengths → form check → table replaced (failed: kept)
- v1: the strengths table for the models of the three tools, agy usage, a preference that never blocks, one text for all platforms, the weekly renewal / not: other tools or API models, a new screen, a fixed tool per kind of work, a central publication of the table
- first table, from Arena (261223), Terminal-Bench 4.1 (261227) and Artificial Analysis (261228), mostly at the highest efforts:
  - Claude Fable 5.2: agent work, coding and tool use 1st / highest cost and slowest → hardest design and cross-module work
  - Claude Opus 5.6: Terminal-Bench 70, web screens 2nd, coding 2nd, fast at high effort → main implementation and screens
  - Claude Sonnet 5.6: tool use 2nd, follows directions 3rd, Terminal-Bench 69 → coordination, implementation, review
  - Claude Haiku 5.5: reads code economically / Terminal-Bench 40 → search and summaries
  - GPT-6.3 Astra: web screens, text, vision and documents 1st, good value at medium effort / reads more than Claude for the same work → screens, image and document input, implementation, independent review
  - GPT-6.2 Sol: Terminal-Bench 62 at a low cost and fast / documents 48th, states wrong facts often → well-scoped implementation
  - GPT-6.1 Terra: runs builds and tests well at a very low cost / weak documents → tests and mechanical edits
  - GPT-6 Luna: fastest and cheapest / Terminal-Bench 15 → log and text summaries only
  - Gemini Helium: presentations 1st, documents 5th, few invented facts (18%) / more of them at low effort → research, plan review, second opinion
  - Gemini 4 Neon: agent work 6th, documents 15th → planning drafts, implementation when the others are full
  - Gemini 4 Carbon: text 2nd, Terminal-Bench 65 / slow, documents 46th → hard questions when the others are full
  - Gemini 4 Hydrogen: fewest invented facts (8%) → fact checks and simple research
  - Images: Codex and agy generate them. GPT-Image stands above Nano Banana

## views
- -

## prototype
- -

## domains
- [o] ARCH: a preference that never blocks, a model by strength, usage windows of a model group, the briefing, the table and its weekly renewal →ARCH
- [x] HYPER: a rule of its own for the lobby and the rooms ← ARCH-45 gives every platform the same briefing

## open
- -
