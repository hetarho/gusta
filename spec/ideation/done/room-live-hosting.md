---
gusta-kind: ideation
---
# IDEATION room-live-hosting
> st:converted@261225 | stage:3 | A room hosts the project's product on the server itself, under a domain of the owner's

## vision
The owner: "Add a build or prod view at the far right, so the project can be hosted directly inside the VPS. A domain of its own can be registered too. For now it is registered with the key we already saved in the settings."
Today a room has three views: Chat, Previews and Progress →~HYPER-42. A preview is a public address for looking at a branch →~HYPER-6 and is not meant to stay. Nothing hosts the finished product.
Core value: the owner sees the product running under their own name from the same room where it was built, with no other hosting to set up.

## explored
- [o] A fourth room view at the far right ← the owner on 261225
- [o] A domain of the project's own, registered with the DNS token already saved for the preview domain ← the owner on 261225: "for now, with the key we registered in the settings"
- [o] The view's name is Live. "prod" already names the server's own running version →~HYPER-20 ← the owner took the proposal on 261225
- [o] What runs is the land branch at one commit, served by a build command and a serve command the coordinator supplies, bound to loopback on its own port as a preview is ← the owner took the proposal on 261225
- [o] It moves only when the owner presses deploy in the view or asks in the room. Landing alone does not move it ← the owner took the proposal on 261225: the owner chooses what goes public
- [o] A new version is built and started beside the running one and takes over only after it answers. One that fails leaves the old one running and the view says why ← the owner took the proposal on 261225
- [o] It is restored after a server restart and does not count toward the limit of open previews ← the owner took the proposal on 261225
- [o] Domains of the first version are host names inside the zone of the saved token, each with a certificate of its own. A name in another zone waits for a token of its own ← the saved token is limited to one zone →~ARCH-21
- [o] The view shows the address, the commit and when it was deployed, the state, the last build's result, the domains, and the buttons deploy, stop and go back to the previous version ← the owner took the proposal on 261225
- [o] Environment values are entered in the Live view and kept on the server only. The web client never shows a value again, as with the DNS token →~HYPER-6. A changed value applies from the next deploy ← the owner chose this on 261225 over a file placed in the terminal and over no values in the first version
- [o] No database or other service beside the process in the first version. Later through a rights request for containers →~HYPER-18 ← the owner took the proposal on 261225

## shape
- flow: owner(room → Live) → deploy(land branch tip) → build → start beside the old one(answers ⇒ takes over | fails ⇒ old one stays, reason shown) → public address(server's name | owner's domain)
- flow: owner(Live → add domain) → host name inside the saved token's zone → DNS record → certificate → the product answers under it
- v1: one product per project, one process without administrator rights / not: several environments, automatic deploy on landing, names in other zones, services beside the process

## views
- [o] a-exhibit: the product card and the deploy button always on top, domains, values, earlier versions and build records open as sheets → room-live-hosting/a-exhibit.html
- [x] b-chips: chips switch one part at a time (status, domains, values, record), no sheet ← the owner chose a-exhibit on 261225: the view has few parts and deploy stays in sight

## prototype
- -

## domains
- [o] HYPER: HYPER-48 (hosting a project's product in Live, publishing by the owner's press, host names, environment values), HYPER-10 and HYPER-7 (four views, removal closes the product). It listens through the preview listener, so HYPER-5 is unchanged →HYPER
- [o] ARCH: ARCH-32 (service units, record, values file, listener routes, one proxy site per host name with the saved token of ARCH-21) →ARCH

## open
- -
