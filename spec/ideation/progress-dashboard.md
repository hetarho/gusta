---
gusta-kind: ideation
---
# IDEATION progress-dashboard
> st:open@261225 | stage:0 | A room's Progress view becomes a dashboard where the owner sees what to do next and picks it

## vision
The owner: "The Progress side is too hard to read: what must be done and what is left. It has to become a dashboard where I can pick whether there are tasks that can newly start, whether there are decisions, and so on."
Today the view lists five parts in a fixed order with every row alike →~HYPER-42. On this project the decision inbox alone holds 451 lines (311 decided, 103 suggest, 37 parked) next to 7 open tasks, so what needs the owner is buried.
Core value: the owner opens Progress and sees in one screen what waits for a choice and what can start, and picks from there.

## explored
- [?] Order by what the owner can act on: to choose → can start → running → finished, in place of the order by source
- [?] A summary line of counts at the top, each count leading to its part
- [?] Decisions to choose shown by kind: open questions and rights requests, parked work, choices among proposals (sketch, showcase, Yammy), provisional decisions taken by a delegated run, suggestions
- [?] Tasks split by whether they can start now: every dependency landed and no session holds them, against blocked ones with what blocks them
- [?] Long kinds folded to a count with the newest few rows; reports move to the end
- [?] A pick leads to a conversation with the request prepared ← HYPER-42 says nothing is answered, started, stopped or changed from Progress; starting work uses provider quota

## shape
- flow: owner(room → Progress) → summary(to choose | can start | running | finished) → row → pick(decision ⇒ its conversation or a prepared request | task ⇒ a prepared start request)
- v1: one room / not: a view over every project (HYPER-42 keeps Progress to one room)

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-42 (parts, their order and "nothing is changed from Progress"), HYPER-39 (a row leads to its conversation), HYPER-32 (what an external session reads)

## open
- Does a pick act from Progress itself, or does it open a conversation with the request prepared for the owner to send?
- Which kinds count as "decisions" for the owner on this view: provisional decisions (decided) and suggestions too, or only what blocks work?
