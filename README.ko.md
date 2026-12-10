# GUSTA

[English](README.md) | **한국어**

> *Gustum usque sere, tuum aperi.*
> 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.

**코드 큐레이터를 위한 스펙 주도 개발(SDD) 프레임워크 — 취향을 가꾸고, 전시하세요.**

기획 초안도, 코드도, 검증도 이제 AI가 만듭니다. 사람에게 남은 일은 **무엇을 남길지 고르는 것**입니다. 무엇을 넣고 무엇을 뺄지, 어떤 결정을 받아들이고 어떤 결정을 돌려보낼지가 제품을 정합니다. GUSTA는 개발자를 코드를 치는 사람이 아니라, 취향을 기르고 좋은 스펙과 코드를 골라 배치하는 **큐레이터**로 봅니다. 제안·구현·검증은 AI가 만들고, 고르는 것은 사람입니다. 미리 잘 구상해 두면, 그다음은 알아서 돕니다.

라틴어 *gusta*는 "맛보라!", 스페인어 *me gusta*는 "내 마음에 든다"입니다 — 표어의 첫 글자를 모으면 G·U·S·T·A가 됩니다. GUSTA는 개발자 자신의 취향과 기준을 체계로 만드는 SDD 프레임워크입니다. Claude Code·Codex용 Agent Skills가 아이디어를 스펙으로 키우고 **요구사항 → 설계 → 작업 계획 → 구현 → 검증**을 한 흐름으로 이어, 각 단계의 결과를 다음 단계의 입력으로 넘깁니다. npm 패키지는 그 스킬을 여러 프로젝트에 설치하고 동기화하는 배포 수단일 뿐입니다.

## 왜 GUSTA인가

- **spec이 1급 문서입니다.** 결정은 SSOT에, 진행은 STATE에, 구현 계획은 태스크에 — 코드보다 먼저 바뀝니다. 구현 중 기획 공백이 보이면 코드로 임의로 확정하지 않고 spec으로 올립니다.
- **AI가 만들고, 당신이 고릅니다.** `/gusta-sketch`는 요구사항을 한 번에 받거나 한 줄 구상에서 시작해 대화로 아이디어를 함께 키우고, 정하지 않은 곳마다 추천안을 붙여 정한 것을 spec 문서와 태스크로 만듭니다. 말보다 보는 편이 빠른 선택은 와이어프레임이나 코드 프로토타입으로 보여 주고 고르게 합니다. 그다음 `/gusta-start`는 그 태스크를 묻지 않고 실행합니다 — 결정 지점마다 추천안으로 진행하고, 받았어야 할 질문과 고른 답을 **결정함**에 남깁니다. 돌아와서 고르기만 하면 됩니다. 결과 의미·공개 계약·검증 범위를 바꾸는 큰 변화는 스스로 적용하지 않고 제안으로 남깁니다.
- **구상해 두고 떠나도 됩니다.** `vibe loop`는 태스크마다 새 세션을 띄워 맥락이 쌓이지 않습니다. 태스크마다 도는 것은 변경 영향 단위 테스트와 빠른 검사뿐이고, 전체 스위트·push·CI는 마지막 마감 관문에서 한 번 — 그 길이는 어림이 아니라 실측입니다.
- **눈으로 보고 고릅니다.** sketch는 코드 전에 프로젝트의 UI 컴포넌트로 와이어프레임을 여러 장 빠르게 그립니다. 동작감·성능으로 정해야 하면 변형 2~6개를 실제 코드로 병렬 구현해 변형마다 포트 하나씩 띄우고, 고른 안은 태스크가 참고할 브랜치로 남깁니다. 디자인 모드는 화면을 보며 말하는 대로 코드를 바로 고칩니다.
- **가볍습니다.** 구현 세션은 태스크가 기대는 결정 블록만 담은 브리핑을 읽습니다. Claude Code와 Codex에서, Node가 아니어도(Python, Flutter, Go …) Git 프로젝트라면 동작하고 `npx`는 `node_modules`를 남기지 않습니다.

## 빠른 시작

