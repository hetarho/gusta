# Prepare a hyper server

`gusta hyper` is one always-on server for all your projects, used from your phone. It serves one owner. [한국어](#한국어)

## 1. Let an agent prepare the machine

Install one agent CLI on the fresh server, start it in the folder that will hold your project clones (the root folder) and paste this instruction into it:

> Prepare this server for GUSTA hyper. Install Node.js 20 or newer and the GUSTA CLI with `npm install -g @haeram/gusta@latest`, then run `gusta hyper doctor --json` in this folder and install or fix every `missing` requirement, including Git and the other agent CLIs, until none is left. You may use administrator rights for system packages. Never perform an owner-only step. Finish by listing the owner-only steps still open. Never write credentials to a project folder, the spec, or a report.

`gusta hyper doctor` reports each requirement as `ready`, `missing` or `owner-only` without calling a model.

## 2. Do the owner-only steps

- Sign in to the agent tools and to your Git host.
- Join your private network and have it serve an HTTPS name that forwards to `127.0.0.1:4600` (the control plane). Then run `gusta config set --global hyper-hosts <name>`.
- For previews, forward a wildcard HTTPS name such as `*.preview.example.com` to `127.0.0.1:4601` with your own domain, certificate and tunnel or proxy. Then run `gusta config set --global hyper-preview-base preview.example.com`.

Without a preview base, preview addresses are `http://<label>.<host>:4601` on the address `hyper-bind` names. They open only where your network resolves those names, so with the default loopback address they stay on the server.

The other keys are `hyper-bind`, `hyper-port`, `hyper-preview-port` and `hyper-preview-limit` (6 open previews). All are global settings. After changing one, run `gusta hyper stop` and then `gusta hyper start` in the root folder.

## 3. Start and pair

First choose the coordinator, a tool you installed and signed in to. Without it, adding a project is refused. The server reads global settings when it starts, so set it before `start`.

In the root folder:

```sh
gusta config set --global orchestrator claude
gusta hyper start
gusta hyper pair
```

`start` shows the control address and is refused while a requirement is missing. It needs Linux with systemd user services; elsewhere run `gusta hyper serve` and keep that terminal open. `gusta hyper status` shows the service and the number of paired devices.

`pair` prints a code that works once, for 10 minutes. Open your private network's HTTPS name on the phone and enter it. `gusta hyper devices` lists paired devices and `gusta hyper devices revoke <id>` removes one.

## 4. Add projects

```sh
gusta hyper add <git-url|folder>
gusta hyper projects
```

`folder` is the name of a Git repository already under the root folder. `gusta hyper remove <id|name>` takes a project off the server and keeps its folder.

## Previews

The project's coordinator starts a branch preview when you ask in its room. From a project folder you can also run:

```sh
gusta hyper preview start --branch <branch> --command '<serve command using $PORT>'
gusta hyper preview list
gusta hyper preview stop <id|branch>
```

**Anyone who has a preview address can open it without signing in.**

## More than one account

```sh
gusta agents accounts add claude work
gusta agents accounts list
gusta agents accounts remove claude work
```

`add` supports `claude` and `codex` and prints the sign-in command for you to run on the server. `remove` unregisters the account and keeps its profile folder.

## 한국어

`gusta hyper`는 모든 프로젝트를 맡아 늘 켜 두고 휴대폰으로 쓰는 서버입니다. 소유자 한 사람만 씁니다.

### 1. 에이전트에게 준비 맡기기

새 서버에 에이전트 CLI 하나를 설치하고, 프로젝트 클론을 둘 폴더(루트 폴더)에서 실행한 뒤 다음 지시를 붙여 넣으세요.

> GUSTA hyper 서버를 준비하세요. Node.js 20 이상과 `npm install -g @haeram/gusta@latest`로 GUSTA CLI를 설치하고, 이 폴더에서 `gusta hyper doctor --json`을 실행해 Git과 다른 에이전트 CLI를 포함한 `missing` 항목이 없어질 때까지 설치하거나 고치세요. 시스템 패키지에는 관리자 권한을 써도 됩니다. owner-only 단계는 절대 수행하지 말고, 끝나면 남은 owner-only 단계를 나열하세요. 자격 증명을 프로젝트 폴더, spec 또는 보고서에 기록하지 마세요.

`gusta hyper doctor`는 모델을 부르지 않고 항목마다 `ready`, `missing`, `owner-only`를 알려 줍니다.

### 2. 소유자만 할 수 있는 일

- 에이전트 도구와 Git 호스트에 로그인합니다.
- 사설 네트워크에 연결하고, `127.0.0.1:4600`(제어 평면)으로 넘기는 HTTPS 이름을 만든 뒤 `gusta config set --global hyper-hosts <name>`을 실행합니다.
- 미리보기를 쓰려면 직접 준비한 도메인·인증서·터널(또는 프록시)로 `*.preview.example.com` 같은 와일드카드 HTTPS 이름을 `127.0.0.1:4601`에 넘기고 `gusta config set --global hyper-preview-base preview.example.com`을 실행합니다.

`hyper-preview-base`를 설정하지 않으면 미리보기 주소는 `hyper-bind`가 가리키는 주소의 `http://<label>.<host>:4601`입니다. 네트워크가 그 이름을 풀 수 있는 곳에서만 열리므로, 기본값인 루프백이면 서버 안에서만 열립니다.

그 밖의 키는 `hyper-bind`, `hyper-port`, `hyper-preview-port`, `hyper-preview-limit`(동시에 열리는 미리보기 6개)이며 모두 전역 설정입니다. 바꾼 뒤에는 `gusta hyper stop`을 실행하고 루트 폴더에서 `gusta hyper start`를 실행하세요.

### 3. 시작하고 연결하기

먼저 설치하고 로그인한 도구를 조정자로 정합니다. 정하지 않으면 프로젝트 추가가 거절됩니다. 서버는 시작할 때 전역 설정을 읽으므로 `start`보다 앞에 실행하세요.

루트 폴더에서 다음을 차례로 실행합니다.

```sh
gusta config set --global orchestrator claude
gusta hyper start
gusta hyper pair
```

`start`는 제어 주소를 보여 주고, missing 항목이 있으면 거절합니다. systemd 사용자 서비스가 있는 Linux가 필요하며, 다른 환경에서는 `gusta hyper serve`를 터미널에 켜 두세요. `gusta hyper status`로 상태를 봅니다.

`pair`가 출력한 코드는 10분 동안 한 번만 쓸 수 있습니다. 휴대폰에서 사설 네트워크의 HTTPS 이름을 열고 입력하세요. `gusta hyper devices`로 연결된 기기를 보고 `gusta hyper devices revoke <id>`로 해제합니다.

### 4. 프로젝트 추가

`gusta hyper add <git-url|folder>`로 추가하고 `gusta hyper projects`로 확인합니다. `folder`는 루트 폴더에 이미 있는 Git 저장소 이름입니다. `gusta hyper remove <id|name>`은 서버에서만 빼고 폴더는 남깁니다.

### 미리보기

방에서 요청하면 프로젝트의 조정자가 브랜치 미리보기를 엽니다. 프로젝트 폴더에서 `gusta hyper preview start --branch <branch> --command '<$PORT를 쓰는 서빙 명령>'`, `gusta hyper preview list`, `gusta hyper preview stop <id|branch>`를 직접 실행할 수도 있습니다. **주소를 아는 사람은 로그인 없이 열 수 있습니다.**

### 계정 여러 개

`gusta agents accounts add claude work`, `gusta agents accounts list`, `gusta agents accounts remove claude work`를 씁니다. `add`는 `claude`와 `codex`를 지원하며, 서버에서 실행할 로그인 명령을 출력합니다. `remove`는 등록만 해제하고 프로필 폴더는 남깁니다.
