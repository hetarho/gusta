# <img src="https://gusta.haeram.me/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

[English](README.md) · **한국어**

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.

GUSTA는 **제품을 만드는 프로덕트 엔지니어를 위한 kit**입니다. AI가 여러 안을 만들어 눈앞에 보여 주고, 우리는 그중에서 고릅니다.

## 시작하기

GUSTA를 사용하는 곳:

- [**에이전트에서 쓰는 GUSTA**](docs/cli.md#직접-설치하기) · Claude Code, Codex와 그 밖의 지원 도구에서 스킬로 씁니다.
- [**VPS에서 쓰는 GUSTA**](docs/vps-setup.md#한국어) · 늘 켜 두고 휴대폰으로 씁니다. systemd가 있는 Linux 컴퓨터가 필요합니다. 집에 있는 컴퓨터도 됩니다.

편집기에서는 [**VS Code용 GUSTA**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta)를 씁니다. 아래는 VS Code에서 시작하는 방법입니다.

프로젝트를 작업할 장비에 Git과 Node.js 20 이상을 준비하세요. 신뢰하는 VS Code 창에서 **GUSTA: Install or Update Global CLI**를 실행하고 설정 질문에 답하세요. **Actions → 새 프로젝트**에서 폴더 이름과 VISION을 먼저 입력한 뒤 기술 스택을 선택하세요. GUSTA가 새 폴더에 Git 저장소와 첫 커밋을 만듭니다.

이어서 **F1 → GUSTA: Open Chat**을 선택하세요. **Chat**에서 대화하며 조정자에게 구현과 검토를 맡깁니다. **Tasks**는 남은 작업과 지금 시작할 수 있는 작업을 보여 줍니다. VS Code와 터미널 UI 모두 **[Choices](docs/choices.md)**에서 시안과 프로토타입, Yammy 개선안을 비교하고 고를 수 있습니다.

![VS Code 왼쪽에 GUSTA 작업 목록과 설정, 오른쪽에 시안 선택 목록이 열린 화면](https://gusta.haeram.me/assets/img/gusta-vscode.png)

[맡기기 전에 확인할 설정](#맡기기-전에-확인할-설정) · [원격 연결](vscode/README.md#remote-ssh-wsl-and-dev-containers) · [홈페이지](https://gusta.haeram.me/ko/)

## 철학 — 우리는 큐레이터다

음악도, 이미지도, 제품도 이제 AI가 만듭니다. 그래도 무엇을 틀고, 무엇을 걸고, 무엇을 내놓을지는 우리가 고릅니다. 무엇을 만들든 사용자에게 전해지는 것은 결국 우리의 취향입니다.

큐레이터는 전시의 컨셉을 정하고, 걸 작품을 고르고, 보여 줄 순서를 정합니다. 제품도 컨셉과 콘텐츠, 사용자가 만나는 순서를 정해서 만듭니다.

그래서 GUSTA에서는 AI가 만들고 사람이 고릅니다. **우리의 취향이 곧 제품입니다.**

여러 안을 만들 때는 공통 코드를 재사용해 토큰도 아낍니다. [벤치마크](docs/history/variant-reuse/README.md)

## 보고 고릅니다

GUSTA는 정해야 할 것이 생기면 따로 시키지 않아도 여러 안을 제안하고, 만들어 보여 줍니다. 우리는 눈으로 비교하고 고릅니다.

| 정할 것 | GUSTA가 보여 주는 것 | 우리가 하는 일 |
| --- | --- | --- |
| 화면 배치와 흐름 | 프로젝트의 UI 컴포넌트로 그린 와이어프레임 여러 장 | 한 페이지에서 나란히 보고 남길 안을 고릅니다 |
| 동작감·성능·구현 방식 | 실제 코드로 만든 프로토타입 2~6개 | 데스크톱과 모바일 폭으로 나란히 띄워 써 보고 하나를 고릅니다 |

고르지 않은 안은 제품에 들어가지 않습니다.

VS Code의 **Config** 또는 터미널 UI의 **설정**에서 **`ab-mode`**를 고르세요. 다음 비교부터 적용됩니다.

- **속도 우선** (`speed`)은 모든 안을 동시에 시작하고 독립적으로 구현합니다.
- **균형** (`balanced`, 기본값)은 기획 중 찾은 공통 타입과 함수 사용법을 공유하고 동시에 시작합니다.
- **토큰 우선** (`tokens`)은 필요한 안끼리 새 파일도 공유합니다. 예를 들어 1안과 3안만 같은 파일을 쓰면 3안만 1안을 기다리고, 복사한 뒤에는 각자 수정할 수 있습니다.

## 두 가지 진입 스킬

**GUSTA**에 “목록을 날짜별로 보고 싶어요”처럼 한 문장으로 요청하세요. 필요한 결정만 묻고, 여러 안을 보여 주고, 고른 안을 구현합니다. 결정과 할 일을 기록해 다음 대화에서도 이어 갈 수 있습니다.

가끔은 별미도 즐기고 싶으시죠? **Yammy**는 기획 에이전트가 여러분의 자리에서 제안을 동작하는 결과까지 만든 뒤 봐 달라고 합니다. 웹 클라이언트에서는 정한 시간이 끝날 때까지 제안을 하나씩 이어 만들고, 그 밖에서는 하나를 만듭니다. 직접 채택하기 전에는 아무것도 반영하지 않습니다.

- **바로 시작:** 웹 클라이언트의 **Yammy now**, VS Code GUSTA Chat의 **Yammy**를 누르거나 `/gusta-yammy`를 입력하세요.
- **간격 정하기:** `yammy-interval`을 `6h`, `3d`처럼 시간이나 날짜의 정수로 정하세요. 기본은 `off`입니다. 늘 켜진 서버(`gusta vps`)가 필요하고, 실행마다 `yammy-hours`까지 도구 사용량을 씁니다.
- **넘겨받기:** 실행의 대화에 글을 쓰세요. 기획 에이전트는 떠나고 돌아오지 않습니다. 응답을 먼저 멈출 필요는 없습니다. 다만 터미널 대화는 응답이 도는 동안 글을 받지 않습니다.

[Yammy 실행 방법](docs/self-improve.ko.md#yammy로-제안-받기)

<details>
<summary>Claude Code와 Codex에서 스킬 직접 사용하기</summary>

프로젝트 폴더에서 `gusta install`을 한 번 실행하세요. 새 대화에서 Claude Code와 Antigravity CLI는 `/gusta`, Codex는 `$gusta`로 시작합니다.

할 일 목록이 있을 때 `/gusta`만 입력하면 남은 작업이 바로 시작됩니다. Yammy는 `/gusta-yammy`로 시작하세요. Codex에서는 각각 `$gusta`, `$gusta-yammy`를 씁니다.

Git과 Node.js 20 이상이 필요합니다. 스킬을 다른 작업 폴더에서도 쓰려면 `.claude/skills/`, `.agents/skills/`, `.agents/gusta/`에 추가된 파일과 `.gusta-lock.json`을 검토하고 커밋하세요.

기존 프로젝트에서는 `/gusta update` 또는 `$gusta update`를 실행하세요. Gemini CLI, Copilot, OpenCode 등 공용 스킬을 읽는 도구에서는 “gusta 스킬로 기획해 줘”라고 요청하세요. [설치 옵션과 충돌 처리](docs/cli.md#설치-위치)

</details>

## 맡기기 전에 확인할 설정

VS Code의 **Config**와 터미널 UI의 **설정**에서 현재 값과 출처를 확인하세요. 항목마다 프로젝트 설정, 전역 설정, 기본값 순서로 적용합니다. [저장 위치와 상속 규칙](docs/cli.md#설정-확인하기)

| 항목 | 기본 동작 | 바꾸려면 |
| --- | --- | --- |
| 실행 권한 | 구현 세션은 대화창의 권한 설정과 별개로 승인이나 샌드박스 없이 명령을 실행할 수 있습니다(`permission-mode: bypass`). | `permission-mode`에서 `acceptEdits` 선택. Codex 리뷰어·scout은 어느 모드에서나 샌드박스 없이 실행되며, 네트워크 사용·push·checkout 밖 쓰기를 막는 것은 프롬프트뿐입니다. |
| 원격 저장 | `push: false`여도 완료한 작업과 이전 실행이 저장한 Yammy 후보를 별도 원격 브랜치에 올립니다. CI가 실행될 수 있습니다. | 기본 병합 설정(`land-via: merge`, `push: false`)에서 `session-push`를 `false`로 설정 |
| 자동 호출 | `CLAUDE.md`나 `AGENTS.md`에 GUSTA 안내를 추가하면 프로젝트를 바꿀 때는 GUSTA를 먼저 쓰고, 질문에는 바로 답합니다. | `auto-call`을 `false`로 설정 |

**작업 브랜치 업로드를 꺼도** 세션 기록과 기획 문서는 따로 동기화합니다. [기획 커밋은 통합 브랜치에 바로 올라갈 수 있습니다.](docs/branching.md#브랜치-전략)

## 터미널에서 여러 도구에 맡기기

Git과 Node.js 20 이상이 있으면 전역 CLI를 한 번 설치하고 어느 폴더에서든 실행할 수 있습니다.

```sh
npm install -g @haeram/gusta@latest
gusta
```

`gusta setup`으로 설정을 다시 열고 `gusta new`로 하위 프로젝트를 만드세요. `gusta projects list`에서 등록된 프로젝트와 CLI 업데이트 때 준비된 로컬 브랜치를 확인하고 직접 검토·병합하세요. `gusta outline --json`은 결정 본문을 빼고 문서 계층을 보여 줍니다. [프로젝트 등록과 업데이트](docs/global-workflow.md)

`spec/ssot/VISION.md`에 누구의 어떤 문제를 풀고 무엇을 끝까지 지킬지 기록합니다. `gusta taste show --defaults`로 자동 작업에 적용할 프로젝트·전역 원칙을 확인하세요. [선택 이유와 취향 승격](docs/vision-and-taste.md)

![GUSTA 터미널 홈에 표시된 바로 가기, 작업 현황과 메시지 입력창](https://gusta.haeram.me/assets/img/gusta-terminal.png)

**Ctrl+O**로 프로젝트를 열고 로그인한 대화 도구를 고르세요. **Ctrl+G**로 에이전트들의 진행을 확인합니다.

**Ctrl+N**으로 새 대화를 만들고 **Ctrl+R**로 기록을 엽니다. **Ctrl+P**로 도구를 변경해도 같은 기기에 대화가 남습니다. 캐시는 초기화되고 다음 질문과 함께 최근 문답이 전달됩니다. 업데이트가 표시되면 **F2**로 확인하세요. [터미널 안내](docs/terminal.md)

- **GUSTA에서 대화하기** · `claude`, `codex`, `agy` 중 하나를 고르면 같은 화면에서 후속 질문을 이어갑니다. 말로 요청하면 조정자가 GUSTA 스킬을 고르고, 범위를 확인받은 뒤 다른 에이전트를 실행합니다.
- **팀 진행 확인** · Ctrl+G에서 실행 계획을 보고, 에이전트의 질문에 답하거나 실행을 중단하세요.
- **개발 도구에서 열기** · `claude`, `codex`, `agy`, `copilot`, `gemini`, `opencode` 중 설치한 도구를 고릅니다.
- **일을 맡길 도구** · 어느 대화에서든 [같은 작업 명령](docs/cli.md#여러-에이전트에-맡기기)을 씁니다. 자동 실행과 한도 전환은 [`agents` 정책](docs/cli.md#agents-정책)대로 Claude Code·Codex·Antigravity(`agy`) 중에서 고릅니다. 정책은 자유롭게 고쳐 쓰는 문장이거나, 순서를 정한 도구 목록입니다.

## 모든 프로젝트를 휴대폰에서 맡기기

`gusta vps`는 내 기기에 늘 켜 두는 서버입니다. 프로젝트 클론과 로그인한 AI 도구를 여기에 둡니다. 휴대폰의 로비가 요청을 알맞은 프로젝트에 넘기고, 프로젝트마다 있는 방에서 질문에 답하고, 승인하고, 멈춥니다. 일을 나눠 줄 뿐 프로젝트를 직접 고치지는 않습니다.

- **두 평면** · 제어 평면(웹 클라이언트·방)은 연결한 기기만 받고 기본으로 루프백에서 듣습니다. 휴대폰에는 내 사설 네트워크를 거쳐 닿습니다. 미리보기 평면은 따로 있고 미리보기만 보여 줍니다.
- **기기 연결** · `gusta vps pair`가 새 기기에 쓸 10분짜리 일회용 코드를 출력합니다. `gusta vps devices`로 연결된 기기를 보고 해제합니다.
- **미리보기** · 방에서 요청해 브랜치를 별도 주소로 엽니다. 공개 미리보기 주소를 설정하면 **주소를 아는 누구나 열 수 있습니다**.
- **계정** · `gusta agents accounts add claude work`로 Claude Code나 Codex 계정을 하나 더 로그인합니다. 한 계정이 한도에 닿으면 다음 계정이나 도구로 이어 갑니다.

systemd가 있는 Linux 서버에 Node.js 20 이상과 GUSTA를 설치하고 `gusta vps`를 실행한 뒤, 내 차례로 나오는 일을 하고 휴대폰을 연결하세요. 프로젝트의 권한 요청은 그 프로젝트의 방에서 승인합니다. 로비에서는 화면을 바꾸고(prod 전에 dev에서 확인), 업그레이드하고, 무엇을 기억하는지 확인합니다. 자동 설정은 Tailscale과 Cloudflare를 씁니다. 내 계정으로 실행하던 이전 서버는 다시 설정합니다. [상시 서버 준비 안내](docs/vps-setup.md#한국어)

## 이름

*Gusta*는 라틴어로 “맛보라”, 스페인어 *me gusta*로는 “마음에 든다”는 뜻입니다. 맛보고 마음에 드는 것을 고르는 일, 곧 취향을 이름으로 삼았습니다. 위 표어의 첫 글자를 모으면 GUSTA가 됩니다.

| 글자 | 라틴어 | 뜻 |
| --- | --- | --- |
| **G** | *gustum* | 취향을 |
| **U** | *usque* | 늘 |
| **S** | *sere* | 심어 가꾸고 |
| **T** | *tuum* | 네 취향을 |
| **A** | *aperi* | 열어 보여라 |

## 더 알아보기

[개발 흐름](docs/workflow.md) · [브랜치와 검증](docs/branching.md) · [오래 맡기기](docs/autopilot.md) · [병렬 작업](docs/parallel-work.md) · [Yammy](docs/self-improve.ko.md) · [CLI](docs/cli.md) · [툴킷](docs/cli.md#툴킷) · [사용량 측정](docs/usage-measurement.md)

[변경 이력](CHANGELOG.md) · [기여하기](CONTRIBUTING.md) · [MIT 라이선스](LICENSE)
