---
gusta-kind: ideation
---
# IDEATION chat-cache-clock
> st:converted@261229 | stage:3 | The owner sees in a conversation how long the next message still reads the prompt cache

## vision
A message sent after the prompt cache expired writes the whole conversation again. The owner cannot see when that happens. Show the time left, by the tool that runs the conversation, and claim no time that is not known.

## explored
- [o] The time is counted from the end of the last answer and starts again with each answer ← each request that reads the cache restarts its lifetime
- [o] Claude: the class its own usage reports, one hour or five minutes ← in the local records of one-hour writes every one of 23 gaps of 45 to 60 minutes read the cache, and none of 42 gaps over 60 minutes did (measured 2026-12-29); the tool falls to five minutes when it runs on usage credits
- [o] Codex: at least 30 minutes, shown as about ← the OpenAI API guide gives GPT-5.6 and later a 30-minute minimum and may keep entries longer; that the sign-in of the Codex CLI follows it is not confirmed, and the local records hold no gap over 10 minutes
- [o] agy: no time ← the Gemini API guide promises no retention for implicit caching; from 2027-01-12 Gemini 4 gets a default minimum of 5 minutes; that agy follows it is not confirmed

## shape
- flow: answer ends → time counts down → message sent (cache read, time starts again | expired, whole conversation written again)
- v1: the time left of the shown conversation / not: a message that keeps the cache warm by itself

## views
- [o] a-always: the minutes left with a ring beside the model, always → chat-cache-clock/a-always.html
- [x] b-when-needed: one line above the input box at 10 minutes or less ← the owner chose the time that is always in sight

## prototype
- -

## domains
- [o] WEB: the time left of the prompt cache in the input area, by tool →WEB

## open
- -
