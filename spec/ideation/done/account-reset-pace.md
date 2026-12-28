---
gusta-kind: ideation
---
# IDEATION account-reset-pace
> st:converted@261227 | stage:3 | Each account's reset time is known and routing spends the quota that expires soonest

## vision
The owner: "ask each account once a day for its usage reset date and update it, and a refresh button on the accounts page refreshes all of them".
The owner: "from now on choose by usage against the days left. For example claude2 resets on Tuesday and still has 40% left, so it must be used first."
Today a reset time is recorded only when a session reports one, the accounts view and `gusta agents` show no reset per account, and routing takes the first account under the switch rule.

## explored
- [o] The accounts view and `gusta agents` show each account's reset time beside its usage ← the owner asked for the schedule per account
- [o] A refresh button in the accounts view refreshes every account at once ← the owner's request
- [o] Each account's usage and reset time is read once a day ← the owner's request
- [o] Routing prefers the account whose unused quota expires soonest ← the owner's request and example
- [o] The read uses a command that calls no model first, and one smallest session on the account where a tool has none ← the owner chose it on 261227 over commands without a model call only and over the session for the refresh button alone
- [x] Commands without a model call only ← not chosen; an account without a figure has no pace
- [x] The session for the refresh button alone ← not chosen
- [o] The pace orders accounts inside one tool alone ← the `agents` policy orders tools
- [x] The pace orders tools too ← changes what the `agents` policy means; the owner did not ask for it

## shape
- Written to ARCH r50 and HYPER r60, tasks T562 to T567. Showing the reset time and reading Codex are T561 (ARCH r49, HYPER r59). Stages 2 and 3 were skipped: one label and one button in an existing view.
- Pace of an account: its unused share against the time left until its reset. The account that would lose the most unused quota at its reset is used first.
- Recommended: the weekly window decides the pace. A shorter window only blocks an account while it is full.
- Recommended: an account without a figure stands after the accounts with a known pace, in the order of registration.
- Recommended: the 90% switch and a reported limit still take an account out, whatever its pace.
- Recommended: the daily read runs on the hyper orchestrator's server. A machine without it reads at the first routing of a day.

## views
- -

## prototype
- -

## domains
- [o] ARCH: order of accounts by pace, the daily read and what it may run →ARCH
- [o] HYPER: accounts view shows the reset time and has a refresh button →HYPER

## open
- -
