---
gusta-kind: ideation
---
# IDEATION hyper-orchestrator
> st:open@261222 | stage:0 | Run gusta as an always-on hyper orchestrator on a rented server and command every project from a phone

## vision
The owner works away from the desk. One rented Linux server holds every project clone and the signed-in agent tools.
The owner sends a request from a phone. The server hands it to that project's coordinator. The result comes back as a report, a chat and a viewable build.
The owner's time goes to judging results, not to sitting at a terminal.

## explored
- [o] The hyper orchestrator picks a project and hands the request to that project's coordinator, as if the request were typed in that project's directory ← owner's stated flow; the project's routing, delegation and sub-sessions stay unchanged
- [o] The project coordinator reports back to the hyper orchestrator when it finishes; the owner reads reports and chats in a web UI on a phone ← owner's stated flow
- [o] The agent tools are signed in beforehand, possibly several accounts per tool, and the server uses any of them ← owner's stated flow
- [o] Per-branch prototype builds are viewable remotely ← owner's stated flow
- [o] Preparation: the owner installs one agent CLI on the server and tells it to prepare the mode; the agent installs the runtime and the other agent CLIs, then reports completion ← owner's stated flow
- [o] Start: run `gusta` in the folder that holds the clones and choose the mode ← owner's stated flow
- [?] Name: command `gusta hyper`, concept "hyper orchestrator" (recommended ← the owner's word; `orchestrator` already names the per-project coordinator tool)
- [?] The hyper orchestrator never edits a project itself (recommended ← one role per skill)
- [?] Reports reach the owner without a model call: turn end, run status and the loop receipt are shown as they are (recommended ← no model calls while waiting)
- [?] Existing loopback-only servers stay loopback-only and the hyper server is the single entry in front of them (recommended ← keeps the current exposure stance)
- [?] The server keeps running after the terminal closes, as a user service (recommended ← SSH sessions end)
- [?] Branch previews start on request and stop when idle (recommended ← server memory is limited; alt: always running | sketch and A/B servers only)
- [?] Sign-ins stay with the owner; the preparation report lists the sign-ins still missing (recommended ← a sign-in needs a person)
- [?] The hyper orchestrator clones a project from its Git URL and registers it (recommended ← reuses the per-machine project registry)

## shape
- flow: prepare(agent installs | owner signs in) → start(`gusta` → hyper) → phone opens web UI → request → hyper picks project → project coordinator(plan | delegate) → report(done | question | stopped) → owner(reads | answers | opens preview)
- v1: preparation check and instruction · always-on server with web chat · project registry with clone · hand-over and report collection · accounts per tool · branch previews / not: push notifications · several owners · native app · code editor or diff viewer in the web UI

## views
- -

## prototype
- -

## domains
- [?] HYPER: mode, server lifecycle, hand-over, report collection, project clone, previews
- [?] ARCH: always-on Linux server use in the support scope (ARCH-1) · accounts per tool in routing and limits (ARCH-15) · one chat per project under the hyper orchestrator and the run lock on web chat (ARCH-12, ARCH-13)

## open
- Conversation structure: lobby plus one room per project (recommended) | every message relayed through the hyper orchestrator | project rooms only with no model in the hyper orchestrator
- How the phone reaches the server: private network only (recommended) | external tunnel with access control | public HTTPS with gusta's own sign-in
- On a usage limit: switch to the next account or tool inside the policy automatically (recommended) | switch tools only, never accounts | wait for the reset
