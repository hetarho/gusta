---
gusta-kind: ideation
---
# IDEATION hyper-orchestrator
> st:ready@261222 | stage:2 | Run gusta as an always-on hyper orchestrator on a rented server and command every project from a phone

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
- [o] Name: command `gusta hyper`, concept "hyper orchestrator" ← the owner's word; `orchestrator` already names the per-project coordinator tool
- [o] The hyper orchestrator never edits a project itself ← one role per skill
- [o] Conversation structure: a lobby with the hyper orchestrator plus one room per project; the lobby picks the project and puts the request into its room, questions and choices are exchanged directly in the room, completion and waiting-question notices gather in the lobby ← owner's choice; relaying every message doubles tokens and loses content
- [x] Every message relayed through the hyper orchestrator ← doubles tokens and shortens the project's questions
- [x] Project rooms only with no model in the hyper orchestrator ← no natural-language assignment, no request across projects
- [o] Two planes: the control plane (chat, reports, project management) opens on a private network only; dev servers and prototype previews are exposed to the outside through a dedicated channel separate from the control plane ← owner's choice
- [x] gusta serves the control plane on public HTTPS with its own sign-in ← largest scope and attack surface; the server holds signed-in agent accounts and repository write access
- [o] On a usage limit, continue on the next account or tool inside the agents policy automatically and record the account used in the report ← owner's choice; work does not stop
- [x] Switch tools only, never accounts / wait for the reset ← owner chose automatic switching
- [o] Reports reach the owner without a model call: turn end, run status and the loop receipt are shown as they are ← no model calls while waiting
- [o] Existing loopback-only servers stay loopback-only and the hyper server is the single entry in front of them ← keeps the current exposure stance
- [o] The server keeps running after the terminal closes, as a user service ← SSH sessions end
- [o] Sign-ins stay with the owner; the preparation report lists the sign-ins still missing ← a sign-in needs a person
- [o] The hyper orchestrator clones a project from its Git URL and registers it ← reuses the per-machine project registry
- [o] Public previews work like the per-branch builds of a hosting service: each project branch and each prototype variant gets its own public address (three variants open three addresses) and anyone opens them without sign-in ← owner's choice
- [x] Unguessable expiring preview links / owner-only previews behind access control ← owner chose open per-branch addresses
- [o] The public channel reaches preview servers only, never the control plane ← the control plane stays private
- [o] A preview stays open until its branch or comparison is closed; a server-wide limit stops the longest-idle preview first ← server memory is limited
- [x] Wireframes for the web UI layout ← owner chose to continue in words
- [x] Share the editor's Chat view with the web page ← the phone UI differs a lot in features; the owner wants a rich UI built with libraries
- [o] The web client is a separate React app styled with Tailwind CSS and animated with Motion, free to use further UI libraries ← owner's choice
- [o] Compare three code variants of the lobby and project room on mock data before documenting the rest ← look and motion decide this UI

## shape
- flow: prepare(agent installs | owner signs in) → start(`gusta` → hyper) → phone opens web UI → request → hyper picks project → project coordinator(plan | delegate) → report(done | question | stopped) → owner(reads | answers | opens preview)
- v1: preparation check and instruction · always-on server with web chat · project registry with clone · hand-over and report collection · accounts per tool · branch previews / not: push notifications · several owners · native app · code editor or diff viewer in the web UI

## views
- -

## prototype
- -

## domains
- [o] HYPER: mode, server lifecycle, hand-over, report collection, project clone, previews
- [o] ARCH: always-on Linux server use in the support scope (ARCH-1) · accounts per tool in routing and limits (ARCH-15) · one chat per project under the hyper orchestrator and the run lock on web chat (ARCH-12, ARCH-13)

## open
- Hyper orchestrator host: which distribution and CPU architecture does the owner's server run (`/etc/os-release`, `uname -m`)
- Prototype choice among three code variants of the lobby and project room on mock data: a messenger (room list home, lobby pinned) | b briefing feed (notice cards home, rooms as sheets) | c mission control (project tile board, lobby bar)
