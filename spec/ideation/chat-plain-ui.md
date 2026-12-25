---
gusta-kind: ideation
---
# IDEATION chat-plain-ui
> st:open@261225 | stage:2 | The room's chat returns to a plain chat shape with a clear hierarchy, and status leaves the message flow

## vision
The owner reads the room on a phone. The night gallery mood and the wall image are liked, but the details feel cheap: every surface has the same notched frame and the same colour, so an answer, a status line, a plan and a warning read as one level. Status, plan and notices take room inside the conversation. The owner wants an ordinary chat shape with a real hierarchy, and a design system for buttons, the agent status and the plan that is designed anew.

## explored
- [o] Remove the notched and curved frame details from messages, choices, cards, buttons and the composer, and return to an ordinary chat shape ← the owner: "delete all the odd curved border details and restore a normal chat UI"
- [o] Keep the background wall image and the overall dark and gold mood ← the owner: "the background image is good", "the overall mood is good"
- [o] Answers, the owner's messages, status, plan and notices or warnings get visibly different levels and colours ← the owner: they all look like the same level and colour
- [o] Passing notices (server behind, "the room is working") appear as toasts and take no room in the content ← the owner
- [o] The agent status and the plan move out of the message flow to a place of their own, and buttons, status and plan are designed anew ← the owner: "status should float somewhere else, it takes room in the chat for nothing"
- [o] Compare six design systems as code: three built from image pieces by codex, three in CSS alone, each shown in a preview ← the owner asked for this split
- [o] The three behaviour defects (tab row gone after a new conversation, tab spinner not turning, tab row and Yammy button shown only after a tap) are fixed now and apart from the look ← the owner: "run the bugs right away"; delegated as loop uifix
- [o] The open conversations look like browser tabs in the Chrome sense ← the owner: "the tabs do not look like tabs"
- [o] One type scale across the Chat, Previews and Progress views ← the owner: the text sizes differ between the views
- [?] Whether the new system also replaces the frames on Previews, Progress, Live and the lobby, or the chat alone
- [?] Round 2 variant a: tickets and labels (round 1 c) raised in readability, beauty and UX (ab/chat-plain-ui-2/a)
- [?] Round 2 variant b: smoked glass (round 1 e) raised in the same three respects (ab/chat-plain-ui-2/b)
- [?] Round 2 variant c: the lit exhibit, imagery by codex astra then refined by claude opus (ab/chat-plain-ui-2/c)
- [?] Round 2 variant e: free hand, the turn as a canvas painted as the Plan advances (ab/chat-plain-ui-2/e)

## shape
- flow: owner(six previews) → picks one system → HYPER updated → tasks
- v1: the room's Chat view on a phone — tabs, answer, owner message, choices, status, plan, Yammy button, toasts, composer / not: behaviour defects (loop uifix), new features

## views
- -

## prototype
- [x] round-1-a: brass and paper from image pieces, status docked above the composer, plan in a bottom sheet (ab/chat-plain-ui/a) ← the owner found only c and e of round 1 acceptable and said every variant looked like a plain CSS version
- [x] round-1-b: lamp light from image pieces, status strip under the tabs, plan as its drawer (ab/chat-plain-ui/b) ← the owner found only c and e of round 1 acceptable and said every variant looked like a plain CSS version
- [x] round-1-d: quiet standard in CSS, answers without a bubble, status strip attached to the composer with a plan chip (ab/chat-plain-ui/d) ← the owner found only c and e of round 1 acceptable and said every variant looked like a plain CSS version
- [x] round-1-f: gilt hairline in CSS, status in the header, plan bar under the tabs (ab/chat-plain-ui/f) ← the owner found only c and e of round 1 acceptable and said every variant looked like a plain CSS version
- [x] round-2-d: the curator's catalogue, imagery by codex astra then refined by claude opus (ab/chat-plain-ui-2/d) ← the owner dropped it after seeing the five previews

## domains
- [?] HYPER: the plain chat shape, the levels of chat content, toasts, and the place of status and plan; revises the night gallery's image frames on answers and cards

## open
- Which of the six systems is kept
- Whether the kept system applies beyond the Chat view
