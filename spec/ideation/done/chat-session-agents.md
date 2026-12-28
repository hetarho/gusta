---
gusta-kind: ideation
---
# IDEATION chat-session-agents
> st:converted@261222 | stage:3 | Make one visible chat one coordinator session, lock it while Yammy works in the background, apply settings the user asks for, and write `agents` as a natural-language policy across GUSTA.

## vision
Chat looks like one conversation but is not one coordinator session. A `/gusta-yammy` turn runs in its own native session and is left out of the saved history, so the next turn knows nothing of it. Example: right after a Yammy report that asked to set agents and raise yammy-level, the owner wrote "change it yourself and continue" and the coordinator answered that it had no prior context. The coordinator prompt also forbids setting changes even when the owner asks for them. `agents` is a fixed comma list in fallback order, and delegated runs stop while it is unset.
Owner requirements, kept as said:
- What the user sees as one session must be one session.
- When Yammy closes the session and keeps working in the background, chat must be locked. Show that it is running and offer controls such as a button to stop or intervene.
- Setting values must change when the user commands it.
- `agents` is written in natural language with a default, for example: "The session that started the conversation is the orchestrator. It creates suitable subagents whenever needed, and mainly uses other agents once a tool's usage passes 90%." Users edit it freely instead of only ordering three tools. This is a patch to all of GUSTA.

## explored
- [o] One chat is one native coordinator session: Yammy turns resume the chat's session and are saved in history like any message ← owner: what looks like one session must be one
- [x] Keep Yammy in its own session and only add its exchange to history ← owner rejected separate sessions behind one chat
- [o] Lock the composer while a Yammy run continues after the coordinator's turn (open Yammy run or detached work run), with progress and intervention controls ← owner request
- [o] The coordinator applies setting changes the user asks for in chat, including accepting values it has just proposed, and never changes settings on its own ← owner
- [o] `agents` becomes a natural-language policy with a working default, so it is never unset and delegated runs no longer stop on it ← owner
- [o] A comma list stays a valid policy meaning "only these tools, in this order", so existing settings keep working without a migration ← smallest change for current projects
- [o] The session that saves the policy also saves its interpretation (tools to use, tools excluded, switch rule) and shows it. The CLI routes from that interpretation without a model call. A hand edit that no longer matches it makes the CLI use the default rule and warn ← constraints written in the text are kept, and waiting never calls a model
- [x] Only models read the text; the CLI uses a built-in default rule ← a constraint such as "never use agy" leaks through tasks without run: and limit fallbacks
- [x] Text plus separate structured keys ← the owner would edit two places
- [o] The 90% rule applies to tools that report a usage percentage. Other tools switch when they hit a limit, as today, and show that their percentage is unknown. Check each tool's real output in the first task ← provider-limits records only limit events today
- [x] Drop the percentage rule ← the owner asked for it
- [x] Estimate usage from local token counts ← misses usage outside GUSTA
- [o] Absorb ARCH-9 into this plan: the agents sheet edits the policy text and shows its interpretation. T013 and T014 had already shipped the click-order sheet when this was decided, so this plan reworks that code; T011 and T012 stay as built ← a click-ordered list cannot hold a natural-language policy
- [x] Finish chat-setup-ux first, then rework ← duplicate work
- [x] Stop all of chat-setup-ux ← delays answer formatting, which does not conflict
- [o] A finished background Yammy run shows a summary card without a model call (candidates, held items, Choices link); the next message sends that result to the coordinator with the request ← no quota is spent while waiting
- [x] The coordinator reports automatically when the run ends ← spends quota on every finish

## shape
- flow: message or /gusta-yammy → same native session → (Yammy keeps working → composer locked · progress · stop) → run ends → result joins the same session → next message continues with full context
- v1: one session for every Chat turn, Yammy background lock with stop, user-requested setting changes, natural-language agents with a default used by loop, work, scouts, variants, probes and Yammy / not: running a command from model output, a general settings editor, changing reviewer independence

## views
- -

## prototype
- -

## domains
- [o] ARCH: Chat session unity, Yammy background lock and controls, user-requested setting changes, natural-language agents policy (revises ARCH-9 and ARCH-10 as decided) →ARCH

## open
- -
