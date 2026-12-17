# <img src="https://raw.githubusercontent.com/hetarho/gusta/main/site/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

[English](README.md) · **한국어**

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.

GUSTA는 **제품을 만드는 프로덕트 엔지니어를 위한 kit**입니다. AI가 여러 안을 만들어 눈앞에 보여 주고, 우리는 그중에서 고릅니다.

[스킬을 설치](#설치하기)한 뒤 개발 도구에서 바로 시작하거나, 터미널에서 `gusta`를 실행하세요.

| 어디서 시작하나요 | 어떻게 부르나요 | 누가 작업을 조정하나요 |
| --- | --- | --- |
| Claude Code · [Antigravity CLI](https://antigravity.google/docs/skills/) (`agy`) | `/gusta` 또는 `/gusta-yammy` | 지금 대화 |
| Codex | `$gusta` 또는 `$gusta-yammy` | 지금 대화 |
| Gemini CLI · GitHub Copilot · OpenCode 등 `.agents/skills`를 읽는 도구 | “gusta 스킬로 기획해 줘” | 지금 대화 |
| [터미널](#터미널에서-여러-도구에-맡기기) | `gusta` | 전역 또는 프로젝트에서 고른 도구 |

예를 들어 `agy`에서 `/gusta`로 시작해 Claude와 Codex에 각각 탐색을 맡길 수 있습니다. 터미널 기본 도구가 Codex여도 작업을 조정하는 대화는 `agy`에 남습니다.

[웹사이트](https://gusta-cli.netlify.app/ko/)에서 컨셉과 작품, 순서를 직접 골라 전시를 열어 볼 수 있습니다.

## 철학 — 우리는 큐레이터다

음악도, 이미지도, 제품도 이제 AI가 만듭니다. 그래도 무엇을 틀고, 무엇을 걸고, 무엇을 내놓을지는 우리가 고릅니다. 무엇을 만들든 사용자에게 전해지는 것은 결국 우리의 취향입니다.

큐레이터는 전시의 컨셉을 정하고, 걸 작품을 고르고, 보여 줄 순서를 정합니다. 제품도 컨셉과 콘텐츠, 사용자가 만나는 순서를 정해서 만듭니다.

그래서 GUSTA에서는 AI가 만들고 사람이 고릅니다. **우리의 취향이 곧 제품입니다.**

## 보고 고릅니다

GUSTA는 정해야 할 것이 생기면 따로 시키지 않아도 여러 안을 제안하고, 만들어 보여 줍니다. 우리는 눈으로 비교하고 고릅니다.

| 정할 것 | GUSTA가 보여 주는 것 | 우리가 하는 일 |
| --- | --- | --- |
| 화면 배치와 흐름 | 프로젝트의 UI 컴포넌트로 그린 와이어프레임 여러 장 | 한 페이지에서 나란히 보고 남길 안을 고릅니다 |
| 동작감·성능·구현 방식 | 실제 코드로 만든 프로토타입 2~6개 | 데스크톱과 모바일 폭으로 나란히 띄워 써 보고 하나를 고릅니다 |

고르지 않은 안은 제품에 들어가지 않습니다.

## 두 가지 진입 스킬

| 명령어 | 언제 쓰나요 |
| --- | --- |
| `/gusta` | 만들 것이 있을 때. 한 문장으로 말하면 묻고, 보여 주고, 만드는 일은 GUSTA가 진행합니다. |
| `/gusta-yammy` | 별미입니다. 뭘 해야 할지 모르겠을 때 스스로 개선하도록 시킵니다. |

Codex에서는 `$gusta`와 `$gusta-yammy`입니다.

### `/gusta` — 말하면 GUSTA가 진행합니다

만들고 싶은 것을 한 문장으로 적어 보세요. `spec/`은 GUSTA가 만듭니다.

```text
/gusta 목록에 날짜 필터가 있으면 좋겠어
```

‘오늘’, ‘이번 주’ 같은 선택지만 둘지, 날짜를 직접 고를 수 있게 할지 GUSTA가 물어봅니다. 봐야 정할 수 있는 것은 따로 시키지 않아도 GUSTA가 먼저 시안이나 프로토타입을 제안합니다. 기획 단계에서는 제품 코드를 건드리지 않고, 정한 내용을 `spec/ssot/`에, 할 일을 `spec/tasks/`에 적어 둡니다. 그래서 새 대화에서도 따로 설명할 필요 없이 작업을 이어 갈 수 있습니다.

매번 `/gusta`를 붙이지 않아도 됩니다. 프로젝트에 GUSTA 안내를 넣어 두면 프로젝트를 바꾸는 요청은 GUSTA가 맡습니다([자동 호출](#맡기기-전에-확인할-설정)).

기획이 끝나면 터미널에서 `npx @haeram/gusta board`로 작업 목록을 확인하세요. 사용할 AI 도구나 브랜치를 아직 정하지 않았다면 대화창에 `/gusta init`을 입력하세요.

| 대화창에 입력할 내용 | GUSTA가 하는 일 |
| --- | --- |
| `/gusta` | **남은 작업을 바로 실행합니다.** 시작할 수 없으면 이유를 알려 줍니다. |
| `/gusta 날짜 필터를 지금 구현해 줘` | 기획 문서를 갱신하고 날짜 필터와 그 구현에 필요한 선행 작업만 진행합니다. |
| `/gusta review-code` | 코드를 수정하지 않고 개선할 점을 제안합니다. |

GUSTA는 작업별로 테스트하고 커밋한 뒤 변경 사항을 모아 통합 검사를 실행합니다. 보고서에는 검사 결과와 건너뛴 항목, 작업을 저장한 브랜치가 나옵니다.

**결정함**에는 AI가 대신 결정한 내용과 데이터 삭제 기준처럼 직접 정해야 할 문제가 남습니다. 터미널에서 `npx @haeram/gusta vibe inbox list`로 확인할 수 있습니다.

## 별미 — `/gusta-yammy`

뭘 해야 할지 모르겠다면, 스스로 개선하도록 시켜 보세요. 별미를 맛볼 수도 있습니다.

```text
/gusta-yammy
```

기획도 할 일 목록도 필요 없습니다. Yammy는 정해 둔 시간 동안 고칠 곳을 스스로 찾아, 개선안마다 브랜치를 따로 만들어 차려 놓습니다. 효과와 테스트 결과를 맛보고 마음에 드는 안만 고르세요. 고른 안만 검증을 거쳐 반영하고, 고르지 않은 안은 제품에 들어가지 않습니다.

```text
/gusta-yammy 30분 동안 느린 부분을 찾아서 개선해 줘
/gusta-yammy 후보 보여 줘
/gusta-yammy 2번만 반영해 줘
```

`/gusta 알아서 해 줘`처럼 대상을 정하지 않고 맡겨도 Yammy가 시작됩니다.

기본적으로 **최대 2시간 동안 성능 개선**을 시도합니다. 요청에 적은 시간은 그때만 적용됩니다. 기본 시간을 한 시간으로 줄이려면 `/gusta config yammy-hours 1`, 버그와 유지보수 문제까지 살펴보려면 `/gusta config yammy-level quality`를 쓰세요.

## 설치하기

Git과 Node.js 20 이상이 필요합니다. 터미널 명령은 한 번 설치하고, 스킬은 쓸 저장소의 최상위 폴더에서 설치하세요.

```bash
npm install -g @haeram/gusta@latest
gusta --version
gusta install
gusta check
```

전역 설치 없이 스킬만 쓰려면 `npx @haeram/gusta@latest install`을 실행하세요. 이 경우 셸에 `gusta` 명령은 추가되지 않습니다.

**VS Code** 1.106 이상에서 [GUSTA](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta)를 로컬에 설치하고 **F1 → GUSTA: Open Chat**을 실행하세요. 오른쪽에서 대화와 작업 관리를 시작할 수 있습니다. 빈 창에서는 먼저 폴더를 고르세요. **GUSTA: Show Sidebar**로 태스크 문서와 설정을 엽니다. SSH 연결에서는 원격 터미널의 셸 통합과 GUSTA CLI 0.23.5 이상이 필요합니다. [설치 및 업데이트 안내](vscode/README.md)를 참고하세요.

GUSTA는 구현할 때 별도의 Git 작업 폴더(worktree)를 만듭니다. 그곳에서도 스킬을 쓸 수 있도록 새로 설치한 `.claude/skills/`·`.agents/skills/`·`.agents/gusta/`의 파일을 확인하고 `.gusta-lock.json`과 함께 커밋하세요.

**기존 프로젝트**는 `/gusta update`(Codex는 `$gusta update`)로 이미 설치한 스킬을 갱신합니다. `agy` 등에서 쓸 공용 스킬을 추가하려면 `npx @haeram/gusta@latest install --agent shared`를 한 번 실행하세요. 공용 스킬만 설치할 때도 같은 명령을 씁니다. Codex는 공용 스킬을 읽으므로 이때 기존 Codex 설치본은 중복되지 않게 이동합니다. [설치 위치와 충돌 처리](docs/cli.md#설치-위치)를 확인하세요.

이제 **새 대화**를 열고 `/gusta`로 시작하세요. `agy`에서는 `/skills reload`로 다시 읽을 수도 있습니다. Codex 목록에는 `$gusta`와 `$gusta-yammy`만 보입니다. 특정 단계를 지정하려면 `$gusta sketch`처럼 입력하세요.

처음 실행하기 전에 [권한과 원격 저장 설정](#맡기기-전에-확인할-설정)을 확인하세요.

## 맡기기 전에 확인할 설정

`/gusta config`를 입력하면 현재 설정이 나옵니다. 아래 명령으로 설정을 바꾼 뒤에도 같은 방법으로 확인할 수 있습니다. 설정은 `spec/SETTINGS.md`에 저장됩니다.

| 항목 | 기본 동작 | 바꾸려면 |
| --- | --- | --- |
| 실행 권한 | 구현 세션은 대화창의 권한 설정과 별개로 승인이나 샌드박스 없이 명령을 실행할 수 있습니다(`permission-mode: bypass`). | 권한 제한 · `/gusta config permission-mode acceptEdits` |
| 원격 저장 | `push: false`여도 완료한 작업과 검토를 마친 Yammy 후보를 별도 원격 브랜치에 올립니다. CI가 실행될 수 있습니다. | 기본 병합 설정(`land-via: merge`, `push: false`)에서 자동 업로드 끄기 · `/gusta config session-push false` |
| 자동 호출 | `CLAUDE.md`나 `AGENTS.md`에 GUSTA 안내를 추가하면 프로젝트를 바꿀 때는 GUSTA를 먼저 쓰고, 질문에는 바로 답합니다. | 직접 부를 때만 쓰기 · `/gusta config auto-call false` |

**작업 브랜치 업로드를 꺼도** 세션 기록과 기획 문서는 따로 동기화합니다. [기획 커밋은 통합 브랜치에 바로 올라갈 수 있습니다.](docs/branching.md#브랜치-전략)

## 터미널에서 여러 도구에 맡기기

`gusta` 한 명령으로 시작하려면 한 번 설치하고 기본 도구를 고르세요. 예를 들어 [Antigravity CLI](https://antigravity.google/docs/install/?tab=cli)에 로그인하고 공용 스킬을 설치한 프로젝트에서 다음과 같이 실행합니다.

```bash
npm install -g @haeram/gusta@latest
gusta config set --global orchestrator agy
gusta run --dry-run
gusta
```

마지막 명령이 [터미널 화면](docs/cli.md#터미널-화면)을 엽니다. 홈에서 바로 요청을 입력하거나 Ctrl+O로 프로젝트를 찾으세요. 폴더 이름으로 검색하고 →로 들어가거나 Enter로 열 수 있습니다. Tab을 누르면 최근 프로젝트가 나옵니다. `gusta run`은 바로 `agy`에서 `/gusta`를 엽니다. `gusta run -- "다음 기능을 기획해 줘"`처럼 요청도 같이 보낼 수 있습니다. `gusta` 자리에 `npx @haeram/gusta@latest`를 써도 됩니다.

- **GUSTA에서 대화하기** · `claude`나 `codex`를 고르면 같은 화면에서 후속 질문을 이어갑니다. Ctrl+G로 두 에이전트에게 의견을 묻고 서로의 보고서를 검토하게 하거나, 결과를 조정자와 공유하세요. 도구 자체 화면은 `gusta run`으로 엽니다.
- **팀 작업 관리** · Ctrl+G에서 태스크와 작업자, 검토자, 배정 한도를 고르고 실행안을 확인한 뒤 승인하세요. 대화를 닫은 후에도 `gusta work monitor`로 진행 상황과 질문을 확인할 수 있습니다.
- **개발 도구에서 열기** · `claude`, `codex`, `agy`, `copilot`, `gemini`, `opencode` 중 설치한 도구를 고릅니다.
- **GUSTA 내장 대화에서 열기** · `google`은 `agy`의 Google 구독 로그인을, [`openrouter`](docs/cli.md#openrouter-연결)는 API 키와 모델을 사용합니다. 기존 태스크를 대상으로 탐색·구현·리뷰를 조정합니다.
- **일을 맡길 도구** · 어느 대화에서든 [같은 작업 명령](docs/cli.md#여러-에이전트에-맡기기)을 씁니다. 자동 실행과 한도 전환에는 `agents`에 정한 Claude Code·Codex를 씁니다. Google·OpenRouter는 작업별로 명시합니다.

### 프로젝트마다 설정 바꾸기

설정은 항목마다 **프로젝트 → 전역 → 기본값** 순으로 적용합니다. `gusta config`로 현재 값과 출처를 확인하세요. 아래 명령은 이 프로젝트에서 Codex를 선택하고, 값을 확인한 뒤 다시 전역 선택을 따르게 합니다.

```bash
gusta config set orchestrator codex
gusta config get orchestrator
gusta config unset orchestrator
```

전역값은 `~/.config/gusta/SETTINGS.md`에, 프로젝트 값은 `spec/SETTINGS.md`에 저장합니다. [저장 위치와 상속 규칙](docs/cli.md#설정-확인하기)을 확인하세요.

### 내장 대화 예시

내장 대화에서 `/board`로 태스크를 확인하거나 `/scout claude,google --context README.md 설치 안내에서 빠진 내용은?`으로 [병렬 탐색](docs/cli.md#여러-에이전트에-맡기기)을 제안하세요. 전송할 내용을 확인하고 `/approve`로 한 번 승인하거나 `/cancel`로 취소합니다. 조정자 설정과 작업자 배정은 별개입니다.

대화에 쓸 모델과 권한 모드를 추천받으려면 터미널에서 `npx @haeram/gusta agents`를 실행하세요.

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

[개발 흐름](docs/workflow.md) · [브랜치와 검증](docs/branching.md) · [오래 맡기기](docs/autopilot.md) · [병렬 작업](docs/parallel-work.md) · [Yammy](docs/self-improve.md) · [CLI](docs/cli.md) · [툴킷](docs/cli.md#툴킷) · [사용량 측정](docs/usage-measurement.md)

[변경 이력](CHANGELOG.md) · [기여하기](CONTRIBUTING.md) · [MIT 라이선스](LICENSE)
