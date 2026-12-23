---
gusta-kind: ssot
gusta-parent: ARCH
gusta-first: [1, 2, 5]
---
# HYPER Hyper orchestrator
> r3 | One always-on server commands every project from the owner's phone.

## decisions
- HYPER-1 [o] The hyper orchestrator is the CLI mode `gusta hyper`: one always-on server that serves one owner.
  - It holds many project clones under one root folder and the signed-in agent tools →=ARCH-16.
  - The owner commands it from a phone through the web client →=ARCH-17. Supported environments →=ARCH-1.
  - No second owner, no shared access and no native app.
- HYPER-2 [o] The hyper orchestrator assigns work and never does it.
  - It picks the project a request belongs to and hands the request to that project's coordinator. It never edits, commits or runs checks in a project.
  - Handing over puts the request into the project's room as the owner's message. The project then works exactly as if the owner had sent `/gusta <request>` in that project: its own routing, planning, delegation and sub-sessions apply.
  - A request that names several projects becomes one hand-over per project. A request whose project is unclear is asked back in the lobby.
  - A hand-over to a room that is mid-turn or locked by a run →=ARCH-13 is not sent. The lobby tells the owner that room's status. ← a queued message would act without the run's result
- HYPER-3 [o] The web client has a lobby and one room per project.
  - Lobby: the owner's conversation with the hyper orchestrator. It is one coordinator session →=ARCH-12, run by the tool the `orchestrator` setting and the `agents` policy choose →=ARCH-15.
  - Room: the project's Chat conversation with its coordinator →=ARCH-12. Questions, choices, approvals and Stop are exchanged in the room and never relayed through the lobby. ← relaying doubles tokens and shortens the project's questions
  - A room shows messages formatted from text →=ARCH-11, the turn's plan →=ARCH-8, questions with options, the run band and its Stop →=ARCH-13, reports and previews.
- HYPER-4 [o] Notices reach the lobby without a model call.
  - A notice is posted when a room's turn ends, a room asks the owner a question, a run ends or stops, a session changes account →=ARCH-16, a sign-in expires or a preview fails to start.
  - A notice carries the project, the status, a short summary taken from the turn's end or the run's receipt and report, and links to the room, the report and the previews.
  - The hyper orchestrator's model is called only for an owner message in the lobby. ← no quota is spent while waiting
- HYPER-5 [o] The server has two planes, control and preview, and nothing crosses between them.
  - The control plane carries the web client, the lobby, rooms, reports and project management. It listens only on the address the owner sets and defaults to loopback. GUSTA never opens it to the public internet. A private network the owner runs carries it to the phone and supplies HTTPS in front of it. The control plane accepts only the host names the owner lists.
  - A device controls the server only after pairing. The first visit from a device is refused until the owner enters a one-time code shown in the server's terminal. A code works once and expires after 10 minutes. The owner can list and revoke paired devices.
  - The preview plane is a separate listener that serves previews only. No route on it reaches the control plane, a project's files or a port that is not a registered preview.
  - Servers GUSTA binds to loopback stay loopback-only. The two listeners are the only entries in front of them.
- HYPER-6 [o] A preview is a public address, one per project branch or comparison variant.
  - Anyone with the address opens a preview without signing in.
  - A comparison's prototype variants and sketch wireframes get their addresses when they are served: three variants open three addresses. The room's Previews view lists them together and the owner states the choice in the room.
  - A branch preview starts when the owner or the project's coordinator asks for it in the room. The coordinator supplies the command that serves it. A project that cannot serve one has no branch preview and the room says so.
  - An address stays the same for its project and branch or variant while the preview is open.
  - A preview stays open until its branch or comparison is closed or the owner closes it. Past the server-wide limit of open previews, a setting that defaults to 6, the longest-idle preview is stopped first and its room is told. ← server memory is limited
  - The public channel (domain, certificate, tunnel) is the owner's. GUSTA is given the public base address and serves each preview by host name. Without a public base address previews open on the private network only.
- HYPER-7 [o] The owner adds and removes projects through the hyper orchestrator.
  - Adding by Git URL, in the lobby or the terminal, clones the repository under the root folder and registers it in the machine's project registry. A Git repository already under the root is added by name.
  - Cloning uses the Git credentials the owner set up on the server. A failed clone reports the reason and registers nothing.
  - A project needs no GUSTA spec to be added. Its coordinator starts it like any new project, with skills installed →=ARCH-7.
  - Removing a project unregisters it and closes its room and previews. It never deletes the folder or the conversation history.
- HYPER-8 [o] An agent prepares the server and the owner does the steps only a person can.
  - The owner installs one agent CLI on the server and gives it the published preparation instruction. The agent installs what is missing: the runtime, Git, the GUSTA CLI and the other agent CLIs. It may use administrator rights for system packages.
  - A check command reports each requirement as ready, missing or owner-only without a model call. The agent prepares until nothing is missing.
  - The agent never attempts an owner-only step: signing in to an agent tool or a Git host, joining the private network, and pointing the public preview address at the server. The completion report lists the owner-only steps still open.
  - Preparation never writes a credential to a project folder, the spec or a report.
