---
gusta-kind: ideation
---
# IDEATION progress-dashboard
> st:open@261225 | stage:1 | A room's Progress view becomes a dashboard where the owner sees what to do next and picks it

## vision
The owner: "The Progress side is too hard to read: what must be done and what is left. It has to become a dashboard where I can pick whether there are tasks that can newly start, whether there are decisions, and so on."
Today the view lists five parts in a fixed order with every row alike →~HYPER-42. On this project the decision inbox alone holds 451 lines (311 decided, 103 suggest, 37 parked) next to 7 open tasks, so what needs the owner is buried.
Core value: the owner opens Progress and sees in one screen what waits for a choice and what can start, and picks from there.

## explored
- [o] Order by what the owner can act on: to choose → can start → running → waiting to land → finished, in place of the order by source ← the owner asks what to do and what is left
- [o] A summary line of counts at the top, each count leading to its part
- [o] Decisions to choose shown by kind. What blocks work comes first: open questions, rights requests, parked work and choices among proposals (sketch, showcase, Yammy). Provisional decisions of a delegated run and suggestions stand folded behind them ← proposed to the owner on 261225, not objected to
- [o] Tasks split by whether they can start now: every dependency landed and no session holds them, against blocked ones with what blocks them
- [o] Long kinds folded to a count; reports move to the end
- [o] A pick opens a conversation with the request prepared, and nothing starts before the owner sends it ← the owner chose this on 261225 over acting from Progress; starting work uses provider quota. HYPER-42 changes from "a question's row leads to its conversation" to every pick leading to a conversation
- [x] A pick acts from Progress itself ← the owner chose the conversation; a wrong press would spend quota
- [x] Decisions confirmed in place while a task start goes to a conversation ← the owner chose one way for every pick

## shape
- flow: owner(room → Progress) → summary(to choose | can start | running | finished) → row → pick(decision ⇒ its conversation or a prepared request | task ⇒ a prepared start request)
- v1: one room / not: a view over every project (HYPER-42 keeps Progress to one room)

## views
- Two drafts shown on 261225, the owner has not chosen yet. Both share the third screen: the conversation opened with the request filled in.
- a-one-page: the summary, then every part down one page with long kinds folded (recommended)
- b-chips: the summary counts switch the part, one part at a time, chips filter its kinds

## prototype
- -

## domains
- [?] HYPER: HYPER-42 (parts, their order and "nothing is changed from Progress"), HYPER-39 (a row leads to its conversation), HYPER-32 (what an external session reads)

## open
- Which draft stays: a-one-page, b-chips, or parts of both?
