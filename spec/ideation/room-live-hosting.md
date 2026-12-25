---
gusta-kind: ideation
---
# IDEATION room-live-hosting
> st:open@261225 | stage:0 | A room hosts the project's product on the server itself, under a domain of the owner's

## vision
The owner: "Add a build or prod view at the far right, so the project can be hosted directly inside the VPS. A domain of its own can be registered too. For now it is registered with the key we already saved in the settings."
Today a room has three views: Chat, Previews and Progress →~HYPER-42. A preview is a public address for looking at a branch →~HYPER-6 and is not meant to stay. Nothing hosts the finished product.
Core value: the owner sees the product running under their own name from the same room where it was built, with no other hosting to set up.

## explored
- [o] A fourth room view at the far right ← the owner on 261225
- [o] A domain of the project's own, registered with the DNS token already saved for the preview domain ← the owner on 261225: "for now, with the key we registered in the settings"
- [?] The view's name is Live. "prod" already names the server's own running version →~HYPER-20 ← proposed on 261225
- [?] What runs is the land branch at one commit, served by a build command and a serve command the coordinator supplies, bound to loopback on its own port as a preview is ← proposed on 261225
- [?] It moves only when the owner presses deploy in the view or asks in the room. Landing alone does not move it ← proposed on 261225: the owner chooses what goes public
- [?] A new version is built and started beside the running one and takes over only after it answers. One that fails leaves the old one running and the view says why ← proposed on 261225
- [?] It is restored after a server restart and does not count toward the limit of open previews ← proposed on 261225
- [?] Domains of the first version are host names inside the zone of the saved token, each with a certificate of its own. A name in another zone waits for a token of its own ← the saved token is limited to one zone →~ARCH-21
- [?] The view shows the address, the commit and when it was deployed, the state, the last build's result, the domains, and the buttons deploy, stop and go back to the previous version ← proposed on 261225
- [?] Environment values the product needs: where they are entered and kept ← security, the owner has not said
- [?] A database or another service beside the process: containers through a rights request →~HYPER-18 ← proposed to leave out of the first version

## shape
- flow: owner(room → Live) → deploy(land branch tip) → build → start beside the old one(answers ⇒ takes over | fails ⇒ old one stays, reason shown) → public address(server's name | owner's domain)
- flow: owner(Live → add domain) → host name inside the saved token's zone → DNS record → certificate → the product answers under it
- v1: one product per project, one process without administrator rights / not: several environments, automatic deploy on landing, names in other zones, services beside the process

## views
- -

## prototype
- -

## domains
- [?] HYPER: a new decision for hosting a project's product, and HYPER-5 for where it listens
- [?] ARCH: ARCH-21 (certificates and DNS records for a project's own host names with the saved token)

## open
- Does the first version follow the proposals above: named Live, deployed only by the owner, names inside the saved token's zone?
- Where are the product's environment values entered and kept?
