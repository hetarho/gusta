---
gusta-kind: ideation
---
# IDEATION chat-session-agents
> st:open@261222 | stage:0 | Make one visible chat one coordinator session, lock it while Yammy works in the background, apply settings the user asks for, and write `agents` as a natural-language policy across GUSTA.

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
- [?] Who turns the policy text into the concrete tool and model for sessions the CLI launches (today routing is deterministic in the CLI with no model call)
- [?] Where a tool's usage percentage comes from: provider-limits records only limit events, not percentages
- [?] What happens to ARCH-9, ARCH-10 and the todo tasks T013 and T014 from chat-setup-ux, planned the same day around a click-ordered agents sheet
- [?] How a finished background Yammy run reaches the same session

## shape
- flow: message or /gusta-yammy → same native session → (Yammy keeps working → composer locked · progress · stop) → run ends → result joins the same session → next message continues with full context
- v1: one session for every Chat turn, Yammy background lock with stop, user-requested setting changes, natural-language agents with a default used by loop, work, scouts, variants, probes and Yammy / not: running a command from model output, a general settings editor, changing reviewer independence

## views
- -

## prototype
- -

## domains
- [o] ARCH: Chat session unity, Yammy background lock and controls, user-requested setting changes, natural-language agents policy (revises ARCH-9 and ARCH-10 as decided)

## open
- Who interprets the agents policy for CLI-launched sessions?
- Tools that do not report a usage percentage: how does the 90% rule apply?
- ARCH-9, ARCH-10, T013 and T014 from chat-setup-ux: absorb, finish first, or stop?
- A finished background Yammy run: summary card without a model call, or the coordinator reports in the session?
