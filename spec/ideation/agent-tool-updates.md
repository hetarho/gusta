---
gusta-kind: ideation
---
# IDEATION agent-tool-updates
> st:open@261226 | stage:0 | The hyper server keeps its agent tools up to date at a time the owner sets

## vision
The owner asked whether the server installs its command line tools on the first run and updates them afterwards. Today the first run installs them (HYPER-8) and nothing updates them: an agent tool stays at the version of the day it was installed, for the service user and for the project user alike.
The owner proposed two triggers: together with a GUSTA upgrade, or a batch at a time the owner sets. On 261226 the owner chose the batch at a set time, for agent tools only.

## explored
- [o] One fixed command without a model call updates the agent tools, and a schedule the owner sets runs it ← the owner chose it on 261226; agent tools are released far more often than GUSTA, and one tool at a time keeps the cause of a failure apart
- [o] Agent tools only in the first version ← the owner chose it on 261226; system packages need administrator rights, and updating the container runtime or the private network client can cut connections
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
- [?] HYPER: HYPER-8 (the check command), HYPER-17 (fixed commands without a model call), HYPER-4 (which notices are posted), HYPER-44 (settings in the web client), and a new decision for the update itself.
- [?] ARCH: a new setting key in the registry, and ARCH-18 for the two users.

## open
- Which tools: claude and codex, installed by npm with a version that can be pinned for the return, or agy too? agy is installed by its vendor's script and updates itself (`AGY_CLI_DISABLE_AUTO_UPDATE` turns that off).
- The form of the schedule: a time every day in the server's time zone, or also a day of the week?
- What the owner hears: a notice for every update, or only for a failed or returned one, with the versions shown in the web client? HYPER-4 posts a notice only for what the owner has to know.
- Does the batch wait some days after a version was published before installing it? ← an unattended install of a version published minutes ago takes whatever was published
- How long the command waits for running work to end before it gives up for that day.
