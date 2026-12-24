# Set up a hyper server

`gusta hyper` is one always-on server for all your projects, used from your phone. It serves one owner. [한국어](#한국어)

## Set up with one command

You need a Linux server with systemd, Linux 5.12 or newer and util-linux 2.39 or newer (older ones leave project rooms without the signed-in accounts), and an account on it that has administrator rights, or root. Install Node.js 20 or newer system-wide (not through a per-user version manager) and GUSTA, then start the first run in a terminal. As root, leave out `sudo`:

```sh
sudo npm install -g @haeram/gusta@latest
gusta hyper
```

It checks the server, creates two users, installs the agent tool you choose and signs it in. That agent then installs what is still missing, such as Git, the GitHub client (`gh`), the Tailscale client and the container runtime. The server starts and shows a pairing code, with what the agent installed and only the steps of yours that are still open. If a step stops, do what it shows and run `gusta hyper` again. On a running server the same command shows its status.

Do only the steps it shows as yours:

- Sign in to the agent tool, and to any other tool you asked for.
- Sign in to GitHub for project work, or skip it. The first run installs the `gh` client for this step. If the client is still missing, the step says so and offers to check again or to skip, and `gusta hyper doctor` reports `git-client` as `missing`: install `gh`, or give the project user an SSH key. The server starts either way.
- Approve the server's join to your private network with the link it shows, and turn on the network's HTTPS certificates if it asks.
- If your provider has a firewall and you connect a preview domain, open port 443 there.
- For a preview domain, make the DNS token.

`gusta hyper doctor` reports each requirement as `ready`, `missing` or `owner-only` without calling a model.

## Pair your phone

Put the phone on the same private network, open the HTTPS address shown with the code and enter the code. It works once, for 10 minutes. A paired device can show a code for another one in Settings. On the server, `gusta hyper pair` prints a new code, `gusta hyper devices` lists devices and `gusta hyper devices revoke <id>` removes one.

## Two planes

The server has two planes. The control plane accepts only paired devices and reaches your phone over your private network. The preview plane is separate and serves previews only.

## Add projects and use them

The lobby hands each request to the right project. It assigns work and never edits a project itself. Every project has a room where you answer, approve and stop.

Ask in the lobby, or run:

```sh
gusta hyper add <git-url|folder>
gusta hyper projects
```

`folder` is the name of a Git repository already in the root folder, `/srv/gusta`. `gusta hyper remove <id|name>` takes a project off the server and keeps its folder. Project rooms use Claude Code or Codex; an agy sign-in serves the lobby only.

To see a branch, ask for a preview in the project's room. In a project folder, `gusta hyper preview list` and `gusta hyper preview stop <id|branch>` list and close its previews. At most 6 are open at once. **Anyone who has a preview address can open it without signing in.**

The server survives a closed terminal and a reboot. `gusta hyper status` shows it, `gusta hyper stop` stops it, and `gusta hyper start`, run in `/srv/gusta`, starts it.

## Who holds what

- The lobby administers the server with administrator rights. It runs as the user `gusta` and holds no Git host credential.
- Project rooms and previews run as the user `gusta-work`. They have no administrator rights and ask for them through an approval card.
- The Git host sign-in belongs to `gusta-work`. Project work clones, fetches and pushes with it.
- Every project runs under that one user, so projects are not separated from each other.
- Anyone with a preview address can open it.

## Accounts

The Accounts view in the web client adds, signs in and removes accounts, and shows their usage. Claude Code and Codex can hold more than one; work moves on when an account reaches its limit. Only you sign an account in.

On the server the accounts belong to `gusta`, so run the commands as that user:

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta agents accounts list
```

The other forms are `gusta agents accounts add <tool> <label>` (for a second sign-in, for example `add claude work`), `gusta agents accounts sign-in <tool> [label]` and `gusta agents accounts remove <tool> <label>`. `remove` unregisters the account and keeps its profile folder.

## Rights requests

A project that needs administrator rights shows an approval card in its room, and the lobby gets a notice. The card shows the project's request as written. Answer with one of three:

- **Allow once.** The lobby does the work and tells the room, which continues.
- **Always allow** this kind for this project. Later requests of that kind need no card. The room lists these, and you can withdraw one there.
- **Refuse.** The room hears your words, if you add any.

An allowed container request prepares rootless Docker for `gusta-work`. GUSTA does not yet connect project sessions to it.

## Preview domain

Without a domain, preview addresses are `http://<label>.<host>:4601` on the address `hyper-bind` names. They open only where your private network resolves those names; with the default loopback address they stay on the server.

To open previews publicly under your own domain, using Cloudflare:

1. While the GUSTA package records no SHA-256 for your server's architecture, put a Caddy build that has the Cloudflare DNS module at `/usr/local/bin/caddy`. None is recorded yet, so every architecture needs this step.
2. In Cloudflare, make a token from the "Edit zone DNS" template and select only that one zone. The server cannot see a token's other permissions.
3. In Settings in the web client, enter the preview base, such as `preview.example.com`, and the token.

A Caddy with that module that is already on the server is used as it is. Without one, on x64 or arm64 with a recorded SHA-256, the server downloads the binary this project builds, and runs it only after its SHA-256 equals the recorded one.

The server creates the wildcard record, gets the certificate and sets the base. It never shows the token again. The automatic setup needs the server's public address on one of its own network interfaces; behind address translation, set the channel up by hand (below). Disconnect in the same place to close the previews to the public. The lobby can use `gusta hyper domain`; that command works only as the user `gusta`, not from your own shell.

## Change the screens (dev and prod)

Ask in the lobby for other colours or typefaces, or for a new screen with buttons that send a request to the lobby. prod is what you use. The lobby puts the change on dev, a view-only second instance, and gives you its link. Look, then answer **keep** or **drop**. You can ask to undo the last keep, and prod returns by itself if it fails to start. The built-in screens change only in colours and typefaces. Settings lists your additions; ask the lobby to remove one.

The lobby uses `gusta hyper screens` and `gusta hyper owner` for this.

## Upgrades

The lobby shows the running version and a newer one. Ask it to upgrade. The new version starts on dev, your additions are migrated one by one, and the report says for each whether it was kept, changed or not possible on this version. One that is not possible stays in the list, switched off. prod keeps the old version until you answer keep. The command is `gusta hyper upgrade`.

## Memory and procedures

The lobby saves what you tell it about yourself and the server, and the steps of server tasks that worked. It says when a step rests on one. Read and delete entries in Settings, under memory. A deleted entry leaves the list but stays in the Git history of your folder on the server. Project rooms cannot read them. The lobby uses `gusta hyper memory` for this.

## Supported scope

GUSTA is at the alpha stage.

- Server: Linux with systemd, Git and Node.js 20 or newer.
- Automatic setup: Tailscale for the private network and Cloudflare for the preview domain.
- Web client: the latest stable Chrome on Android and desktop. Other browsers are not supported.
- One owner per server.

**An older server that ran under your own account is set up again.** The first run says so and asks before it goes on. Projects, devices and accounts are added again under the new users; nothing is moved or deleted.

Not yet tried on a real server: the whole first run, account sharing between the two users, containers, changing screens and upgrading through dev and prod, and the preview proxy, including its download and running next to Tailscale's HTTPS on port 443.

## Set up by hand

With another private network or DNS provider. dev needs Tailscale to serve its HTTPS address, so on a server without it, screen changes and upgrades cannot be checked on dev.

- Private network: serve an HTTPS name that forwards to `127.0.0.1:4600`, and set `hyper-hosts` to it. `gusta hyper doctor` shows the command that sets it for the server's user.
- Previews: forward a wildcard HTTPS name such as `*.preview.example.com` to `127.0.0.1:4601` with your own certificate and proxy or tunnel, then set `hyper-preview-base` to `preview.example.com` the same way, or ask the lobby to.

The hyper settings are global settings of `gusta`: `hyper-bind`, `hyper-port`, `hyper-hosts`, `hyper-preview-port`, `hyper-dev-port`, `hyper-preview-base` and `hyper-preview-limit`. After changing one by hand, run `gusta hyper stop` and then `gusta hyper start` in `/srv/gusta`.

## 한국어

`gusta hyper`는 모든 프로젝트를 맡아 늘 켜 두고 휴대폰으로 쓰는 서버입니다. 소유자 한 사람만 씁니다.

### 명령 하나로 설정하기

systemd가 있는 Linux 서버(Linux 5.12 이상, util-linux 2.39 이상. 더 낮으면 프로젝트 방이 로그인한 계정을 쓸 수 없습니다)와, 관리자 권한이 있는 계정 또는 root가 필요합니다. Node.js 20 이상(사용자별 버전 관리자가 아니라 시스템 전체에)과 GUSTA를 설치한 뒤 터미널에서 첫 실행을 시작합니다. root라면 `sudo`를 뺍니다.

```sh
sudo npm install -g @haeram/gusta@latest
gusta hyper
```

서버를 확인하고, 사용자 두 명을 만들고, 고른 에이전트 도구를 설치해 로그인합니다. 그다음에는 그 에이전트가 Git, GitHub 클라이언트(`gh`), Tailscale 클라이언트, 컨테이너 런타임처럼 빠진 것을 설치합니다. 마지막으로 서버가 시작되고, 에이전트가 설치한 것과 아직 남은 소유자의 할 일만 함께 페어링 코드가 나옵니다. 단계가 멈추면 안내대로 한 뒤 `gusta hyper`를 다시 실행하세요. 실행 중인 서버에서는 같은 명령이 상태를 보여 줍니다.

직접 할 일은 화면에 소유자 차례로 나오는 것뿐입니다.

- 에이전트 도구에 로그인합니다. 추가로 고른 도구도 마찬가지입니다.
- 프로젝트 작업에 쓸 GitHub에 로그인합니다. 건너뛸 수도 있습니다. 이 단계에 쓰는 `gh` 클라이언트는 첫 실행이 설치합니다. 그래도 클라이언트가 없으면 단계에서 그 사실을 알리고 다시 확인하거나 건너뛰게 합니다. 이때 `gusta hyper doctor`는 `git-client`를 `missing`으로 알려 주므로, `gh`를 설치하거나 프로젝트 사용자에게 SSH 키를 만드세요. 어느 쪽이든 서버는 시작됩니다.
- 표시되는 링크로 서버의 사설망 참여를 승인하고, 요청이 있으면 사설망의 HTTPS 인증서를 켭니다.
- 서버 업체에 방화벽이 있고 미리보기 도메인을 연결한다면 거기서 443 포트를 엽니다.
- 미리보기 도메인을 쓰려면 DNS 토큰을 만듭니다.

`gusta hyper doctor`는 모델을 부르지 않고 항목마다 `ready`, `missing`, `owner-only`를 알려 줍니다.

### 휴대폰 연결하기

휴대폰을 같은 사설망에 두고, 코드와 함께 나온 HTTPS 주소를 열어 코드를 입력합니다. 코드는 10분 동안 한 번만 쓸 수 있습니다. 연결된 기기의 설정에서 다른 기기용 코드를 낼 수 있습니다. 서버에서는 `gusta hyper pair`로 새 코드를 출력하고, `gusta hyper devices`로 기기를 보고, `gusta hyper devices revoke <id>`로 해제합니다.

### 두 평면

서버는 두 평면으로 나뉩니다. 제어 평면은 연결한 기기만 받고 사설망을 거쳐 휴대폰에 닿습니다. 미리보기 평면은 따로 있고 미리보기만 보여 줍니다.

### 프로젝트 추가하고 쓰기

로비는 요청을 알맞은 프로젝트에 넘깁니다. 일을 나눠 줄 뿐 프로젝트를 직접 고치지는 않습니다. 프로젝트마다 있는 방에서 답하고, 승인하고, 멈춥니다.

로비에 요청하거나 다음을 실행합니다.

```sh
gusta hyper add <git-url|folder>
gusta hyper projects
```

`folder`는 루트 폴더 `/srv/gusta`에 이미 있는 Git 저장소 이름입니다. `gusta hyper remove <id|name>`은 서버에서만 빼고 폴더는 남깁니다. 프로젝트 방은 Claude Code나 Codex를 쓰고, agy 로그인은 로비에서만 씁니다.

브랜치를 보려면 프로젝트 방에서 미리보기를 요청하세요. 프로젝트 폴더에서 `gusta hyper preview list`로 보고 `gusta hyper preview stop <id|branch>`로 닫습니다. 동시에 6개까지 열립니다. **미리보기 주소를 아는 사람은 로그인 없이 열 수 있습니다.**

서버는 터미널을 닫거나 재부팅해도 유지됩니다. `gusta hyper status`로 보고, `gusta hyper stop`으로 멈추고, `/srv/gusta`에서 `gusta hyper start`로 시작합니다.

### 누가 무엇을 가지는가

- 로비는 관리자 권한으로 서버를 관리합니다. `gusta` 사용자로 실행되며 Git 호스트 자격 증명이 없습니다.
- 프로젝트 방과 미리보기는 `gusta-work` 사용자로 실행됩니다. 관리자 권한이 없고, 승인 카드로 요청합니다.
- Git 호스트 로그인은 `gusta-work`의 것입니다. 프로젝트 작업은 이것으로 clone·fetch·push합니다.
- 모든 프로젝트가 그 사용자 하나로 실행되므로 프로젝트끼리는 분리되지 않습니다.
- 미리보기 주소를 아는 사람은 누구나 열 수 있습니다.

### 계정

웹 클라이언트의 계정 화면에서 계정을 추가·로그인·해제하고 사용량을 봅니다. Claude Code와 Codex는 계정을 여러 개 둘 수 있고, 한 계정이 한도에 닿으면 다음 계정으로 이어 갑니다. 로그인은 소유자만 합니다.

서버의 계정은 `gusta` 사용자의 것이므로 명령도 그 사용자로 실행합니다.

```sh
sudo -H -u gusta -- env PATH=/home/gusta/.local/bin:/opt/gusta-hyper/bin:/usr/bin:/bin gusta agents accounts list
```

그 밖의 형태는 `gusta agents accounts add <tool> <label>`(계정을 하나 더 둘 때는 예를 들어 `add claude work`), `gusta agents accounts sign-in <tool> [label]`, `gusta agents accounts remove <tool> <label>`입니다. `remove`는 등록만 해제하고 프로필 폴더는 남깁니다.

### 권한 요청

관리자 권한이 필요한 프로젝트는 방에 승인 카드를 띄우고 로비에 알림을 보냅니다. 카드에는 프로젝트가 쓴 요청이 그대로 보입니다. 셋 중 하나로 답합니다.

- **이번만 허용.** 로비가 작업한 뒤 방에 알리고, 방은 이어서 진행합니다.
- 이 프로젝트의 이 종류는 **항상 허용.** 이후 같은 종류는 카드 없이 처리합니다. 방에서 목록을 보고 철회할 수 있습니다.
- **거절.** 덧붙인 말이 있으면 방에 전합니다.

컨테이너 요청을 허용하면 `gusta-work`용 rootless Docker를 준비합니다. GUSTA는 아직 프로젝트 세션을 여기에 연결하지 않습니다.

### 미리보기 도메인

도메인이 없으면 미리보기 주소는 `hyper-bind`가 가리키는 주소의 `http://<label>.<host>:4601`입니다. 사설망이 그 이름을 풀 수 있는 곳에서만 열리며, 기본값인 루프백이면 서버 안에서만 열립니다.

Cloudflare에 있는 내 도메인으로 미리보기를 공개하려면 다음을 합니다.

1. GUSTA 패키지에 서버 구조의 SHA-256이 기록되어 있지 않으면 Cloudflare DNS 모듈이 든 Caddy를 `/usr/local/bin/caddy`에 둡니다. 아직 기록된 값이 없어 모든 구조에서 이 단계가 필요합니다.
2. Cloudflare에서 "Edit zone DNS" 템플릿으로 토큰을 만들고 그 zone 하나만 선택합니다. 서버는 토큰의 다른 권한을 볼 수 없습니다.
3. 웹 클라이언트의 설정에서 `preview.example.com` 같은 미리보기 기준 이름과 토큰을 넣습니다.

서버에 그 모듈이 든 Caddy가 이미 있으면 그대로 씁니다. 없고 SHA-256이 기록된 x64·arm64라면 서버가 이 프로젝트에서 빌드한 실행 파일을 내려받고, SHA-256이 기록된 값과 같을 때만 실행합니다.

서버가 와일드카드 레코드를 만들고 인증서를 받은 뒤 기준 이름을 설정합니다. 토큰은 다시 보여 주지 않습니다. 자동 설정은 서버의 공인 주소가 자신의 네트워크 인터페이스에 있어야 합니다. 주소 변환(NAT) 뒤라면 아래처럼 직접 설정하세요. 같은 곳에서 연결을 해제하면 공개 미리보기가 닫힙니다. 로비는 `gusta hyper domain`을 쓸 수 있습니다. 이 명령은 `gusta` 사용자로만 동작하며 소유자의 셸에서는 안 됩니다.

### 화면 바꾸기 (dev와 prod)

로비에 색·글꼴 변경이나, 로비로 요청을 보내는 버튼이 있는 새 화면을 요청하세요. prod는 평소 쓰는 화면입니다. 로비가 변경을 보기 전용 두 번째 인스턴스인 dev에 올리고 링크를 줍니다. 확인한 뒤 **keep** 또는 **drop**으로 답하세요. 마지막 keep은 되돌려 달라고 할 수 있고, prod가 시작하지 못하면 스스로 되돌아갑니다. 기본 화면은 색과 글꼴만 바꿀 수 있습니다. 추가분은 설정에서 보고, 지울 때는 로비에 요청합니다.

로비는 여기에 `gusta hyper screens`와 `gusta hyper owner`를 씁니다.

### 업그레이드

로비에 실행 중인 버전과 새 버전이 보입니다. 업그레이드를 요청하면 새 버전이 dev에서 시작되고, 추가분을 하나씩 옮긴 뒤 유지·변경·이 버전에서는 불가 중 무엇인지 보고합니다. 불가한 것은 꺼진 채 목록에 남습니다. keep으로 답하기 전까지 prod는 이전 버전을 유지합니다. 명령은 `gusta hyper upgrade`입니다.

### 기억과 절차

로비는 소유자가 자신과 서버에 대해 알려 준 것과, 성공한 서버 작업의 단계를 저장합니다. 거기에 근거한 단계는 그렇다고 말합니다. 설정의 기억 화면에서 읽고 지웁니다. 지운 항목은 목록에서 빠지지만 서버에 있는 소유자 폴더의 Git 이력에는 남습니다. 프로젝트 방은 읽을 수 없습니다. 로비는 여기에 `gusta hyper memory`를 씁니다.

### 지원 범위

GUSTA는 alpha 단계입니다.

- 서버: systemd가 있는 Linux, Git, Node.js 20 이상.
- 자동 설정: 사설망은 Tailscale, 미리보기 도메인은 Cloudflare.
- 웹 클라이언트: Android와 데스크톱의 최신 안정 Chrome. 다른 브라우저는 지원하지 않습니다.
- 서버 하나에 소유자 한 사람.

**소유자 계정으로 실행하던 이전 서버는 다시 설정합니다.** 첫 실행이 이를 알리고 계속할지 묻습니다. 프로젝트·기기·계정은 새 사용자 아래에 다시 추가하며, 옮기거나 지우는 것은 없습니다.

실제 서버에서 아직 시험하지 않은 것: 첫 실행 전체, 두 사용자의 계정 공유, 컨테이너, dev와 prod를 거치는 화면 변경과 업그레이드, 미리보기 프록시(내려받기와 443 포트의 Tailscale HTTPS와 함께 쓰는 경우 포함).

### 직접 설정하기

다른 사설망이나 DNS 업체를 쓸 때입니다. dev는 HTTPS 주소를 여는 데 Tailscale이 필요하므로, Tailscale이 없는 서버에서는 화면 변경과 업그레이드를 dev에서 확인할 수 없습니다.

- 사설망: `127.0.0.1:4600`으로 넘기는 HTTPS 이름을 만들고 `hyper-hosts`에 넣습니다. 서버 사용자에게 설정하는 명령은 `gusta hyper doctor`가 보여 줍니다.
- 미리보기: 직접 준비한 인증서와 프록시(또는 터널)로 `*.preview.example.com` 같은 와일드카드 HTTPS 이름을 `127.0.0.1:4601`에 넘긴 뒤, 같은 방식으로 `hyper-preview-base`를 `preview.example.com`으로 설정하거나 로비에 요청합니다.

hyper 설정은 `gusta`의 전역 설정인 `hyper-bind`, `hyper-port`, `hyper-hosts`, `hyper-preview-port`, `hyper-dev-port`, `hyper-preview-base`, `hyper-preview-limit`입니다. 직접 바꾼 뒤에는 `gusta hyper stop`을 실행하고 `/srv/gusta`에서 `gusta hyper start`를 실행하세요.