**1. 설치.** 프로젝트에서 ([npm](https://www.npmjs.com/package/@haeram/gusta)):

```bash
npx @haeram/gusta@latest install    # 이후 업데이트도 같은 명령
```

또는 Claude Code나 Codex로 프로젝트를 열고 다음을 붙여 넣으세요.

```text
이 프로젝트에 GUSTA 스킬셋을 설치해줘. 의존성으로 추가하지 말고 npx로 실행해줘.
먼저 프로젝트의 실제 스킬 폴더를 대상으로 `npx -y @haeram/gusta@latest install --dry-run`을 실행해 설치 계획과 충돌 여부를 확인해줘.
기존 스킬과 충돌하면 덮어쓰지 말고 나에게 알려줘.
문제 없으면 `npx -y @haeram/gusta@latest install`로 설치한 뒤 `npx -y @haeram/gusta@latest check`로 검증해줘.
샌드박스가 npm 접속이나 `.codex` 같은 스킬 폴더 접근을 막으면 해당 명령의 실행 승인을 요청하고 재시도해줘.
승인이 불가능하면 로컬 터미널에서 프로젝트 루트로 이동해 실행할 명령 세 개를 알려줘.
```

**2. 새 세션을 시작합니다.** 설치된 스킬이 발견되도록 세션을 다시 엽니다.

**3. 구상하고, 실행합니다.**

```text
/gusta-sketch 태그 기능 만들자     ← 기획: 아이디어 → 와이어프레임 → 프로토타입 → spec 문서와 태스크
/gusta-start                     ← 그 태스크를 맡겨 실행
/gusta-start T012 T013 4시간 안에  ← 태스크 범위와 시간 한도
/gusta-start 알림을 하루 한 번 묶어 보내줘  ← 변경 요청: spec·태스크를 고치고 구현까지
```

`/gusta-sketch`는 대화로 아이디어를 구체화합니다. 네 단계로 진행하고, 어느 단계든 건너뛸 수 있습니다.

1. **아이디어** — 말로 넓히고 좁힙니다. 요구사항을 한 번에 주면 줄마다 어떻게 읽었는지 — 정함, 추천안을 붙인 공백, 기존 결정과의 충돌, 사용자가 정하기 전까지 `[?]`로 두는 민감 사항 — 를 해석표로 보여 주고 그것만 묻습니다.
2. **시각화** — 프로젝트의 UI 컴포넌트·디자인 토큰으로 와이어프레임을 여러 장 빠르게 그려 로컬 포트 하나에 띄웁니다. 남긴 안은 `spec/ideation/<slug>/`에 커밋됩니다.
3. **프로토타입** — 변형을 실제 코드로 병렬 구현해 변형마다 포트 하나씩 띄워 나란히 봅니다. 고른 안은 참고 브랜치 `sketch/<slug>`로 원격에 올라가고 이 checkout에는 반영되지 않으며, 그 구현을 쓰는 태스크가 이 브랜치를 가리킵니다.
4. **문서화** — 정한 것을 spec 문서(ARCH·SSOT)와 태스크로 만들어 spec만 담은 커밋으로 기획 브랜치에 올립니다.

라운드마다 첫 줄에 진행 줄이 보이고, 단계가 끝날 때 이 단계 계속 / 다음 단계 / N단계로 건너뛰기 / 여기서 멈춤 중에 고릅니다. 진행은 단계를 마칠 때만 `spec/ideation/<slug>.md`에 저장되므로, 다른 기기에서 `vibe plan-sync` 뒤 `/gusta-sketch <slug>`로 마친 단계 다음부터 이어 갑니다. "이 부분은 괜찮은데 나중에 다시 고민하자"처럼 미룬 것도 거기에 남습니다. 제품 코드는 고치지 않으며, 새 프로젝트면 `spec/`과 아키텍처부터 잡습니다.

`/gusta-start`는 묻지 않습니다. 대상 태스크, 순서와 병렬 여부, 마감, 검증 단계, land/push 설정, 다른 세션·기기가 잡은 태스크(건너뜀 — 아직 push 안 된 진행도 보입니다), 결정함 수를 보여 주고 바로 시작합니다. 태스크마다 커밋하고, 끝난 작업은 마지막에 `spec/SETTINGS.md`대로 한 번 반영합니다(기본은 push하지 않음). 변경 요청과 함께 부르면 SSOT를 고치고 태스크를 만든 뒤(요청에 적은 것은 사용자 결정, 빈 곳은 추천안으로 정해 결정함에 남김) 같은 방식으로 구현·검증·반영까지 합니다. 요청도 실행할 태스크도 없으면 멈추고 `/gusta-sketch`부터 하라고 안내합니다.

## 핵심 개념

### 흐름

| 단계 | 사람 | GUSTA |
| --- | --- | --- |
| `/gusta-sketch` | 원하는 것을 말하고 남은 질문에 답합니다. 봐야 정해지면 와이어프레임·프로토타입에서 고릅니다 | 단계별로 아이디어를 구체화해 ARCH·SSOT와 태스크를 쓰고 기획 브랜치에 올리며, 미룬 구상은 `spec/ideation/`에 남깁니다 |
| `/gusta-start` | 없음 — 자리를 비워도 됩니다 | 태스크를 묻지 않고 실행하고, 추천안으로 정하고, 태스크마다 커밋하고, 마감 관문 뒤 한 번 반영합니다 |
| 돌아와서 | 결정함과 보고서를 봅니다 | 승인한 줄은 지웁니다(`/gusta-start inbox 정리`). 결정을 바꾸려면 `/gusta-sketch`로 |

실행은 사람을 기다리지 않습니다. 과금·데이터 삭제·개인정보·보안 정책, 되돌리기 어렵거나 프로젝트 밖에 영향을 주는 일(force push, 브랜치 삭제, 배포·게시 등)만 주차하고 다른 태스크를 계속합니다.

### `spec/` 폴더

| 경로 | 담는 것 |
| --- | --- |
| `STATE.md` | 관제탑: 설정·SSOT rev 현황·태스크 보드·next |
| `FORMAT.md` | 모든 spec 문서의 압축 표기 규칙 |
| `SETTINGS.md` | (선택) 패키지 동작 설정(브랜치 전략 등) — 없는 키는 기본값 |
| `ideation/` | 스케치의 단계 기록·남긴 와이어프레임·미룬 구상 — `done/`은 나중에 SSOT 반영을 마친 문서 보존 |
| `ssot/` | 도메인별 단일 진실 공급원 — 결정과 근거만, `rev`로 변경 추적 |
| `tasks/` | 남은 태스크 — `done/`은 완료 태스크를 역사 기록으로 보관 |
| `review/` | (선택) 코드·자율 개선 finding |
| `reports/` | (선택) `/gusta-start` 실행 보고서 |
| `kits/` | (선택) 설치한 툴킷: 설치 기록·설치 때 고정한 답·툴킷 파일 |

실행 중 세션과 선점·결정함·아직 반영 안 된 완료 태스크·log는 `spec/`이 아니라 조정 전용 브랜치(기본 이름 `gusta`)의 `SESSIONS.md`에 있습니다. 코드와 히스토리를 공유하지 않고 작업 브랜치에 병합되지 않으며, `vibe` 명령만 읽고 씁니다. 같은 clone의 worktree끼리는 즉시 보이고, 원격이 있으면 CLI가 그 브랜치만 올려서 다른 기기의 아직 push 안 된 진행까지 보입니다([조정 브랜치](docs/branching.md#조정-브랜치)).

spec 문서는 영어 압축 표기로, 인터뷰·질문·보고는 사용자 언어로 씁니다.

### 직접 부르는 스킬

| 스킬 | 하는 일 |
| --- | --- |
| `/gusta-sketch` | 기획. 아이디어·와이어프레임·코드 프로토타입·문서화의 네 단계(각각 건너뛸 수 있음)로 대화하며 공백에 추천안을 붙이고, spec 문서와 태스크를 기획 브랜치에 올림. 마친 단계는 저장돼 어느 기기에서든 이어 가고, 미룬 구상은 `spec/ideation/`에 기록 |
| `/gusta-start` | 실행. 실행 정보를 보여 준 뒤 있는 태스크를 묻지 않고 실행 — 태스크별 커밋, 결정함·보고서, 마감 관문. 변경 요청을 주면 기획(SSOT·태스크)부터 하고 그 태스크를 실행. 실행할 것이 없으면 멈추고 `/gusta-sketch` 안내 |
| `/gusta-design-mode` | 실시간 디자인: 화면을 보며 말하는 대로 코드만 고치고, 디자인이 끝났다고 하면 테스트 후 커밋 하나 |
| `/gusta-self-improve` | 전용 worktree·세션 브랜치에서 개선 제안을 승인하고 검토된 결과를 공동 후보로 검수·통합 — PR 없음 |
| `/gusta-self-improve-remote` | 한 번 위임한 범위·예산 안에서 문제를 찾아 측정·구현·독립 검토 후 PR |
| `/gusta-improve` | 큰 개선(대규모 리팩터링, self-improve가 사람 판단으로 미룬 일)을 가설 변형으로 만들어 같은 작업을 변형마다 돌려(`vibe ab bench`) 토큰·시간·검사 통과를 비교하고, 고른 안을 기획으로 넘김 |
| `/gusta-create-toolkit` | 이 프로젝트가 헤매며 알아낸 것(나중 태스크가 다시 고친 태스크, 바뀌거나 기각된 결정, 맡김이 정하며 버린 대안)을 근거로, 다른 프로젝트가 같은 것을 한 번에 구현할 태스크 묶음(툴킷 패키지)을 새로 씀. 실을 교훈은 사용자가 고르고, 이 프로젝트는 읽기만 함 |
| `/gusta-init` | 미정인 설정(브랜치 전략, 자동 버전 관리, CLAUDE.md·AGENTS.md의 gusta 안내 블록)만 묻고 `spec/SETTINGS.md`에 저장 |
| `/gusta-preference` | `spec/SETTINGS.md`를 표로 보여 주고, 말한 값만 바꿈 |
| `/gusta-update` | 스킬 재설치와 `spec/` 이관을 검증하고 프로젝트의 브랜치·push 설정대로 반영 |
| `/gusta-send-issue` | 세션 끝에 GUSTA 스킬·CLI가 어떻게 동작했는지 돌아보고, 익명화한 개선 사항을 보여 준 뒤 확인하면 [hetarho/gusta](https://github.com/hetarho/gusta/issues)에 이슈로 올림 |

나머지 10종 — `gusta-create-architecture`, `gusta-create-ssot`, `gusta-update-ssot`, `gusta-create-task`, `gusta-implement-task`, `gusta-review-code`, `gusta-doc-review`, `gusta-review-task`, `gusta-manage-work`, `gusta-create-narrative` — 은 `/gusta-sketch`·`/gusta-start`가 부르는 내부 스킬입니다. 숨기지는 않아서, 리뷰 스킬(`gusta-review-code`·`gusta-doc-review`)과 `gusta-create-narrative`는 "리팩토링할 데 있는지 코드 점검해줘"처럼 말해도 동작합니다.

### 핵심 CLI

```bash
npx @haeram/gusta@latest install            # 스킬 설치·업데이트
npx @haeram/gusta check                     # 설치본이 패키지와 같은지 확인
npx @haeram/gusta agent-block               # CLAUDE.md·AGENTS.md의 gusta 블록 갱신 (agent-block이 true일 때만)
npx @haeram/gusta lint                      # spec/이 FORMAT 불변식을 지키는지 검사
npx @haeram/gusta vibe status --tag k3f9    # 다른 기기의 세션·남은 일·추천 경로
npx @haeram/gusta vibe sketch serve tag-filter   # .tmp/sketch/tag-filter/의 와이어프레임을 로컬 포트 하나로
npx @haeram/gusta vibe brief T012           # 태스크가 기대는 결정 블록
npx @haeram/gusta vibe loop --tag k3f9 --json    # 맡긴 실행: 단위마다 새 세션, 태스크 run:대로 SETTINGS agents 안에서
npx @haeram/gusta vibe push                 # 끝난 작업을 spec/SETTINGS.md대로 반영
npx @haeram/gusta vibe settings --set usage-measurement=true  # 사용량·캐시 측정 켜기 (기본 false)
npx @haeram/gusta work run --work feature --json  # 병렬 워커와 리뷰어, dispatch마다 태스크 run:대로
```

측정을 켜면 추가 모델 호출 없이 로컬 JSON과 완료 요약을 남깁니다. 네이티브 Claude 대화는 정확한 세션의 시작/마감 훅으로 별도 측정하며, 알 수 없는 값은 unknown으로 표시합니다. 캐시 적중률만으로 절감을 입증할 수 없고 USD는 구독 한도가 아닙니다. [측정 범위와 집계 규칙](docs/usage-measurement.md)을 확인하세요.

### 툴킷

툴킷은 `toolkit.json` 매니페스트와 ID 없는 태스크 템플릿을 담은 폴더입니다. 설치하면 `/gusta-start`가 맡아 실행하는 일 묶음이 됩니다.

```bash
npx @haeram/gusta toolkit add ./sample-kit --answers answers.json   # 설치: 태스크, spec/kits/<name>/, 기획 커밋 1개
npx @haeram/gusta toolkit status                  # 버전·태스크별 상태·산출물·secret 유무·사용액/상한
npx @haeram/gusta toolkit update ./sample-kit     # 새 버전: 시작하지 않은 태스크만 다시 씀
npx @haeram/gusta toolkit remove sample-kit       # 시작하지 않은 태스크 제거, 시작·완료한 것은 보존
npx @haeram/gusta toolkit harvest --match <낱말>   # 제작자: 이 프로젝트에서 고쳐 쓰고 기댄 흔적과 맡김이 버린 대안(읽기 전용) — 결정을 알면 --ref <결정 ID>, 범위 없이 실행하면 도메인별 요약
npx @haeram/gusta toolkit manifest                 # 제작자: toolkit.json의 모든 항목, 템플릿 섹션, 자리표시자
npx @haeram/gusta toolkit lint ./sample-kit --source .   # 제작자: 매니페스트·템플릿·자리표시자·채우지 않은 골격 자리 검사, 원본 프로젝트의 것(ID·경로·이름)이 남았는지
npx @haeram/gusta toolkit verify ./sample-kit     # 제작자: 표본 프로젝트 사본에 설치해 끝까지 실행
```

툴킷은 `/gusta-create-toolkit`으로 만듭니다. 완료 태스크를 옮기는 것이 아니라, 겪은 시행착오를 "먼저 한 것 → 왜 틀렸나 → 지금 되는 방식 → 그 실수를 잡는 검사"로 정리해 처음 하는 세션이 같은 곳에서 헤매지 않을 태스크를 새로 씁니다. lint는 파일을 하나씩만 보므로, 통과한 초안은 패키지만 받은 새 세션이 읽어 구현을 막는 것(어디서도 주지 않는 입력, 서로 어긋나는 두 곳, 따를 수 없는 지시)이 없을 때까지 고칩니다. 실제 실행은 패키지에 든 표본 프로젝트에서 도는 `toolkit verify`입니다.

`add`는 툴킷의 intake 질문을 한 번만 묻고(터미널, 또는 `--answers`) 답을 `spec/kits/<name>/INTAKE.md`에 고정합니다. 맡긴 세션은 묻지 않고 그 답을 읽습니다. 태스크 번호는 로컬 최댓값이 아니라 기획 브랜치의 예약에서 받습니다. secret 값은 저장소에 들어가지 않습니다: 기기의 `<config home>/gusta/secrets/<project key>/<name>.env`에만 두고, spec에는 변수 이름과 제공 여부만 남깁니다. 맡긴 loop는 그 값을 단위 세션의 환경변수로만 넘기고, 단위가 값을 저장소에 쓰면(커밋이든 아니든) 그 작업을 이 기기의 로컬 ref로 떼어 내고 태스크를 주차합니다 — 아무것도 push·반영되지 않습니다. 지출 상한(`spendCap`)에 닿은 툴킷의 태스크는 더 시작하지 않습니다. 판매·결제·라이선스 발급은 GUSTA가 하지 않습니다: 매니페스트의 `commerce`는 적힌 대로 보여 주기만 하고, 선택 항목인 `hooks.license-check` 명령이 설치를 거절할 수 있습니다(`gusta toolkit --help`).

## 문서

| 문서 | 내용 |
| --- | --- |
| [개발 흐름](docs/workflow.md) | 철학, 핵심 원칙, 전체 스킬, `spec/` 구조, sketch(네 단계·프로토타입), start, 디자인 모드, 설정 |
| [브랜치·검증](docs/branching.md) | `land` · `land-via` · `push` · `deploy` · `plan` · `version`, 조정 브랜치(`coord`), 단계별 검증과 마감 관문 |
| [오래 맡기기](docs/autopilot.md) | `vibe loop`로 오래 맡기기, `vibe brief` 결정 브리핑 |
| [병렬 작업](docs/parallel-work.md) | 작업 묶음, 줄기(lane), 세션 여러 개, 워커·리뷰어 |
| [자가 개선](docs/self-improve.md) | `gusta-self-improve`, `gusta-self-improve-remote` |
| [CLI](docs/cli.md) | 설치 옵션, 전체 명령, 기존 프로젝트 이관 |
| [기여하기](CONTRIBUTING.md) | 저장소 개발과 릴리스 |

버전별 변경은 [CHANGELOG](CHANGELOG.md), 이전 설계 기록은 [docs/history](docs/history/)에 있습니다.

## 라이선스

[MIT](LICENSE)
