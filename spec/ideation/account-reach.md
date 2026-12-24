---
gusta-kind: ideation
---
# IDEATION account-reach
> st:open@261224 | stage:1 | Every account of the accounts view can be used wherever the owner works

## vision
The owner: "the method does not matter: once an account is registered, it can be used everywhere". The owner explicitly allowed GUSTA to move a sign-in between the owner's machines.
The owner wants the accounts shown in the accounts view to be usable "on any server". Today an agy sign-in serves the lobby alone, and each machine keeps its own sign-ins.

## explored
- [o] Every room of one server uses every account, agy included ← ARCH-18 keeps a tool whose sign-in cannot be shared in the lobby alone; whether agy's sign-in can be shared without the rest of its profile is not measured
- [o] One sign-in serves every machine, with GUSTA moving the credential ← changes ARCH-16 (GUSTA never reads, stores or copies a credential); the owner said yes on 261224; two machines refreshing one sign-in is not measured
- [x] Machines share the list of accounts (tool and label) and the owner signs in once per machine ← the owner wants one registration to serve every machine

## shape
- Rooms: measure whether agy's sign-in can be shared with the project user without the rest of its profile, then open agy to rooms. If only the whole folder can be shared, the owner decides again.
- Machines: no channel between two machines exists today except the Git remote, which must not carry a credential. A narrow machine-to-machine identity is new.
- Machines, three shapes found: (1) the owner sends one account from machine X to machine Y over an authenticated channel, both keep the long-lived sign-in; (2) X alone refreshes and Y receives a short-lived token at the start of a turn; (3) the sign-in stays on X and Y runs its sessions on X.
- Recommended order: measure how each tool's server treats one sign-in refreshed from two machines. If both stay signed in, build (1). If one is signed out, build (2) for the tools that allow it.
- GUSTA still never shows a credential and never writes one to a log, a report or Git.
- v1 excludes merging usage and limits between machines.

## views
- -

## prototype
- -

## domains
- [?] ARCH: ARCH-16 (one machine, never reads or stores a credential) and ARCH-18 (a tool whose sign-in cannot be shared runs in the lobby alone)
- [?] HYPER: HYPER-5 (an identity between servers), HYPER-10 (send and receive in the accounts view), HYPER-13 (where to sign in again), HYPER-17 (fixed commands)

## open
- Does a tool's server rotate the refresh token and refuse the earlier one? Needs two machines with the same sign-in.
- Which machine receives a sign-in when it runs no hyper server?
- For agy in project rooms: the tool is not installed for the project user, and its token refresh replaces the token file at its own path. A measurement needs administrator rights and a signed-in disposable profile.
