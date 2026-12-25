---
gusta-kind: ideation
---
# IDEATION chat-tables-photo-wait
> st:ready@261225 | stage:1 | The chat reads and behaves like Codex or Claude Code on a phone, and the app has the texture of the site's wallpapers

## vision
The owner reads answers on a phone and measures the chat against Codex and Claude Code. A table was shown as its written text, a message with photos was refused while a turn worked, a device kept an older client after an upgrade, history seemed to load from the first message and stayed behind, a room had no visible button for a new conversation, and photographs took space at the top of the lobby and in an empty conversation. The owner also finds that the themes change colours only and wants the surfaces to have texture.

## explored
- [o] An answer's table is drawn as a table, scrolled sideways when wider than the phone ← the owner chose it over one card per row
- [x] Each table row as a card with the column names as labels ← the owner chose sideways scroll
- [o] A message with photos sent while a turn works waits with its photos ← the owner: "let photos be put in the queue too"
- [o] A client of another build than the server reloads itself, and the first page is never stored ← a scout found no such check; the owner's phone showed a client of 0.25.9 or older against a 0.25.11 server
- [o] A conversation opens on its newest turns, asks for no older event and tries a failed read again ← the owner: loading from the first message gets cut and leaves old history; a scout found the journal still downloaded from its start and a failed re-read never retried
- [o] A room has a visible button for a new conversation ← the owner: "the button is only in the lobby"
- [o] No photograph at the top of the lobby or in an empty conversation ← the owner: "it only takes up space", "why is there a TV in an empty chat"
- [o] Surfaces take a repeating image made from the site's wallpaper, in the header and the background, so the app has texture ← the owner: "only the colours change"; HYPER-37 allows no texture today and HYPER-15 keeps photographs from under a conversation's text for contrast
- [o] Each message of a turn is followed by its answer, and a stopped, failed or cut turn keeps the text written until then ← the owner: three questions stacked with no answer, three answers shown as one, "it should stack like a chat"; a scout found one request and one joined answer per turn and the streamed text dropped on Stop
- [?] A version move also waits while a room conversation answers; today only the lobby is asked ← found by a scout, not asked for by the owner

## shape
- flow: theme chosen → its wallpaper's tile repeats on the header and the screen's background → text keeps 4.5:1 on what lies under it
- v1: texture on header and background / not: decided yet whether message cards, sheets and the input box stay flat

## views
- -

## prototype
- comparison `chat-texture`, three variants, the owner chooses: a = tile on the screen background and header, flat panels / b = one tile on every surface in three strengths / c = tile on background and header with light on it, panels with a paper grain
- limits the owner set: only the hyper web client changes, never the site or the VS Code extension

## domains
- [o] ARCH: tables drawn as tables in answers; a message with photos waits during a turn →ARCH
- [o] ARCH: each message of a turn followed by its answer →ARCH
- [o] HYPER: an ended turn keeps the text written until then →HYPER
- [o] HYPER: room header button for a new conversation; no photograph at the lobby's top or in an empty conversation; client of another build reloads; newest turns first and a failed read retried →HYPER
- [?] HYPER: texture from the site's wallpapers on header and background (HYPER-15, HYPER-37)
- [?] HYPER: a version move waits for a room's open answer (HYPER-20)

## open
- Where does the texture lie: the owner chooses among the three variants of `chat-texture`.
- Should a version move wait for a room's open answer too?
