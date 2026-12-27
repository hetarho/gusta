---
gusta-kind: ideation
---
# IDEATION agent-tool-updates
> st:converted@261227 | stage:1 | The hyper server keeps its agent tools at their newest version

## vision
The owner asked whether the server installs its command line tools on the first run and updates them afterwards. Today the first run installs them (HYPER-8) and nothing updates them: an agent tool stays at the version of the day it was installed, for the service user and for the project user alike.
The owner proposed two triggers: together with a GUSTA upgrade, or a batch at a time the owner sets. On 261226 the owner chose the batch at a set time, for agent tools only.
Measured 261226. Claude Code (official setup page): checks at startup and while running, installs in the background and applies at the next start; an npm global install updates itself when its folder is writable, as the server's `~/.local` is. Not confirmed for the server's headless sessions. Codex (help text and config reference): `check_for_update_on_startup` only checks and `codex update` installs. agy: updates itself by its changelog, not confirmed on this server.

## explored
- [o] The tools update themselves and the server updates only one that stayed behind ← the owner chose it on 261226: the aim is tools that are always current, not a set time
- [x] A time of day the owner sets, a day of waiting for a published version, a chosen version and a return to the earlier one ← the owner dropped the set time on 261226; they served the time, not the aim. The lines below that name them are the earlier round
- [o] One fixed command without a model call updates the agent tools, and a schedule the owner sets runs it ← the owner chose it on 261226; agent tools are released far more often than GUSTA, and one tool at a time keeps the cause of a failure apart
- [o] Agent tools only in the first version ← the owner chose it on 261226; system packages need administrator rights, and updating the container runtime or the private network client can cut connections
- [o] Claude Code and Codex, every day at one time of day, changeable in the settings ← the owner's answer on 261226
- [o] The scheduled run installs only a version published at least a day before ← the owner agreed on 261226
- [x] agy in the batch ← the owner first asked for all three tools, then took agy out on 261226 because it updates itself; whether that update ran on this server is not confirmed (the project user's binary is dated 261226, the day rooms first got agy)
- [x] Update the tools as part of a GUSTA upgrade ← not chosen; an urgent tool fix would wait for a GUSTA release, a failure could not be told apart from GUSTA's own, and dev and prod appear to run the same tool binaries, so dev would not isolate the change (not verified)
- [x] The Git host's client, the private network client and the container runtime in the same batch ← left out of the first version by the owner's choice
- [o] A check each hour, 24 hours behind before the server acts, a notice after 3 days and the switch on by default ← recommended values the owner confirmed on 261227
- [x] Deferred to ideation/hyper-own-cloud-later ← the check reporting that a GUSTA version needs a newer agent tool waits: GUSTA names no minimum tool version today

## shape
- A tool's own automatic update stays on. The server reads the versions each hour and updates a tool that has been behind for 24 hours, only while nothing works.
- No return to an earlier version. A tool still behind after 3 days, or not working after an update, posts a notice.
- The setting is a switch, on by default. A GUSTA upgrade does not touch the agent tools.
- The lobby's Settings shows the installed and the newest version of each tool and has an update-now button.

## views
- -

## prototype
- -

## domains
- [o] HYPER: reading the versions, the server's update of a tool that stayed behind, the rule against replacing a tool under work, the switch, the settings part and the notice (HYPER-51) →HYPER
- [x] ARCH: no decision changes ← the setting key lives in the settings registry, and HYPER-51 points to ARCH-18 for the two copies

## open
- -
