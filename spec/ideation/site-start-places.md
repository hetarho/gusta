---
gusta-kind: ideation
---
# IDEATION site-start-places
> st:ready@261224 | stage:3 | The website shows philosophy only until the start room, and the start room shows the four places to use GUSTA

## vision
GUSTA began as a skill set and now also ships a VS Code extension, a terminal UI and an own-server service, so a visitor cannot tell what the product is. It is one product with one philosophy, "the user is a curator", and several places to use it. The website says the philosophy first and names the places only where the visitor decides where to start.

## explored
- [o] One repository and one product with several places to use it ← the places are layers on the same skills and CLI, not alternatives; commits to the skills and the extension mostly change the CLI too
- [x] Three repositories, or a site that introduces three services ← a visitor would have to choose a service before understanding the product, and each change would span repositories
- [o] Remove the third room "two skills" ← owner: skills appear before the philosophy has been told
- [o] The start room shows four places in this order: add as skills to another CLI → VS Code extension → terminal UI → own server (hyper) ← owner's order, lightest first
- [o] The hyper room becomes the fourth place and its room is removed; its long explanation (planes, pairing, previews, accounts) moves behind the server setup guide link ← follows from the fourth place
- [o] Every place states the same philosophy: AI makes and shows, the user chooses ← owner
- [o] The two entry skills (GUSTA, Yammy) move into the start room as one strip under the places ← owner chose it over leaving the site or repeating them inside every place; the site still says what to ask for after installing
- [o] The hero has one link down to the start room in place of the VS Code install ticket and the terminal link ← owner chose it; the first screen also tells the philosophy only
- [o] The four places are four tabs and the chosen place is shown large ← owner chose it over the card grid and the top-to-bottom sequence
- [o] The fourth place's picture is the hyper web client rendered with stand-in data and captured by the implementing session ← owner: the other three were made the same way and none comes from the owner
- [o] The shown place's picture hangs centred under one light from above with the wall around it dimmer, and its text sits under it ← owner: pictures did not hold attention one by one, and the room should feel as grand as an exhibition
- [?] Whether room 2's two exhibits are staged under the same light
- [x] A code prototype of the tabs ← the remaining differences (two-by-two tabs on a phone, the first tab open) are small enough to settle in the task

## shape
- flow: hero → room 1 philosophy + curating → room 2 see and choose → room 3 name → room 4 start(four places)
- v1: Korean and English pages, the navigation, room numbers, README start section naming the same four places in the same order / not: new philosophy copy, the curating experience, colours and frames

## views
- [o] tabs: four tabs in the owner's order, the chosen place alone and centred under one light from above with its steps, ticket and requirements under it; the first tab is open; two by two on a phone → site-start-places/tabs.html
- [x] row: the current card grid with four cards ← the columns get too narrow to read the captures and four cards read as four products
- [x] steps: one place per row from top to bottom, each saying what it adds ← the room becomes four screens long

## prototype
- -

## domains
- [?] SITE: page order, the start room's four places and their presentation
- [?] ARCH: `site/` and README name the same places in the same order

## open
- The fourth place has no picture on the site yet → the session renders the hyper web client with stand-in data and captures it; the owner supplies none
- Do room 2's two exhibits get the same single light as the start room's picture?
