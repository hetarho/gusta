---
gusta-kind: ideation
---
# IDEATION agent-tool-updates
> st:ready@261226 | stage:1 | The hyper server keeps its agent tools up to date at a time the owner sets

## vision
The owner asked whether the server installs its command line tools on the first run and updates them afterwards. Today the first run installs them (HYPER-8) and nothing updates them: an agent tool stays at the version of the day it was installed, for the service user and for the project user alike.
The owner proposed two triggers: together with a GUSTA upgrade, or a batch at a time the owner sets. On 261226 the owner chose the batch at a set time, for agent tools only.

## explored
- [o] One fixed command without a model call updates the agent tools, and a schedule the owner sets runs it ← the owner chose it on 261226; agent tools are released far more often than GUSTA, and one tool at a time keeps the cause of a failure apart
- [o] Agent tools only in the first version ← the owner chose it on 261226; system packages need administrator rights, and updating the container runtime or the private network client can cut connections
- [o] Claude Code and Codex, every day at one time of day, changeable in the settings ← the owner's answer on 261226
- [o] The scheduled run installs only a version published at least a day before ← the owner agreed on 261226
- [x] agy in the batch ← the owner first asked for all three tools, then took agy out on 261226 because it updates itself; whether that update ran on this server is not confirmed (the project user's binary is dated 261226, the day rooms first got agy)
- [x] Update the tools as part of a GUSTA upgrade ← not chosen; an urgent tool fix would wait for a GUSTA release, a failure could not be told apart from GUSTA's own, and dev and prod appear to run the same tool binaries, so dev would not isolate the change (not verified)
- [x] The Git host's client, the private network client and the container runtime in the same batch ← left out of the first version by the owner's choice

## shape
- The schedule is a setting, off by default. ← an unattended change to the server is the owner's to turn on
- The command skips while work runs and waits for a later moment. ← replacing a binary under a running session can break its turn
- After an update the command checks the tool without a model call. On a failed check it returns to the version it recorded before.
- Both copies are updated together: the service user's and the project user's (`src/hyper-launch.mjs` installs the second at the rooms sign-in). ← the lobby and the rooms must not run different versions
- A GUSTA upgrade does not touch the agent tools. When a GUSTA version needs a newer tool, the check reports it.
- The owner can run the same command by hand, or ask the lobby to.

## views
- -

## prototype
- -

## domains
- [o] HYPER: the update command, its schedule, the wait for published versions, the rule against replacing a tool under work, the check and the return, the settings row and the notice →HYPER-51
- [x] ARCH: no decision changes ← the setting key lives in the settings registry, and HYPER-51 points to ARCH-18 for the two copies

## open
- The owner on 261226, after HYPER-51 r52 and T524 to T530 were written: "the aim is to update automatically, not to hit a time. If the newest models can always be used, no time is needed and it may be left to the tools." The tasks are blocked until the owner chooses.
- Measured 261226. Claude Code (official setup page): checks at startup and while running, installs in the background and applies at the next start; an npm global install updates itself when its folder is writable, as the server's `~/.local` is. Not confirmed for the server's headless sessions: the installed 2.1.358 is still the newest. Codex (help text and config reference): `check_for_update_on_startup` only checks, and `codex update` installs; nothing found that installs by itself. agy: updates itself by its changelog, not confirmed on this server.
- Notices only for a failed or returned update, 2 hours of waiting for work to end, the tools' own automatic update turned off, and an update-now button are the recommendation written to HYPER-51 r52. The owner has not answered on these four.
- Deferred: the check reporting that a GUSTA version needs a newer agent tool. GUSTA names no minimum tool version today.
