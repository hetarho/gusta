---
gusta-kind: ssot
gusta-parent: ARCH
gusta-first: [1, 2, 3]
---
# SITE Website
> r1 | The website tells one philosophy first and names the places to use GUSTA only where the visitor starts.

## decisions
- SITE-1 [o] The website presents one product with one philosophy, "the user is a curator", and several places to use it. It never presents the places as separate products or services. ← a visitor would have to choose a service before understanding the product
- SITE-2 [o] Every part of the page before the start room tells the philosophy only. No skill, command, installer or place to use GUSTA appears there.
  - Page order: hero → room 1 philosophy with the curating experience → room 2 see and choose → room 3 name → room 4 start.
  - The hero names no place. Its link toward installing goes to the start room.
  - The navigation's section links are the rooms, in page order.
- SITE-3 [o] The start room shows the places to use GUSTA as tabs, one place at a time. ← side by side the pictures are too small to read and the places read as separate products; one under another makes the room four screens long
  - Places in tab order: add the skills to another CLI → VS Code extension → terminal UI → hyper on the owner's server. The lightest comes first.
  - A place shows its picture, the steps to start there, its link to the install guide and its requirements.
  - The first tab is open when the room appears. On a phone the tabs sit two by two.
  - The room says once that every place works the same way: AI makes and shows, the user chooses.
- SITE-4 [o] Hyper has no room of its own. Its place says what it is and links to the server setup guide, which holds the planes, pairing, previews and accounts.
- SITE-5 [o] The two entry skills, GUSTA and Yammy, are introduced once: in the start room, under the places. ← what to ask for is the same in every place and matters only after choosing one
- SITE-6 [o] A picture hung in a frame is staged as an exhibit: one light falls on its frame from above and the wall around it is dimmer. ← pictures shown at equal weight did not hold attention one by one
  - Start room: the shown place's picture hangs centred and its text sits under it.
  - Room 2: each of its two exhibits has a light of its own.
  - Not the curating wall or the finished show: their light follows the chosen music.
- SITE-7 [o] A place's picture is a capture of the product's own screen, rendered and captured by the session that implements it. The owner supplies none.
  - The hyper picture is its web client at a phone's size with stand-in data.
- SITE-8 [o] The Korean and English pages carry the same rooms, places and order. The start sections of README and README.ko name the same places in the same order →=ARCH-2.

## flow
- visit: hero → room 1 philosophy(curating) → room 2 see and choose → room 3 name → room 4 start(skills|VS Code|terminal|hyper) → that place's install guide

## constraints
- A capture shows no real project, account, host or address.

## chg
- r1 261224 initial
