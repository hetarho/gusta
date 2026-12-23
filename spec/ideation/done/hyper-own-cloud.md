---
gusta-kind: ideation
---
# IDEATION hyper-own-cloud
> st:converted@261223 | stage:3 | Run a rented server from the web client alone: one command starts the hyper orchestrator, which then administers the server, opens previews on the owner's domain, changes its own screens and learns

## vision
Command-line work on a rented server is the obstacle. The owner installs Node.js and GUSTA, runs `gusta hyper`, signs in to one agent tool and never needs the terminal again.
From then on the owner manages the server from the phone. The hyper orchestrator installs what is needed under GUSTA's rules, asks for approval where rights are needed and shows what it changed.
The server is the owner's own cloud: its screens are the owner's to change by asking, and it gets better at the owner's work as they talk.

## explored
- [o] `gusta hyper` leads the first run: check → install the chosen agent tool → sign in inside GUSTA's terminal screen → that agent installs what is missing → start the server → pair the phone ← owner's goal; the terminal is used once
- [o] GUSTA installs the first agent tool itself ← only Node.js and GUSTA are on the server
- [o] Started as root, it creates a dedicated user and runs the service under it ← an agent tool refuses its unattended mode as root, and previews must not run as root
- [o] The first run installs the private network client and shows the join link. The owner approves the join ← only a person can approve it
- [o] A paired device can issue a pairing code for another device ← the code is shown only in the server's terminal today
- [o] Accounts for every agent tool are added from GUSTA's terminal screen and from the web client, which run the tool's sign-in and show each account's identifier ← owner's request
- [o] The lobby's agent is the server's administrator and holds administrator rights ← owner's choice
- [o] Project rooms and preview servers hold no administrator rights ← owner's choice; they read other people's code and serve the public
- [o] A project that needs rights asks the owner. After approval the administrator does the work. Docker follows the same path ← owner's choice
- [o] An approval card offers this once, always for this project and kind, and refuse ← owner's choice; repeated requests must not stop work
- [o] The administrator never reads a project's files. A rights request has a fixed form: what and why ← text inside a project must not reach administrator rights
- [o] After an approved Docker request the administrator prepares Docker so that the project uses it without administrator rights ← a card per command would stop work
- [x] Run everything as root ← a breached public preview would be the whole server, and the agent tool's root refusal would have to be switched off
- [x] Limit the hyper orchestrator to product development ← the owner's tokens are reachable either way; the limit keeps the terminal work and removes little risk
- [o] Previews open on the owner's domain without the private network, for the phone and for outside testers ← the private network resolves no names under a machine name and serves only its own domain
- [o] The owner connects the domain in the web client by pasting a DNS provider API token limited to that domain's DNS. The server then creates the DNS record and a wildcard certificate ← owner's choice; the owner's DNS is at Cloudflare
- [x] A certificate per preview address without a token ← every address would appear in public issuance logs and a weekly issuance limit applies
- [o] The control plane stays behind the private network and device pairing ← the web client now equals administrator rights on the server
- [o] The owner changes the hyper orchestrator's own screens by asking in the lobby ← owner's request
- [o] For now a self-change is a change of screen definitions: the agent writes which parts go where, in which colours, and what a button asks the lobby to do. The web client draws them with its prepared parts ← owner's choice, in the manner of A2UI; no build, applied at once, kept across version upgrades
- [x] Self-change by editing the web client's source code ← owner chose screen definitions for now; it needs source and a build on the server and merges at every upgrade
- [x] Deferred to ideation/hyper-own-cloud-later ← self-change of server behaviour, skills and the execution engine: the owner limited the first version to screens
- [o] GUSTA's base features and the owner's additions are kept apart. A version upgrade takes the base first, then migrates the owner's additions one by one from their list ← owner's choice
- [o] Two ports, prod and dev: a change or an upgrade is checked on dev and then moved to prod. The previous state is kept and prod returns to it when it fails to start ← owner's choice; the phone is the only way in
- [o] A migration never deletes an owner's addition without asking ← it is the owner's work
- [o] The hyper orchestrator improves as the owner talks to it, like Hermes Agent ← owner's request
- [o] Memory about the owner and procedures for server work accumulate automatically. The owner sees and deletes them in the web client ← owner's choice
- [o] A change to its own screens that the agent proposes goes to dev as a candidate and the owner chooses ← owner's choice; VISION-3
- [x] Everything automatic, including its own screens ← the server would change without the owner knowing; against VISION-3
- [o] Open-source typefaces bundled with the client, readable on a phone and in a desktop window ← owner's request
- [x] Wireframes and code variants for the new cards and sheets ← they reuse the existing card and sheet forms
- [x] Deferred to ideation/hyper-own-cloud-later ← push notifications for approval requests: HYPER-14 excludes them and they were not asked for
- [x] Deferred to ideation/hyper-own-cloud-later ← automatic setup for other DNS providers: not asked for

## shape
- flow: install Node.js and GUSTA → `gusta hyper`(check → agent tool install → sign in → agent installs the rest → private network join → start → pair) → phone
- flow: project needs rights → request(what | why) → approval card(once | always | refuse) → administrator acts → project continues
- flow: connect domain(paste token) → server(DNS record → wildcard certificate → preview base) → preview opens on the owner's domain
- flow: owner asks for a screen change | agent proposes one → screen definition on dev → owner checks → prod(kept | returned on failure)
- flow: version upgrade → base on dev → owner's additions migrated from their list → owner checks → prod
- flow: conversation → memory | procedure saved → used next time → owner(sees | deletes)
- v1: one-command first run · accounts in the terminal screen and the web client · administrator lobby with approval cards · previews on the owner's domain · screen definitions with prod and dev · base and owner's additions apart with migration · memory and procedures / not: self-change of server behaviour or skills · push notifications · other DNS providers · certificates per address

## views
- -

## prototype
- -

## domains
- [o] HYPER: first run and accounts (HYPER-8, HYPER-9, HYPER-13), administrator lobby and approval cards (HYPER-2), preview domain connection (HYPER-6), pairing from a paired device (HYPER-5), screen definitions, prod and dev, base and owner's additions, memory and procedures (HYPER-16) →HYPER
- [o] ARCH: accounts for every agent tool with identifiers (ARCH-16) · support scope for the first run, the dedicated user and the public preview channel (ARCH-1) · structure for screen definitions, the owner's additions and the two instances (ARCH-17) →ARCH

## open
- -