- HYPER-9 [o] The hyper orchestrator runs as a service of the owner's user account.
  - The owner starts it from the terminal screen that `gusta` opens or with `gusta hyper start` in the root folder. Starting shows the control address and how to pair a device.
  - It survives the terminal closing and a reboot. One hyper orchestrator runs per user account.
  - Start is refused while a requirement is missing, and prints what is missing.
  - Stopping it closes the web client and the previews. Project work already running continues and is shown again after the next start. ← a run must not die with its viewer
  - After a restart, rooms, notices and previews are restored from files on the server and a paired device needs no new pairing.
- HYPER-10 [o] Home is the room list: the lobby pinned first, then rooms that need an answer, working rooms, rooms with unread results and idle rooms.
  - A room opens full-screen with three views: Chat, Previews and Report.
  - An accounts view shows each tool's accounts by label with their usage →=ARCH-16.
  - Motion is quick and functional and follows the phone's reduced-motion setting. Touch targets are at least 44 px.
- HYPER-11 [o] The web client's first version also has image attachment, setting cards and sheets, two languages and home-screen install.
  - A message can carry photos and screenshots from the phone.
  - Setting suggestion cards →=ARCH-10 and the `agents` sheet →=ARCH-9 work in a room as in the editor's Chat.
  - The interface is Korean or English. It starts in the CLI's display language and the owner can switch it.
  - The client installs to the phone's home screen and opens full-screen. It has no offline mode. Install needs HTTPS in front of the control plane.
- HYPER-12 [o] Voice mode is a mic toggle in the lobby and in rooms, off by default.
  - On: the owner's speech becomes the message, shown as it is recognized and sent after a pause during which the owner can cancel it. The reply is read aloud and the owner can interrupt it.
  - Reading aloud skips code blocks and tables and says that they were skipped.
  - Speech is recognized and synthesized by the phone's browser, whose speech service may process audio off the device. The server never receives or stores audio.
  - Listening is always visibly indicated and ends when the page leaves the foreground.
  - A browser without speech recognition, or a page not served over HTTPS, shows the toggle disabled with the reason.
- HYPER-13 [o] A failure is shown where the owner is, with the next step.
  - Connection lost: the client says so, keeps the draft and resumes from the last event after reconnecting.
  - Every allowed account and tool at its limit →=ARCH-16: the room shows the reset time from the run's receipt and nothing is retried by a model call.
  - Sign-in expired: a notice names the tool and the account label. The owner signs in on the server.
  - Preview failed to start: the notice gives the reason and shows no address.
- HYPER-14 [o] No push notifications, no code editor or diff viewer, no comparison page with memo and choose controls in the web client, and no limit on concurrently working rooms.
- HYPER-15 [o] The web client's default look follows the default theme of the GUSTA site.
  - Colours take the site's roles: its base and wall browns for surfaces, its cream for text, its muted cream for secondary text, its gold for the accent, its ink for text on gold and its gold rule for lines. The values are those of the default theme in `site/assets/style.css`.
  - The site has no warning colour. The client keeps a warning tone of its own.
  - Text keeps a contrast of at least 4.5:1 (WCAG AA) against the surface under it. The label of a disabled control is exempt.
  - Type uses the site's sans and mono stacks. The site's serif and capital display faces are not used. ← they need a web font download and are drawn for display sizes
  - The site's corner shapes are not used. The client keeps the rounded corners of its chat layout.
  - The site's gallery staging is not used: wall texture and wallpapers, spotlight, frames, foil and brass gradients, and music. ← a chat screen at phone size must stay readable
  - The client is dark only. No light theme.
- HYPER-16 [o] The look is a default that the owner may change on their own server by asking GUSTA.
  - Every colour and typeface the client uses is a named token in one theme file. No screen or component states a colour or a typeface of its own. ← one change restyles the whole client
  - The colours the phone reads outside the stylesheet, the install splash and the browser bar, repeat the theme's surface tokens.

## flow
- prepare: owner installs an agent CLI → agent(check → install missing) → report(owner-only steps) → owner(signs in | joins the private network | points the preview address)
- pair: device opens the control address → refused → owner enters the code from the server's terminal → paired
- command: owner(lobby) → hyper orchestrator picks the project(unclear ⇒ asks) → room(request) → project coordinator(plans | delegates) → notice(done | question | stopped) → owner(reads | answers in the room | opens a preview)
- preview: comparison served | branch preview asked → public address → open until closed(limit ⇒ longest-idle stopped)

## constraints
- The control plane is never reachable through the preview listener or the public channel.
- The hyper orchestrator never edits a project.
- No credential, pairing secret or audio is written to the spec, a report, a notice or a log.
- No model is called while waiting.

## chg
- r3 261223 HYPER-15+ HYPER-16+ The web client's default look follows the GUSTA site's default theme and is dark only. The look is the owner's to change and its colours and typefaces live in one theme file.
- r2 261222 HYPER-5✎ HYPER-6✎ HYPER-11✎ HYPER-12✎ HYPER-14✎ Comparison pages on the control plane → variants listed in the room's Previews view with the choice stated in the room. Yammy candidates published when served → opened on request as branch previews. The control plane gains the host-name list and HTTPS from the private network; install and voice need HTTPS.
- r1 261222 initial
