---
gusta-kind: ideation
---
# IDEATION account-reset-pace
> st:open@261227 | stage:0 | Each account's reset time is known and routing spends the quota that expires soonest

## vision
The owner: "ask each account once a day for its usage reset date and update it, and a refresh button on the accounts page refreshes all of them".
The owner: "from now on choose by usage against the days left. For example claude2 resets on Tuesday and still has 40% left, so it must be used first."
Today a reset time is recorded only when a session reports one, the accounts view and `gusta agents` show no reset per account, and routing takes the first account under the switch rule.

## explored
- [o] The accounts view and `gusta agents` show each account's reset time beside its usage ← the owner asked for the schedule per account
- [o] A refresh button in the accounts view refreshes every account at once ← the owner's request
- [o] Each account's usage and reset time is read once a day ← the owner's request
- [o] Routing prefers the account whose unused quota expires soonest ← the owner's request and example
- [?] How an account is asked when its tool has no command that reads usage without a model call ← ARCH-16 says GUSTA runs no session only to read usage
- [?] Whether the rule also orders tools, or accounts inside one tool alone ← ARCH-15 orders tools by the `agents` interpretation

## shape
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
- [?] ARCH: ARCH-16 (order of accounts, what reads usage, no session only to read usage), ARCH-15 (the switch rule)
- [?] HYPER: HYPER-10 (accounts view: reset time, refresh button)

## open
- May the daily read and the refresh button run one smallest session on an account whose tool has no command that reads usage without a model call?
- Does the pace order accounts inside one tool alone, or tools too?
