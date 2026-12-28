---
gusta-kind: ideation
---
# IDEATION one-brand-web-and-vps
> st:open@261228 | stage:3 | One brand GUSTA with the places to use it named on guide pages only, and the name hyper replaced everywhere by web, host and publish with the commands gusta web and gusta vps

## vision
The name hyper first meant an orchestrator of orchestrators. It now names an always-on host, its browser screen and its publishing, so it tells a user and a contributor nothing true. GUSTA is one product used in several places. The names say the place and the responsibility, and promise nothing the product does not do.

## explored
- [o] One brand, GUSTA. Guide pages (site, README) alone list the places: "GUSTA in your agent" (skills), "GUSTA in your browser" (the screen on the owner's own computer, listed once it exists), "GUSTA on your VPS" (always on, from a phone), and "GUSTA for VS Code" as a secondary line. The terminal chat leaves the tabs and keeps a docs link ← a cut by where the owner talks, not by install target; four product names would read as four products
- [o] The name hyper leaves the product and the repository, internal names included ← contributors would be confused by a name that no longer says what the code does
- [o] Internal names follow responsibility: `web-*` the screen's backend (lobby, rooms, conversations, pairing), `host-*` the always-on host (service, OS users, upgrade and promotion), `publish-*` previews at public addresses, Live and domains. The client package folder is named for web. The assigning skill is `gusta-lobby` ← one word for all of it would again be a name wider than its meaning, and these are the seams the local browser mode cuts along
- [o] Commands `gusta web` and `gusta vps`. `gusta vps` with no subcommand is today's whole first run and ends with the screen running always-on, calling the web code inside. `gusta web` with no subcommand is the screen on this computer. One subcommand table answers under both words; a machine with no host refuses the host-only ones and names `gusta vps`. `gusta hyper` stays as an alias, and with no subcommand it means `gusta vps` ← the owner is satisfied with the one-command install and wants no second command to type
- [o] Agent session instructions and the lobby skill spell `gusta web`; owner-facing host docs spell `gusta vps`; the lobby's allowed command patterns accept web, vps and hyper ← the same skill then works in the local mode
- [o] Names on an installed host are `gusta-host*` (units, `/etc`, `/opt`, sudoers); the device cookie is the browser's and takes a web name ← what lives there is the host's, and the supported host is a Linux machine with systemd, rented or not
- [o] The spec document becomes WEB with decisions `WEB-n`, numbers unchanged. Live documents alone are rewritten (SSOT, STATE, active tasks and ideation, code and test comments, design notes). Done tasks, archived ideation, reports and release entries keep HYPER-n; the new document's head notes the mapping ← history records what was true when written
- [o] Installed hosts move in two releases. The first accepts both names (command alias, settings keys, cookie, environment variables) and keeps the two old module file names an older running version looks for in a new package; it moves no unit or folder. The second moves units and folders after the new version is kept, and keeps the old sudoers and copy until no rollback needs them ← the running old version conducts the upgrade and reads the new package by old names
- [x] `gusta server` and "GUSTA server" ← it reads as a thing for servers, while this is the surface with the most screen and the friendliest one
- [x] A new proper noun for the screen or the whole ("My GUSTA", "GUSTA House", "GUSTA Gallery") ← the owner's own changes reach theme values and added screens only today, so "my own GUSTA" would promise more than the product does
- [x] Keeping "hyper UI" or hyper as an internal name with only user-visible strings changed ← leaves the confusing name for contributors
- [x] One replacement word for all of hyper (hub, or web alone) ← host and publishing code would read as screen code and would be split again for the local mode
- [x] `gusta on`/`off`, `up`, `serve`, `host` as the command ← cannot hold the subcommands, reads as upgrade, collides with `choices serve`, reads as Live hosting
- [x] `gusta-web*` or `gusta-vps*` for installed names ← the first is confused with the local mode, the second is wrong on a home machine
- [?] A rule on where logic lives: state, choices and lifecycle in the core CLI and skills, a surface only renders and requests, always-on features named as exceptions ← three scouts proposed it; the owner has not ruled
- [?] The local browser mode itself: what `gusta web` starts on a personal computer, the support scope decision, pairing without a code on the same machine
- [?] Freezing the VS Code chat and the terminal chat
- [?] A wider way for an owner to reshape their own screens (the owner folder widened, or a fork as the upgrade source) ← put off by the owner on 261228

## shape
- flow: spec decision on names and compatibility → `gusta web`·`gusta vps` with the alias and user-visible strings → dual read of settings, cookie and environment → module prefixes with the two bridge files → client folder → skill name → live spec ids → installed-host migration in the next release
- v1: every step but the installed-host migration / not: moving units and folders on installed hosts, rewriting history, the local browser mode
- Until the local mode exists, `gusta web` on a machine with no host says it is not ready and names `gusta vps`
- The module rename lands in one piece after the tasks in progress on hyper modules are integrated

## views
- -

## prototype
- -

## domains
- [o] HYPER: renamed to WEB with numbers kept; the two commands, the shared subcommand table, the alias and what each prints by machine; installed names and the two-release migration
- [o] SITE: the places and their labels, tab order and numbering, the secondary VS Code line, the terminal chat out of the tabs
- [o] ARCH: module and folder names, the settings key and environment variable names with dual read, the rule for ids in history
- [?] ARCH: the rule on where state and lifecycle logic lives

## open
- Does the rule on where logic lives enter this plan, or a plan of its own?
- Which of the two not-yet-settled cuts holds for `preview` and `screens` on a machine with no host?
- The client package folder: `web/` or `web-client/`?
- Is the spec kept as one WEB document, or split into WEB and HOST?
