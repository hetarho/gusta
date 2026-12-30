# CLI와 설치

[홈페이지](https://gusta.haeram.me/ko/) · [README](../README.ko.md) · [개발 흐름](workflow.md) · [브랜치·검증](branching.md) · [오래 맡기기](autopilot.md) · [병렬 작업](parallel-work.md) · [자가 개선](self-improve.md) · **CLI**

## 터미널 화면

기본 화면은 영어입니다. 터미널에서는 **Language → 한국어** 또는 `gusta language ko`를 사용하세요. VS Code는 오른쪽 채팅 상단에서 언어를 별도로 선택합니다. 기획 문서 언어는 프로젝트 설정을 따릅니다.

- **Ctrl+N**으로 새 대화를 만들고 **Ctrl+R**로 이전 대화를 엽니다. **Ctrl+P**로 제공자를 변경하면 같은 기기의 같은 프로젝트에서 대화 목록과 문답을 유지합니다. 캐시는 이어지지 않으며 다음 질문을 보낼 때 최근 문답이 전달됩니다. 새 대화를 열면 이전 문답은 전달하지 않습니다.
- **Tab**으로 채팅 메뉴를 열고 **Ctrl+G**로 구현을 맡기세요. 작업 범위를 확인한 다음 실제 배정을 승인합니다. [터미널 안내](terminal.md)
- **Choices**에서 스케치, 쇼케이스, 이전 실행이 저장한 Yammy 후보를 고르세요. 맞는 안이 없으면 직접 묻거나 모두 버리고 새 후보를 받거나 기획을 끝낼 수 있습니다. 다른 기기에서는 같은 저장소의 **Choices**를 새로 고치거나 `gusta choices serve`로 브라우저를 여세요. [동기화와 정리](choices.md)
- 새 버전이 있으면 홈에 **F2** 안내가 나타납니다. 업데이트를 선택하면 지원되는 전역 npm 설치를 갱신합니다. 적용하려면 `gusta`를 다시 실행하세요. `GUSTA_NO_UPDATE_CHECK=1`로 조회를 끌 수 있습니다.

터미널에서 `npm install -g @haeram/gusta@latest` 후 `gusta`를 실행하세요. [VS Code 확장](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta)에서는 **GUSTA: Install or Update Global CLI**를 선택하세요. 처음에 언어와 도구, 권한을 고르고 `gusta setup`으로 다시 설정합니다.

상위 폴더에서 `gusta new` 또는 **Actions → 새 프로젝트**로 시작하세요. `gusta projects list`에서 장비에 등록된 프로젝트와 각 업데이트 브랜치를 확인할 수 있습니다. [전역 설치, 문서 계층과 이관](global-workflow.md)

`gusta taste show --defaults`로 제품 가치와 확정 원칙을 확인하세요. `gusta taste show`에는 가설과 최근 선택도 나옵니다. 기존 프로젝트에는 `gusta taste init`으로 문서를 추가합니다. [제품의 방향과 취향](vision-and-taste.md)

![프로젝트의 작업 현황과 메뉴를 보여 주는 GUSTA 터미널](../site/assets/img/gusta-terminal.png)

대화형 터미널에서 `gusta`를 입력하면 창 크기에 맞춰 전체 화면으로 열립니다. 홈에서 바로 요청을 입력하거나 방향키와 Enter로 메뉴를 선택합니다. `/`를 입력하면 명령을 찾을 수 있습니다. Esc는 입력 취소 또는 이전 화면입니다. Ctrl+C는 응답 중에는 중단, 그 외에는 종료입니다.

**프로젝트 열기**는 홈에서 Ctrl+O 또는 `/open`입니다. 이름 일부를 입력해 목록을 좁히고 ↑↓로 선택합니다. →는 하위 폴더로, ←는 상위 폴더로 이동합니다. Enter로 선택한 폴더를 열고, Tab으로 최근 프로젝트와 폴더 목록을 오갑니다. 경로를 아는 경우 Ctrl+L로 직접 입력할 수 있습니다.

직접 선택한 프로젝트의 경로만 최대 10개까지 `~/.local/state/gusta/recent-projects.json`에 저장합니다. `XDG_STATE_HOME`이 절대 경로면 그 아래에 저장합니다. 최근 목록에서 Delete로 항목을 지울 수 있습니다. 프로젝트 파일은 그대로 유지됩니다.

- **설정**에서 `orchestrator`를 고르고 Enter로 저장합니다. Tab은 프로젝트와 전역을 전환합니다. 키를 선택한 뒤 상속 복원을 고르면 해당 범위의 값만 지웁니다.
- **스킬 설치**는 변경 건수를 보여 준 뒤 확인을 받습니다. **작업 보드**에서 Enter로 태스크의 선행 작업과 원문을 열고 ↑↓·Page Up·Page Down으로 읽습니다. Esc로 목록의 같은 위치에 돌아옵니다.
- **대화 시작**에서 Claude·Codex·Antigravity(agy)와 GUSTA 화면 안에서 대화합니다. 답변이 길면 Page Up·Page Down으로 읽습니다. Esc로 응답을 중단하거나 홈으로 돌아갑니다. 기존 기록을 남기고 새 대화를 시작하려면 Ctrl+N을 누릅니다. `/clear`는 현재 대화 기록을 지웁니다.
- Claude·Codex·agy는 설치된 CLI를 비대화형으로 호출합니다. 기본 대화에는 프로젝트 스킬이 없어도 됩니다. 후속 질문은 같은 세션으로 이어지며 각 CLI의 기록 설정이 적용됩니다. 조정자가 GUSTA 스킬을 골라 진행하고, 바이패스 권한이면 하위 에이전트를 직접 띄웁니다. 도구 자체의 대화형 권한 창과 기능이 필요하면 `gusta run`으로 직접 여세요. 공용 스킬 전용 도구는 기존처럼 해당 도구의 화면을 엽니다.

### 다른 에이전트와 협업하기

VS Code에서는 **조정자 선택**에서 도구와 모델을 고릅니다. Claude·Codex·agy의 모델 목록은 프로젝트가 있는 컴퓨터에서 읽습니다. agy는 `agy models`의 이름에서 에포트 접미사를 뗀 모델을 보여 줍니다. 기본값을 쓰거나 모델 ID를 직접 입력해도 됩니다. 도구, 모델 또는 권한을 바꾸면 작성 중인 입력은 남고 새 대화가 열립니다. SSH 연결에서 모델, 조정자 권한과 작업자 요청을 쓰려면 원격 CLI도 0.23.7 이상으로 업데이트하세요.

**Yammy**는 대화에서 선택한 Claude·Codex·agy 모델로 실행합니다. 탐색·구현·검토는 프로젝트의 `agents` 설정을 따릅니다.

Claude·Codex·agy는 **조정자 권한**에서 이번 대화의 권한을 확인하고 **선택 완료**를 누릅니다. 처음에는 프로젝트의 `permission-mode`가 선택되어 있고, 별도 설정이 없으면 바이패스입니다. 입력창 아래에서 현재 권한을 확인하고 바꿀 수 있습니다.

- **바이패스**에서는 브랜치 전환처럼 직접 요청한 일과 조사·구현·검토 에이전트 시작을 조정자가 현재 작업 공간에서 실행합니다. 명령마다 확인하지 않으며 프로젝트 밖의 파일과 네트워크에 접근할 수 있습니다. 신뢰하는 격리 환경에서만 사용하세요.
- **편집**은 Claude의 `acceptEdits`, Codex의 `workspace-write`, agy의 샌드박스 안 `accept-edits`로 실행합니다. 일부 명령은 거부될 수 있습니다. 하위 에이전트를 띄우려면 바이패스가 필요합니다.
- **읽기 전용**은 조정자가 프로젝트를 읽고 답하며 계획을 세웁니다. 조정자 권한은 아래 병렬 작업의 권한과 별개입니다.

- 구현은 대화에서 조정자에게 맡깁니다. 조정자는 시작 전 범위(태스크·배정 도구·배정 한도)와 사용량을 알리고 답을 기다립니다. 작업자는 각각 분리된 공간에서 맡은 태스크를 수정하고 검토와 검사를 거칩니다. **작업** 탭은 남은 태스크를 의존 순서로 보여 주고 지금 시작할 수 있는 태스크를 맨 위에 둡니다.
- 조사도 말로 요청합니다. 조정자가 프로젝트 `agents` 설정에 따라 읽기 전용 탐색자를 띄우고 결과를 정리합니다.

홈에서 **에이전트 협업**을 선택하거나 대화 중 Ctrl+G를 누르면 진행 확인, 결과 종합, 실행 계획 현황, 도구 상태 메뉴가 열립니다. 대화에서 `/agents`로 도구 상태를 확인합니다.

1. 조정자가 범위를 보여 주면 대화로 답합니다. 바꿀 점도 말로 전합니다.
2. `/share 의견이 다른 부분과 추천안을 정리해 줘`처럼 입력해 직전 로컬 결과를 조정자에게 보냅니다. 자동으로 전달하지 않습니다.
3. 터미널에서는 **Ctrl+G → 진행 확인**에서 실행 계획, 작업 기록과 작업자의 질문을 봅니다. 답변이나 중단을 고른 뒤 실행안을 읽고 Ctrl+G에서 승인합니다. 조정자를 끈 상태에서도 진행을 볼 수 있습니다.
4. 총 배정 한도는 작업과 검토, 재시도를 합친 횟수이며 토큰이나 결제 금액과 다릅니다. 한도에 도달하면 현재 결과를 확인하고 조정자에게 재개를 요청하세요.
5. `/monitor <묶음>`으로 담당자와 검토 결과를 봅니다. `/reply <묶음> <태스크> <답변>`으로 질문에 답하거나 `/stop <묶음>`으로 중단을 요청합니다. [작업 상태와 답변 대기](parallel-work.md#실행-중인-팀-보기)도 참고하세요.

- `gusta tui --target <경로>`로 특정 프로젝트를 열 수 있습니다. `gusta tui --chat`은 대화 입력창부터 엽니다. 파이프와 자동화에서 기존 명령은 화면을 띄우지 않습니다.

## 조정자 선택

Claude Code·Antigravity CLI(`agy`)의 `/gusta`, Codex의 `$gusta`, 그 밖의 호환 도구에서 연 `gusta` 스킬은 부른 대화가 조정자다. 다른 도구를 터미널용으로 설정해도 대화를 옮기지 않는다. 스킬에서 쓰는 `gusta vibe …`, `gusta work …`, `gusta board` 등은 그대로 실행한다.

터미널에서 `gusta`를 바로 쓰려면 `npm install -g @haeram/gusta@latest`로 설치하고 `gusta --version`을 확인한다. `gusta install`은 현재 프로젝트에 스킬을 설치하고 장비 목록에 등록한다. Bash에서 명령을 찾지 못하면 `command -v gusta`로 경로를 확인하고 현재 Node 환경의 `$(npm prefix -g)/bin`이 PATH에 있는지 확인한다. [전역 또는 프로젝트 설정](#설정-확인하기)에서 `orchestrator`를 하나 선택한다.

| `orchestrator` | `gusta run` | 필요한 프로젝트 스킬 |
| --- | --- | --- |
| `claude` · `codex` | Claude Code의 `/gusta` · Codex의 `$gusta` | `--agent claude` · `--agent codex`(공용 설치도 가능) |
| `agy` | [Antigravity CLI](https://antigravity.google/docs/skills/)의 `/gusta` | `--agent agy`(공용 설치) |
| `copilot` · `gemini` · `opencode` | 각 CLI에서 GUSTA 스킬로 시작하는 대화 | `--agent shared` |
| `off` | 조정자 선택 안내 | 없음 |

공용 스킬은 [Gemini CLI](https://geminicli.com/docs/cli/skills/), [GitHub Copilot](https://docs.github.com/en/copilot/concepts/customizations/agent-skills), [OpenCode](https://opencode.ai/docs/skills/) 등 `.agents/skills`를 읽는 제품에서 직접 열 수도 있다. 제품마다 호출 문법이 다르므로 목록에서 `gusta`를 선택하거나 “gusta 스킬로 기획해 줘”라고 요청한다. `agy`는 `/skills reload` 후 `/gusta` 또는 `/gusta-yammy`를 쓴다.

```bash
gusta config set orchestrator codex
gusta run --dry-run
gusta run -- "다음 기능을 함께 기획해 줘"
gusta
```

- Claude·Codex·agy에서 `gusta run`은 설정된 CLI에 인자 없는 진입 스킬을 넘긴다. 남은 작업을 바로 시작할 수 있다. `gusta run -- <요청>`은 같은 스킬에 요청을 넘긴다. `run --target <경로>`로 프로젝트를 지정할 수 있다.
- `gusta run --model <ID>`는 이번 Claude, Codex 또는 agy 대화에 모델을 지정합니다.
- `gusta run --dry-run`은 조정자와 진입 방식, 선택한 모델 또는 스킬 경로를 JSON으로 보여 준다. 모델은 호출하지 않는다. `gusta --help`는 설정과 관계없이 도움말만 보여 준다.
- 기본값 `off`에서는 대화 시작 전에 조정자를 고른다. 설정한 도구나 스킬이 없으면 다른 도구로 전환하지 않는다.
- Claude·Codex·agy는 각 CLI의 로그인·대화형 권한 설정을 사용한다. 자동 작업 배정과 사용량 전환은 별도의 [`agents` 정책](#agents-정책)을 따른다.

### Antigravity CLI(agy) 사용

[Antigravity CLI](https://antigravity.google/docs/install/?tab=cli)를 설치하고 `agy login`으로 로그인한다. `agy models`로 모델을, 지원되는 버전에서는 `agy usage`로 한도를 확인한다. [Google AI Pro·Ultra의 CLI 한도와 추가 크레딧](https://antigravity.google/pricing)은 로그인한 계정 설정을 따른다. GUSTA가 구독 등급이나 잔여량을 확인하지는 않는다.

```bash
gusta vibe settings --set orchestrator=agy
gusta agents policy --set "Use agy first, then claude. Switch at 80% usage." --tools agy,claude --switch 80
gusta run --dry-run
gusta
```

- agy는 저장된 로그인을 사용한다. GUSTA는 API 키·ADC 관련 환경 변수(`GOOGLE_API_KEY`·`GEMINI_API_KEY`·`GOOGLE_APPLICATION_CREDENTIALS`·`AGY_ADC_AUTH`)를 agy에 넘기지 않는다.
- `agents` 정책이 쓰는 도구에 들면 Claude·Codex와 같이 자동 배정과 한도 전환에 쓰인다. 쓰는 역할은 agy 샌드박스 안의 편집 또는 바이패스로, 탐색과 리뷰는 읽기 명령만 허용한 계획 모드로 실행한다.
- `headless-mcp: isolate`가 agy 세션의 MCP 서버까지 막는지는 확인되지 않았다.

```bash
gusta work scout --provider agy --prompt-file question.md --dry-run
gusta work run --work feature --providers agy,codex --reviewer-provider claude --dry-run
```

### GUSTA 내장 대화

`gusta`를 열고 **설정 → orchestrator**에서 Claude, Codex 또는 agy를 선택한다. VS Code에서는 **F1 → GUSTA: Open Chat**을 실행한 뒤 입력창 아래에서 이번 대화의 조정자를 선택한다. 기본 대화에는 별도 프로젝트 스킬 설치가 필요 없다. 요청 없이 열면 입력 전에는 모델을 부르지 않는다.

- 자연어로 질문하거나 기획·조사·구현·검토를 요청한다. 조정자가 GUSTA 진입 스킬로 할 일을 고른다. 바이패스 권한의 조정자는 하위 에이전트를 띄우기 전 범위와 사용량을 밝히고 답을 기다린다. 모델이 셸 명령이나 검증 명령을 대화 명령으로 지정할 수 없다.
- `/agents`, `/board [묶음]`, `/status [묶음]`, `/monitor [묶음] [태스크]`는 로컬 조회다. `/reply <묶음> <태스크> <답변>`과 `/stop <묶음>`은 미리보기를 보여 주고, `/approve`로 한 번 실행하거나 `/cancel`로 버린다. VS Code에서는 승인과 취소 버튼을 사용한다.
- 대화 하나는 조정자 세션 하나다. `/gusta-yammy`를 포함한 모든 메시지가 그 세션을 이어 가고 대화 기록에 남는다. 조정자를 바꾸거나 다른 클라이언트 때문에 세션이 낡으면 저장한 기록에서 잇는다. 설정은 사용자가 대화에서 요청할 때만 바꾼다.
- VS Code에서 대화가 `vibe yammy open`으로 다시 연 이전 후보 실행이 아직 도는 동안에는 입력창 대신 상태 띠(마감 시각·저장·보류 후보 수·현재 단계)와 **Stop**을 보인다. 대화를 다시 열어도 같다. Stop은 Yammy 실행을 닫고 그 실행이 시작한 작업을 멈추며 저장한 후보는 남긴다. 실행이 끝나면 요약 카드를 보이고, 다음 메시지가 그 결과를 조정자에게 전한다. 기다리는 동안 모델은 부르지 않는다.
- 탐색과 작업을 맡은 도구는 모두 프로젝트를 직접 읽는다. 실행기는 백그라운드에서 돌고 대화를 종료해도 유지된다.
- 조정자에는 입력한 질문과 최근 대화를 보낸다. 로컬 조회와 실행 결과는 `/share [질문]`으로 직전 결과를 직접 공유할 때만 조정자에게 전달한다. 공유 전에 표시된 내용을 확인한다.
- `/usage`는 조정자의 정상 응답 수를 보여 준다. `/clear`는 메모리 대화와 대기 중인 제안을 지운다. `/help`로 명령을 확인하고 `/exit`로 마친다. 터미널에서 Ctrl+C로 진행 중인 모델 요청을 중단할 수 있다. 승인 없이 끝난 제안은 폐기한다.

## 여러 에이전트에 맡기기

스킬에서 시작한 대화와 터미널에서 연 대화가 같은 `work` 명령을 사용한다. `work doctor --json`으로 설치된 CLI(claude·codex·agy)와 필수 옵션 지원 여부를 확인한다. 로그인 상태와 모델은 `gusta agents`로 본다. 구독 등급과 모델별 접근 권한은 검사하지 않는다.

### 병렬 탐색

```bash
gusta work scout --prompt-file question.md --providers claude,codex --parallel 2 --dry-run
gusta work scout --prompt-file question.md --providers claude,codex --parallel 2
```

`--difficulty hard`는 모듈을 가로지르는 설계 판단이 필요하거나 앞선 탐색 답이 부족할 때 붙인다. `--dry-run`은 슬롯마다 도구·모델·에포트를 보인다.

`--kind <종류>`는 [점수](#일의-종류와-점수)를 매길 일의 종류다(기본 `search`).

`--prefer <도구>[/<모델>][@<에포트>]`는 [조정자의 선호](#조정자의-선호----prefer)다. 빈손인 탐색을 다시 돌릴 때도 따르되, 빈손이었던 조합은 피한다.

`--effort low|medium|high|xhigh|max|ultra`는 탐색을 그 에포트로만 돌린다. `--providers`의 모든 슬롯에 적용한다.

- 모델은 `--model`, 없으면 에포트를 고정하지 않았을 때의 모델이다: `agents-models`에서 고른 모델, 난이도의 계열, 도구 자체 설정(모델을 넘기지 않는다). `--difficulty`와 함께면 계열은 난이도, 에포트는 `--effort`다.
- 그 모델이나 계열이 에포트를 받지 않으면 어떤 세션도 시작하기 전에 도구·모델·받는 에포트를 알리고 거절한다. 다른 에포트·모델·계열로 바꾸지 않으며, `--providers`의 한 슬롯만 못 받아도 전체를 거절한다.
- 도구를 지정하지 않았으면 그 에포트를 받는 정책의 다음 도구로 돌고, 받는 도구가 없으면 거절한다.
- 도구 자체 설정은 목록의 어느 모델도 받지 않을 때만 거절한다. 모델 목록을 읽을 수 없는 도구에는 적은 대로 넘긴다(Claude·agy의 `ultra`는 `max`로 돌고 그렇게 표시한다).

실패하거나 `summary`가 빈 탐색은 그 조합을 피해 남은 `--timeout-ms` 안에서 한 번 더 돈다: 같은 수준 이상의 다른 도구나 같은 도구의 더 높은 수준이다. 그런 조합이 없으면 다시 돌리지 않고 이유를 함께 보고한다. 사용량·속도 한도로 실패했으면 그 한도를 기록하고 한도 밖의 다음 계정·도구로 돈다. 결과의 `earlier`가 답하지 못한 조합과 오류이고, 둘째도 실패하면 두 오류를 함께 보고한다. 중단됐거나 시간이 끝났거나 도구·모델·에포트를 지정한 탐색(`--providers`에 적은 도구 포함)은 다시 돌리지 않는다.

`--providers`는 순서대로 번호를 부여한다. 같은 도구를 반복할 수 있다. 최대 동시 실행 수는 `--parallel`(기본 3, 최대 8)로 제한한다. 각 세션이 독립적으로 탐색하며 결과는 입력 순서로 모은다. 실패한 슬롯이 있으면 성공한 제안을 함께 반환하고 종료 코드 1을 낸다. 단일 `--provider`의 기존 응답 형식은 유지한다.

### 작업 묶음 실행

```bash
gusta work run --work feature --providers codex,agy --reviewer-provider claude --dry-run
gusta work run --work feature --status
```

- 기존 작업 묶음에 저장된 검증 명령과 동시 실행 한도를 사용한다. `--dry-run`에서 슬롯별 담당자를 확인한 뒤 플래그를 빼면 실행한다. 리뷰어를 생략하면 첫 워커와 같은 도구를 사용하므로, 구현과 리뷰에 다른 도구를 원하면 `--reviewer-provider`를 지정한다. 조정자는 `--detach`로 맡긴 실행을 `--status`로 확인하고 `--stop`으로 중단할 수 있다.

## 직접 설치하기

### npx로 설치하기

Node.js 20 이상이 필요합니다. 프로젝트에 `package.json`이 없어도 됩니다. Git 저장소 최상위 폴더에서 먼저 설치 계획을 확인하세요.

```bash
gusta install --dry-run
gusta install
gusta check
```

설치한 스킬과 `.gusta-lock.json`을 검토한 뒤 함께 커밋하세요. 새 작업 폴더에는 커밋한 파일만 들어갑니다. 설치 후에는 새 대화를 열어야 스킬을 쓸 수 있습니다.

새 설치는 `all`(Claude 전용과 Codex를 포함한 여러 도구의 공용 스킬)을 씁니다. 범위를 좁힐 때는 `--agent claude`, `--agent codex`, `--agent both`(Claude와 Codex), `--agent shared`(공용) 중에서 고르세요. `agy`·`copilot`·`gemini`·`opencode`·`cursor`는 설치할 때 모두 `shared`를 가리키므로 같은 파일을 여러 번 설치하지 않습니다.

기존 프로젝트의 `install`과 `check`는 `.gusta-lock.json`에 기록된 도구만 대상으로 합니다. 공용 스킬만 추가하려면 `gusta install --agent shared`, 전부 추가하려면 `gusta install --agent all`을 실행하세요. 이후 `agent-block`과 `check`로 전체 설치를 확인하세요.

두 도구를 따로 업데이트했다면 `gusta outdated`로 `agentVersions`를 확인하세요. 버전이 서로 다르면 `mixed: true`로 표시하고, 오래된 버전을 기준으로 변경 이력을 보여 줍니다. 도구별 버전이 없는 예전 설치본은 `check`로 실제 파일을 확인하세요.

`install`을 다시 실행하면 스킬을 갱신합니다. 기획 문서 이관과 프로젝트 규칙 확인까지 하려면 [기존 프로젝트 이관](#기존-프로젝트-이관)을 참고하세요.

### 개발 의존성으로 버전 고정하기

CI에서 `lint`를 돌리거나 스킬셋 버전 변경을 PR 리뷰로 관리하고 싶은 Node 프로젝트라면 의존성으로 고정할 수 있습니다.

```bash
npm install --save-dev @haeram/gusta   # pnpm add --save-dev @haeram/gusta
npx @haeram/gusta install
```

### 설치 위치

```text
<project>/
├── .claude/skills/<skill-name>/...
├── .agents/skills/gusta/...
├── .agents/skills/gusta-yammy/...
├── .agents/gusta/<internal-skill-name>/...
└── .gusta-lock.json
```

Codex는 `.codex/skills`와 `.agents/skills`를 모두 읽습니다. 전용 설치(`--agent codex`·`--agent both`)는 기존 `.codex/skills`와 `.codex/gusta`를 유지합니다. 공용 설치를 추가하면 중복을 막기 위해 잠금 파일에 있는 Codex 사본만 `.agents`로 옮기고 `shared` 버전으로 관리합니다. 이후 `--agent codex`를 지정해도 공용 사본을 갱신합니다. `--dry-run`으로 생성·제거 건수를 먼저 확인하세요. 로컬 수정과 충돌하면 아무 파일도 바꾸지 않습니다.

잠금 파일에는 마지막 설치에 쓴 패키지 버전과 도구별 버전, 파일 경로, 해시가 기록됩니다. 다른 스킬 폴더는 그대로 둡니다. 직접 수정한 파일과 충돌하면 설치를 중단합니다.

### 설정 확인하기

터미널에서 `gusta config`로 설정 화면을 엽니다. `gusta config list`로 값과 출처를 출력합니다. `get`은 값만, `get --json`은 출처·기본값·허용 값·설명까지 보여 줍니다. `path`는 파일을 만들지 않고 절대 경로를 출력합니다. 기본 대상은 현재 프로젝트입니다. 다른 프로젝트는 `--target <경로>`로 지정하세요. `--global`은 저장소 밖에서도 쓸 수 있고 프로젝트 파일이나 Git을 바꾸지 않습니다.

```bash
gusta config path --global
gusta config set --global orchestrator agy
gusta config list --global
gusta config set orchestrator off
gusta config get orchestrator --json
gusta config unset orchestrator
gusta config unset --global orchestrator
gusta config --set yammy-hours=1 --set yammy-level=quality
gusta config --json
```

별칭 `gusta settings`와 기존 명령 `gusta preference`도 지원합니다. `--set key=value`와 `--unset key`는 여러 번 쓸 수 있습니다. 자동화용 `gusta vibe settings`도 같은 파일과 검증 규칙을 사용합니다.

각 항목의 `source`는 프로젝트 `spec/SETTINGS.md`(`file`), 이전 STATE의 브랜치 선택(`legacy-cfg`), 전역(`global`), 패키지 기본값(`default`) 순서로 정해집니다. 명시한 `false`·`off`·`?`는 전역값으로 대체하지 않습니다. 프로젝트의 `--unset`은 해당 줄을 지워 상속을 복원하고, `--global --unset`은 개인 기본값을 지웁니다. 기존 브랜치 값은 `migrate`로 옮기세요. 내장 대화에서는 `/config` 또는 `/config orchestrator`로 조회할 수 있습니다.

전역 파일은 `~/.config/gusta/SETTINGS.md`입니다. `XDG_CONFIG_HOME`이 절대 경로면 그 아래 `gusta/SETTINGS.md`를 사용합니다. CI와 다른 기기는 각자 설정을 읽습니다. 원격 발행·권한·브랜치처럼 팀 전체가 같아야 하는 값은 프로젝트에 명시하세요. 전역 `agent-block`이나 `auto-call`을 바꾼 뒤에는 해당 프로젝트에서 `gusta agent-block`으로 적용 상태를 확인하세요.

대화창에서 `/gusta config`를 입력하거나 터미널에서 `npx @haeram/gusta vibe settings --json`을 실행하면 현재 설정을 볼 수 있습니다. 실행 권한이나 원격 저장 방식을 바꿨다면 `settings`에서 해당 키의 `value`를 확인하세요. `spec/SETTINGS.md`에 같은 키가 여러 줄 있으면 설정 변경과 실행을 중단합니다. 해당 키를 한 줄만 남기고 다시 확인하세요.

### 새 작업 폴더에서 모든 스킬이 바뀌었다고 나올 때

0.22.3부터는 설치한 UTF-8 텍스트 파일의 줄바꿈이 LF에서 CRLF로 바뀌어도 `check`와 `install`이 같은 내용으로 인식합니다. `spec/SETTINGS.md`는 기존 줄바꿈을 유지합니다.

구버전에서 `git status`는 깨끗한데 `check`가 모든 파일을 `changed`로 표시한다면 `git ls-files --eol .claude/skills .codex/skills .codex/gusta .agents/skills .agents/gusta`로 줄바꿈을 확인하세요. `i/lf w/crlf`는 저장소에 LF로 저장된 파일을 Git이 작업 폴더에 CRLF로 꺼냈다는 뜻입니다.

차이가 줄바꿈뿐이라면 저장소 루트의 `.gitattributes`에 다음 규칙을 추가하고 커밋하세요. 새 작업 폴더에서는 GUSTA 스킬과 설정 파일의 줄바꿈이 LF로 유지됩니다. 이미 편집한 파일은 내용을 확인한 뒤 에디터에서 줄바꿈을 LF로 바꾸고 `check`를 다시 실행하세요.

```gitattributes
.claude/skills/gusta/** text eol=lf
.claude/skills/gusta-*/** text eol=lf
.codex/skills/gusta/** text eol=lf
.codex/skills/gusta-*/** text eol=lf
.codex/gusta/gusta-*/** text eol=lf
.agents/skills/gusta/** text eol=lf
.agents/skills/gusta-*/** text eol=lf
.agents/gusta/gusta-*/** text eol=lf
spec/SETTINGS.md text eol=lf
```

## CLI 명령

```bash
# 포함된 스킬 확인
npx @haeram/gusta list

# Claude Code와 Codex 양쪽에 설치
npx @haeram/gusta install

# 한 에이전트에만 설치
npx @haeram/gusta install --agent claude
npx @haeram/gusta install --agent codex

# 다른 프로젝트를 대상으로 설치
npx @haeram/gusta install --target ../my-project

# 파일을 바꾸지 않고 설치 계획 확인
npx @haeram/gusta install --dry-run

# 설치본이 현재 패키지와 같은지 확인 (SETTINGS agent-block이 true면 CLAUDE.md·AGENTS.md의 gusta 블록도)
npx @haeram/gusta check

# CLAUDE.md·AGENTS.md의 gusta 안내 블록: 마커 사이만 적용(SETTINGS agent-block이 true일 때만) · 상태만 보기 · 제거
npx @haeram/gusta agent-block
npx @haeram/gusta agent-block --check --json
npx @haeram/gusta agent-block --remove

# spec/ 문서가 FORMAT 불변식을 지키는지 검사 (ID·상태 형식, rev/tasked 정합, 참조 무결성, chg 연속성, SSOT 골격 밖 섹션·산문)
npx @haeram/gusta lint
npx @haeram/gusta lint --target ../my-project

# 의미 품질 신호(검토 후보)까지 전부 보기 — 기본은 앞 10건만 출력하고 종료 코드에는 영향이 없습니다
npx @haeram/gusta lint --hints

# 현재 Git/worktree 환경 조회 (외부 도구 연동용 JSON도 지원)
npx @haeram/gusta context --json

# 현재 checkout의 태스크 파일에서 읽기 전용 보드 파생
npx @haeram/gusta board
npx @haeram/gusta board --target ../my-worktree --json

# 설치된 AI 도구(claude·codex)의 로그인·모델·에포트와 조합별 능력 점수·비용 순서 — 모델 호출 없음
npx @haeram/gusta agents --json
# 일을 맡기기 전 요약 · 모델 강점 표 — 요약은 모델 호출 없음
npx @haeram/gusta agents brief
npx @haeram/gusta agents strengths
# agents 정책과 저장된 해석 보기 · 정책과 해석을 함께 바꾸기
npx @haeram/gusta agents policy
npx @haeram/gusta agents policy --set "Use codex and claude. Switch tools at 80% usage." --tools codex,claude --switch 80

# 충돌한 로컬 파일을 패키지 버전으로 명시적으로 교체
npx @haeram/gusta install --force

# 세션 도구 (gusta-sketch·gusta-start·gusta-design-mode)
npx @haeram/gusta vibe status --tag k3f9        # 다른 세션·기기(브랜치·커밋·push 여부)·남은 일·추천 경로
npx @haeram/gusta vibe status --tag k3f9 --compact --json   # 시작 대화용 태스크 표
npx @haeram/gusta vibe loop --tag k3f9 --dry-run --compact --json  # 같은 배정이 이어지면 한 번만 표시
npx @haeram/gusta vibe status --section route   # 스킬을 고를 때 볼 것만: route·settings.unset·attention·counts.inbox (진입 스킬 gusta가 씀)
npx @haeram/gusta vibe status --section progress   # 아무 세션도 쥐지 않은 태스크와 세션별 예약 수만 ([예약](#예약))
npx @haeram/gusta vibe brief T012                # 태스크가 기대는 결정 블록·전역 규칙·flow·constraints·stale base 이후 chg
npx @haeram/gusta vibe sketch serve tag-filter  # gusta-sketch 와이어프레임(.tmp/sketch/tag-filter/)을 127.0.0.1 포트 하나로 — 살아 있으면 재사용, 기본 8시간 뒤 종료
npx @haeram/gusta vibe sketch status            # 기록된 스케치 서버와 alive
npx @haeram/gusta vibe sketch stop tag-filter   # 스케치 서버 정지·기록 삭제 (--all은 전부)
npx @haeram/gusta vibe showcase serve --branch feature/cart --command 'npm ci && npm run dev'  # 브랜치 하나를 이 기기에서 띄우고 주소를 출력 — 명령은 브랜치 끝을 받은 별도 worktree에서 127.0.0.1의 $PORT로 서빙
npx @haeram/gusta vibe showcase list            # 지금 돌고 있는 쇼케이스와 끝나는 시각
npx @haeram/gusta vibe showcase stop feature/cart  # 멈추고 worktree를 지움 (브랜치는 그대로)
npx @haeram/gusta vibe plan-sync                # 기획 브랜치(SETTINGS plan, 미정이면 land)의 최신을 합침 — 기획·채번 전
npx @haeram/gusta vibe plan-push                # spec/만 담은 기획 커밋을 기획 브랜치에 올림 (태스크 ID 충돌이면 거절)
npx @haeram/gusta vibe session publish --tag k3f9 --json  # 같은 작업 공간에서 실패한 마감 업로드만 재시도
npx @haeram/gusta vibe push                     # 끝난 작업을 병합하고, 마지막 세션이면 마감해 SETTINGS land로 반영(push면 원격 push, pr이면 PR)
                                                # 원격이 있고 merge·push: false면 검수까지만 한다(waiting-publication) — 반영은 vibe integration finish --no-push
npx @haeram/gusta vibe deploy                   # '배포해줘': deploy 브랜치를 land로 fast-forward
                                                # 둘 다 결과에 version을 싣는다: SETTINGS version이 auto면 운영 브랜치가 전진할 때 올린 {from,to,level}, 아니면 {skipped: 이유}
npx @haeram/gusta vibe beat --tag k3f9 --mode autopilot  # 조정 브랜치에 이 세션 행 쓰기·갱신 (--doing T012|-, --end로 삭제하고 통합 참여도 닫음) — 커밋할 것 없음
npx @haeram/gusta vibe task reserve --tag k3f9 --count 2  # 다음 태스크 번호 받기: 기획 브랜치·이 clone의 worktree·다른 기기 예약보다 큰 번호를 한 번만 (작업 예약은 vibe claim --lanes)
npx @haeram/gusta vibe task start T012 --tag k3f9  # 단독 선점: 조정 브랜치에서 먼저 잡고 태스크·STATE 행을 doing으로 (todo·dep 완료만, 남이 잡았으면 거절, /gusta start의 시작 대화가 부르면 거절하고 vibe loop를 안내)
npx @haeram/gusta vibe task done T012 --tag k3f9   # done@날짜·tasks/done 이동·STATE 행·next, 조정 브랜치에 log·unlanded (미체크·빈 result면 거절, 커밋은 호출자)
npx @haeram/gusta vibe task gaps T012 T013       # 빈틈 읽기: 태스크마다 읽기 전용 세션 하나가 남은 결정(open)과 충돌(conflicts)을 돌려줌 ([옵션](#빈틈-읽기), --dry-run은 배정만)
npx @haeram/gusta vibe claim --tag a1b2 --task T001 # 조정 브랜치에서 선점만 (push 대상·깨끗한 트리 불필요). 거절이면 exit 1과 claim.owner·reason(claimed|reserved|files|unlanded)
npx @haeram/gusta vibe claim --tag a1b2 --lanes 'cart search' --tasks 'T004 T007'  # 작업 예약: lane의 열린 태스크와 태스크를 통째로 (--lanes·--tasks 하나만도 가능)
npx @haeram/gusta vibe claim --tag a1b2 --release   # 예약만 끝냄 (세션은 계속)
npx @haeram/gusta vibe inbox add --kind decided --ref T012 --about experience --why '<owner가 골라야 하는 이유>' --result '<승인하면 제품이 어떻게 되는지>' --detail '<질문·고른 안·다른 안·이유>'  # 결정함 한 줄 (날짜·단계는 CLI). --tag <tag> 가능
npx @haeram/gusta vibe inbox add --kind waiting --ref T012 --about quality --file <path> --until '<command>'  # 따옴표가 섞이면 파일에 why:·result:·detail: 세 줄. --until은 parked|waiting의 원인이 사라졌는지 확인하는 명령
npx @haeram/gusta vibe inbox add --line '<완성된 줄>'  # 이미 완성된 한 줄 (--kind·--ref 없이)
npx @haeram/gusta vibe inbox list --kind parked --ref T012 --level 1  # 결정함 보기 — 줄마다 id, --level 1|2|3|4|none, --no-fetch 가능. --answers는 승인·거절이 각각 할 일을 줄마다 더함
npx @haeram/gusta vibe inbox approve --id <id>      # owner의 승인 (--id 여러 번, --tag 가능)
npx @haeram/gusta vibe inbox reject --id <id>       # owner의 거절
npx @haeram/gusta vibe inbox approve --level 3 --dry-run  # 단계 전체(2|3|4) 승인: --dry-run은 수만 보여 주고 --yes로 실행, --ids <id,...>는 그 줄만
npx @haeram/gusta vibe inbox undo --answer <answer-id>   # 그 답을 되돌림
npx @haeram/gusta vibe inbox requests               # 기다리는 요청 목록, --take는 요청문 하나로 가져감
npx @haeram/gusta vibe inbox resolve --id <id> --log 'confirmed T012'  # owner가 확인한 줄 삭제 + log 한 줄 (--line·--file·--tag도)
npx @haeram/gusta vibe inbox rewrite --file <path> --tag <tag>  # 저장된 줄의 본문만 한 번에 교체(번역·등급 매기기). 파일 한 줄에 `<id> <새 본문>` 또는 {"id","about","why","result","detail"} JSON. inbox 번역 요청은 `/gusta start`가 이 명령 한 번으로 합니다
npx @haeram/gusta vibe log --text 'fix settings: typo'  # 활동 기록 한 줄 (최신 20줄 유지, 본문 없으면 목록)
npx @haeram/gusta vibe checkpoint --tag k3f9    # 작업 트리 스냅샷을 wip/k3f9로 (현재 브랜치는 그대로)
npx @haeram/gusta vibe checkpoint --tag k3f9 --handoff --next 'continue pending verification' --json
npx @haeram/gusta vibe integration merge --tag k3f9    # 끝낸 작업을 통합 브랜치(SETTINGS integration)에 병합
npx @haeram/gusta vibe integration ready --tag k3f9 --file checks.json  # 병합 전에 이 세션의 관찰·검수 명령 기록
npx @haeram/gusta vibe integration note --task T012 --text '<한 줄>'  # 릴리스 기록 대기 항목의 글을 넘김(반영 때 CLI가 spec/RELEASES.md에 씀, 인자 없이 부르면 목록)
npx @haeram/gusta vibe integration finish --tag k3f9   # 병합하고 세션을 끝냄. 마지막 세션이면 마감: 전체 검사 뒤 land
                                                # 원격이 있고 merge·push: false면 finish(--now 포함)·approve·repair에 --no-push를 붙여야 이 기기의 land에 반영
npx @haeram/gusta vibe integration finish --now        # 다른 세션이 일하는 중에도 지금까지 병합한 작업을 마감
npx @haeram/gusta vibe integration status --tag k3f9   # 통합·마감 상태와 attention
npx @haeram/gusta vibe integration pending             # 열린 필수 관찰과 붙여 넣을 명령
npx @haeram/gusta vibe integration approve --file accept.json   # 주인의 승인 뒤 전체 검사 없이 반영 (--waive <id>는 필수 해제)
npx @haeram/gusta vibe integration repair --token <token> --target <후보 worktree>  # 실패·영향 범위만 고친 후보를 다시 검사
npx @haeram/gusta vibe integration abandon --token <token>  # 고칠 수 없는 실패 마감을 기록으로 옮김(영수증·성공 캐시 유지)
npx @haeram/gusta vibe integration finish --tag <tag> --token <token>  # 검수한 후보: land에 이미 있으면 landed로 기록
npx @haeram/gusta vibe integration withdraw --participant <id>  # 소유자의 명시적 참여 중단(브랜치 보존)
npx @haeram/gusta vibe design start --tag d7 --scope "landing hero"  # 이 checkout만 디자인 중으로 (STATE·다른 worktree는 그대로)
npx @haeram/gusta vibe design verify            # 디자인 마감: ARCH task 검사를 미커밋 트리에서 (batch·CI는 마감으로 미룸, E2E는 실행하지 않음)
npx @haeram/gusta vibe design end               # 디자인 중 표시 해제 — 이어서 커밋 하나
npx @haeram/gusta vibe check --tier task -- pnpm exec vitest related --run src/a.ts   # 태스크 커밋 직전 한 번: 명령별 시간을 timings.json에 남긴다 (-- 뒤 여러 인자는 경계 보존, 한 인자는 셸 문자열)
npx @haeram/gusta vibe check --tier batch --tag k3f9 -- pnpm run test   # 마감의 전체 검사: 같은 트리에서 통과한 검사는 생략, 무거운 검사는 하나씩
npx @haeram/gusta vibe check --heavy -- pnpm run test:e2e   # 제품 단계가 production일 때만: 실패한 CI E2E job 재현 (그 밖의 단계는 거절)
npx @haeram/gusta vibe preflight --probe-workspace current --probe 'pnpm run test' --allow-tool 'Bash(pnpm run *)'
```

`vibe showcase`는 상시 서버 없이 쓸 수 있습니다. 상시 서버가 있는 기기에서는 프로젝트 방의 세션(프로젝트 사용자)만 `serve`·`list`·`stop`을 쓸 수 있습니다. 소유자의 계정과 root를 포함한 다른 계정은 거절합니다. 상시 서버가 없는 Linux 기기에서는 root만 거절합니다.

띄운 브랜치는 `stop`하거나 띄운 지 12시간이 지나면 멈춥니다. 멈춘 다음 worktree와 기록을 지우며, 브랜치는 이 기기에서도 원격에서도 지우거나 옮기지 않습니다.

- 12시간이 지났는데도 돌고 있으면 다음 `vibe prune`이 멈춥니다. SETTINGS `prune-branches`가 `false`여도 멈춥니다.
- 명령이 스스로 끝나고 남은 worktree와 기록도 다음 `vibe prune`이 지웁니다. `vibe prune`은 세션과 loop가 끝날 때 돌고, 상시 서버는 한 시간마다 돌립니다.
- 바뀐 파일이나 추적하지 않는 파일이 있는 worktree는 기록과 함께 남습니다. `prune-branches`가 `false`면 모든 worktree가 남습니다.

batch/group 검사(`vibe check --tier batch|group`)이 실패하면 결과의 `next`에 실패한 명령·로그와, 고친 부분만 `--tier task --diff-base <검사한 커밋>`으로 먼저 확인하라는 안내가 실립니다.

`vibe check`는 E2E 명령(브라우저·앱 UI를 끝까지 구동하는 검사)을 실행 전에 가려냅니다. 결과의 `stage`는 ARCH의 승인된 제품 지원 결정에서 읽은 제품 단계(`prototype`·`alpha`·`beta`·`production`)이고, 그런 결정이 없으면 `undeclared`입니다 — E2E에서는 production 전으로 취급합니다.

| 실행 | production 전(`undeclared` 포함) | production |
|---|---|---|
| `--tier task`, 마감 밖의 임의 명령 | 거절 | 거절 |
| `--tier batch`·마감의 E2E만 하는 검사 | 건너뜀: 그 검사는 `status: 'skipped'`·`reason: 'e2e-policy'`, 결과 `skipped[]`에 hint. 통과로 보고하지 않음 | 실행 + hint(E2E는 CI에 둔다). 시간 초과만으로 실패해도 재실행하지 않음 |
| `--tier batch`·마감의 E2E가 섞인 명령 | 실행 + 경고(그 명령에서 E2E를 떼어 내라) | 실행 |
| 마감 밖의 `--heavy` E2E | 거절 | 허용 |

거절은 규칙과 대신 할 일을 말하는 메시지로 끝나며, 실패한 검사로 세지 않고 통과 캐시를 바꾸지 않습니다. `vibe brief`의 `## verify`에는 `- stage: <단계> — <규칙>` 한 줄이 실립니다. ARCH나 검사 계획이 production 전에 E2E를 선언하고 있으면 `vibe preflight`와 `lint`가 고칠 방법과 함께 경고합니다(실행을 막지 않음). 규칙 전체는 [E2E](branching.md#e2e)에 있습니다.

원격에서 이어갈 현재 상태만 요청하면 `checkpoint --handoff`를 씁니다. 최종 검증·병합·수정 없이 WIP 브랜치를 원격에 보존하고, land 반영용 SETTINGS push가 꺼져 있어도 인계 push를 시도합니다. 결과의 원격 브랜치·커밋·`verification.status: unverified`·다음 작업을 함께 전달합니다.

통합 브랜치 이름은 SETTINGS `integration`(기본 `auto`=`<land>-next`)입니다. 병합이 멈추는 이유, 마감의 순서와 멈췄을 때 할 일은 [통합 브랜치](branching.md#통합-브랜치)에 있습니다.

결정함 줄에는 누가 판단해야 하는지를 나타내는 1~4단계가 붙습니다. `--about`의 주제로 CLI가 정하며(1단계는 제품 방향·비용·데이터 삭제·개인정보·보안), 단계 없이 저장된 옛 줄은 `none`이고 단계 전체 승인에 들지 않습니다. 주제별 단계는 `vibe inbox --help`를 보세요.

`approve`·`reject`는 모델을 부르지 않고 아무것도 시작하지 않습니다. `decided` 승인과 `suggest` 거절은 줄을 지우고 log를 남기며, 나머지 답은 요청으로 남아 기획이 가져갈 때까지 `undo`할 수 있습니다. 답을 받지 않는 줄 같은 세부는 `vibe inbox --help`를 보세요.

세션 기록(`beat`·`claim`·`inbox`·`log`와 `task`의 선점·완료)은 `spec/STATE.md`가 아니라 [조정 브랜치](branching.md#조정-브랜치)(SETTINGS `coord`, 기본 `gusta`)의 `SESSIONS.md`에 쓰입니다. 이 기록은 커밋할 것이 없고(`task`가 고친 태스크 파일·STATE의 커밋만 호출자 몫), 원격이 있으면 CLI가 그 브랜치만 올립니다(SETTINGS `coord-push`, 기본 true — 실패해도 작업을 막지 않고 결과에 `unpublished`). 작업 묶음의 워커·리뷰어 checkout에서는 거절합니다. `vibe status`는 조정 브랜치를 원격과 맞춘 뒤 다음을 함께 돌려줍니다.

| 키 | 뜻 |
|---|---|
| `others[]` | 다른 세션의 행 — `branch`·`commit`과 `pushed`(그 커밋이 원격에 있는지, `false`면 아직 push 안 됨)·`stale` |
| `planAhead` | 현재 HEAD에 없는 STATE·태스크 변경이 있는 기획 브랜치. 전용 작업 공간에서 `plan-sync` 후 다시 확인 |
| `unlanded[]` | 끝났지만 아직 land에 들어가지 않은 태스크와 그것을 가진 브랜치·커밋 |
| `held[]` | `runnable`에서 뺀 태스크와 이유 — `claimed`(다른 세션이 진행 중)·`reserved`(예약함, lane으로면 `lane`)·`files`(이 태스크가 적은 파일 `file`을 다른 세션이 쥠)·`unlanded`·`landed`(land에는 이미 끝나 있음: 먼저 sync) |
| `taskChecks` | 이 clone의 태스크 검사(`vibe check --tier task`, 명령마다 최근 10회 실측·캐시 적중 제외) — `runs`·`ms` 합계와 `slow`(평균 60초 초과·2회 이상인 `{command, runs, avgMs}`: 마감의 전체 검사로 옮길 후보, 정하는 것은 사람). ARCH batch에만 있는 명령은 빠지고, 기록이 없으면 키가 없다 |
| `coordination` | `legacy`(이관 전 STATE에 남은 옛 섹션)·`lost`(다른 기기가 먼저 올려 풀린 선점)·`contested`·`push`(원격 반영 상태, 원격 실패 뒤 쉬는 중이면 `backoff`의 이유·다시 시도할 시각)·`error`(조정 브랜치를 쓸 수 없는 이유) |
| `remaining[].run` | 태스크 인용줄의 실행 추천 `<tool>/<model>@<effort>` — 적힌 태스크에만 있다(`board --json`의 `tasks[].run`은 없으면 `null`) |

### 예약

세션은 받은 일을 한 번에 예약합니다. 다른 세션은 예약된 태스크와 같은 파일의 태스크를 시작하지 않습니다. 예약은 조정 브랜치에 있어 모든 기기에서 보입니다. 태스크 번호를 받는 `vibe task reserve`와는 다른 일입니다.

| 누가 | 무엇을 |
|---|---|
| `--tasks`나 요청을 받은 `vibe loop` | 시작할 때 그 범위 전부 |
| 범위 없는 `vibe loop` | 다음에 할 lane 하나나 lane 없는 태스크 하나. 끝나면 놓음 |
| 작업 묶음(`work run`) | 묶음의 태스크 전부를 세션 하나로. 실행기가 끝나면 놓음 |
| 사람이 모는 세션 | `vibe claim --lanes`·`--tasks`로 할 일 전부 |

- 예약은 통째로 됩니다. 다른 세션이 일부를 쥐었으면 아무것도 예약하지 않고 태스크와 보유 세션을 알립니다(`claim.task`·`owner`·`reason`, lane이면 `lane`).
- 성공하면 `reserved`(`tag`·`at`·`lanes`·`tasks`), 오래된 세션에서 넘겨받았으면 `released`, 다른 기기가 먼저 가져간 태스크는 `lost`를 돌려줍니다. `lost`가 아닌 나머지는 예약된 채입니다.
- 예약한 lane에 더해진 태스크도 함께 쥡니다.
- 같은 파일을 적은 태스크는 그 파일이 풀릴 때까지 기다립니다. 작업 중인 태스크가 예약보다, 앞선 예약이 뒤 예약보다 먼저입니다.
- 끝난 태스크는 파일을 쥐지 않습니다. 파일을 적지 않은 태스크는 기다리지도 붙잡지도 않습니다.
- 예약은 세션이 끝나거나, `--release`하거나, 90분 넘게 신호가 없으면 끝납니다.

`held-by-others`는 남은 일을 다른 세션이 쥐고 있어 끝났다는 뜻입니다(`vibe loop`의 `reason`, `work run`의 결과). 실행은 다른 태스크를 먼저 하고, 기다리는 것만 남으면 마감 시간 안에서 모델을 부르지 않고 기다립니다. 시작할 때 범위의 일부를 다른 세션이 쥐고 있으면 `vibe loop`는 기다리지 않고 바로 끝납니다. 결과가 태스크·보유 세션·파일을 알려 주며, 그 세션이 끝나거나 놓은 뒤 다시 실행합니다.

`vibe status --section progress`는 원격에 묻지 않고 다음을 돌려줍니다.

| 키 | 뜻 |
|---|---|
| `remaining` | 열린 태스크 수 |
| `free`·`ready` | 아무 세션도 쥐지 않은 태스크 수, 그중 지금 시작할 수 있는 수 |
| `lanes[]` | 쥐지 않은 태스크를 lane별로 — `lane`(없으면 `null`)·`free`·`ready`·`tasks[]` |
| `lanes[].tasks[]` | `id`·`title`·`state`: `ready`(시작 가능)·`files`(`tag` 세션의 파일을 기다림)·`waiting`(다른 태스크를 기다림)·`blocked` |
| `reservations[]` | 살아 있는 세션마다 `tag`·`reserved`(예약한 태스크 수)·`finished`(그중 끝난 수) |

### agents 정책

SETTINGS `agents`는 GUSTA가 띄우는 세션의 도구·모델을 정하는 자연어 정책입니다. 기본 정책은 대화를 시작한 세션이 조정하고, 로그인한 도구에서 하위 에이전트를 필요할 때 띄우며, 사용량이 90%를 넘은 도구 대신 주로 다른 도구를 쓴다는 문장이라 미정 상태가 없습니다. 도구 목록(`claude,codex`)도 쓸 수 있으며 그 도구만 적은 순서대로 씁니다.

`gusta agents policy`는 정책과 해석(쓸 도구·전환 비율·출처)을 보여 줍니다. `--set <정책>`은 둘을 함께 저장합니다.

- 문장 정책에는 `--tools <도구를 우선순위대로>`가 필요하고, `--switch <1~100|->`를 생략하면 사용량 전환이 없습니다. 도구 목록에는 두 옵션을 받지 않습니다.
- 기본은 프로젝트 설정이고 `--global`·`--target <경로>`로 대상을 고릅니다. `--json`을 지원합니다. 커밋은 호출자가 합니다.
- 해석은 `agents-route`에 저장됩니다. 정책 문장만 고쳐 해석과 맞지 않으면 다시 저장할 때까지 기본 정책으로 배정하고 경고합니다(`source: stale`).
- 사용량 전환은 사용률을 알려 주는 도구에만 적용합니다. 전환 비율 이상인 계정은 그 아래 계정이 있으면 빠지고, 없으면 그대로 씁니다. 사용률을 모르는 도구는 한도에 걸렸을 때 넘어가며 `gusta agents`에 unknown으로 보입니다.

`gusta agents --json`은 모델 호출 없이(`--version`·`--help`·`claude auth status`·`codex debug models --bundled`·`codex login status`) 다음을 돌려줍니다. 출력을 읽지 못한 도구는 `status: unknown`과 `error`로 남고 추측하지 않습니다.

| 키 | 뜻 |
|---|---|
| `agents` | 정책 해석이 쓰는 도구(이 순서는 점수가 같을 때 씁니다) |
| `policy` | `{text, tools, switchAt, source, warning?}` — `source`는 `list`(도구 목록)·`route`(저장된 해석)·`default`(기본 정책)·`stale`(해석 없이 바뀜). `switchAt`은 전환 비율, 없으면 `null` |
| `tools[]` | 도구마다 `installed`·`version`·`loggedIn`(`null`=확인 불가)·`allowed`(정책이 쓰는 도구)·`status`·`usage`(`{percent, resetAt, at}`, 모르면 `null` — 리셋이 지났거나, 리셋 시각이 없는 관측이 5시간을 넘긴 것도 `null`)·`models[]{model, tier, efforts, context, superseded?}` — Claude는 패키지가 아는 별칭(haiku·sonnet·opus·fable, `--help`와 교차 확인), Codex는 번들 카탈로그의 표시 모델 |
| `options[]` | 고를 수 있는 `{tool, model, effort, score, cost, allowed}`, 싼 순서. `score`=능력(계열 순위 1~4와 에포트 low~ultra를 한 척도로, 계열 한 단계≈에포트 세 단계), `cost`=비용 순서(계열 먼저, 그다음 에포트 — 가격이 아님). 대체된(`superseded`) 모델은 빠지고 같은 계열·에포트는 하나만 |
| `minContext`·`contextUnknown` | 허용 도구가 제안하는 모델 중 가장 작은 context window, 모델 호출 없이 알 수 없는 도구(Claude) |
| `conversation[]` | gusta를 여는 대화에 맞는 모델 특성 `{role, entry, fit, basis, why, models}` — `fit`은 `speed`·`balance`·`capability`이고 모델 이름을 적지 않는다. `models`는 읽어 낸 도구별로 그 특성에 해당하는 모델(`balance`=계열 순위 2, `speed`·`capability`=그 도구의 가장 작은·큰 순위, 해당 순위가 없으면 그 도구는 빠진다). `basis`는 `measured`(실측)·`survey`(다른 도구·문헌 조사). [대화의 모델](workflow.md#대화의-모델) |
| `permission` | gusta를 여는 대화의 권한 모드 추천 `{why, modes}` — `modes`는 설치된 도구마다 그 도구를 `auto`(검토 모델이 승인)·`bypass`(확인 없음)로 여는 옵션이다. [대화의 권한 모드](workflow.md#대화의-권한-모드) |

`vibe loop`·`work run`·`vibe preflight --probe`·`vibe ab run`(변형·scaffold)·`work scout`는 이 카탈로그로 헤드리스 세션의 도구·모델·에포트를 정합니다(모델 호출 없음, 실행 중인 모델이 고르지 않음). 맡김 세션은 기본으로 하는 일의 난이도에 맞는 모델·에포트로 돕니다. 도구마다 [`agents-models`](#맡김-세션의-모델)에서 난이도(기본값), 도구 자체 설정(`<도구>:own`), 모델 하나 중에서 고릅니다. 아래 조합은 난이도로 배정하는 도구의 것입니다. 도구와 계정은 명시 지정(`--provider`, `work run`의 `--providers`·`--reviewer-provider`)이 없으면 [일의 종류별 점수](#일의-종류와-점수)가 고릅니다. 모델·에포트는 명시 지정(`--model`·`--effort`) > [조정자의 선호](#조정자의-선호----prefer)(`--prefer`) > 태스크 `run:` > 난이도 순서입니다. `run:`은 일에 필요한 모델 계열과 에포트를 정하며 적힌 도구는 예시입니다. `plan`·`write`는 [한 계열 위의 모델](#일의-종류와-점수)도 함께 견줍니다. 태스크 `run:`을 지금 쓸 수 없으면(정책이 제외한 도구·로그인 안 됨·호환 안 되는 CLI·목록에 없는 모델·지원 안 하는 에포트) score가 가장 가까운 allowed 조합(같으면 싼 쪽, 그다음 정책 순서), `run:`이 없으면(변형·탐색 포함) 아래 [맡김 세션의 난이도](#맡김-세션의-난이도) 조합으로 돌립니다. 회복·마감 수리 단위와 `work run`의 수정 요청·재시도는 그보다 낮추지 않고, 리뷰어는 [리뷰어의 계열과 에포트](#맡김-세션의-난이도)로 배정하고, 작성자와 같은 도구나 같은 제작사의 모델은 점수를 낮춥니다. probe는 점수를 매기지 않고 정책 첫 도구의 가장 싼 조합입니다. 사용량이 전환 비율 이상인 계정은 그 아래 계정이 있으면 빠집니다. 정책이 제외한 도구는 `run:`이나 명시 지정으로도 쓰지 않습니다. Claude는 `--model`·`--effort`(ultra는 max)와 자식 환경 `CLAUDE_CODE_EFFORT_LEVEL`, Codex는 `--model`(-m)·`-c model_reasoning_effort=<e>`(resume도 같음)로 받고, `--adapter`로 연결한 실행기는 job의 `route`로만 받습니다. `agents`는 미정이 없으므로 이 값 때문에 `vibe loop`·`work run`·`vibe preflight`가 멈추지 않습니다. 해석이 낡았으면 경고만 합니다.

#### 일을 맡기기 전에: 브리핑

`gusta agents brief [--json]`는 조정자가 일을 맡기기 전에 읽는 요약입니다. `agents` 정책, 허용한 계정별 사용량·리셋 시각(지금 못 쓰면 이유와 돌아오는 시각), 도구가 제공하는 모델별 강점·약점·알맞은 작업, 일의 종류별 모델 순위(균형 계열, `plan`·`write`는 한 계열 위도)를 모델 호출 없이 보입니다. 10분보다 오래된 사용량은 다시 읽습니다. 강점 글은 조언이라 배정을 바꾸지 않습니다. 순위는 [점수](#일의-종류와-점수)가 읽습니다.

#### 모델 강점 표

```bash
gusta agents strengths [--json]   # 모델별 강점·약점·알맞은 작업, 근거 수치·날짜·출처, 지난 갱신 결과
gusta agents strengths renew      # 공개 순위를 모아 기본 에이전트 세션 하나가 표를 다시 씀
gusta agents strengths restore    # 지난 갱신 전의 표로 되돌림
```

- 표는 기기마다 하나입니다. 패키지의 첫 표와 갱신한 표 중 모델마다 날짜가 늦은 항목을 씁니다.
- 설정 `strengths-renew`(기본 `true`, `gusta config --global`)가 켜져 있으면 일주일마다 저절로 갱신합니다. 상시 서버(`gusta vps`)가 있으면 서버가, 없으면 갱신 때가 지난 뒤 첫 브리핑이 시작하고 기다리지 않습니다. 꺼도 `renew`는 됩니다.
- 수치가 지난 갱신과 같으면 세션을 띄우지 않습니다. 실패하면 표를 그대로 두고 다음 날 다시 시도합니다. `restore`로 되돌린 수치로는 다시 갱신하지 않습니다.
- 상시 서버의 프로젝트 세션에서는 `renew`·`restore`를 거절합니다. 로비에 요청하세요.
- 갱신이 모으는 순위는 Arena 공개 자료(Leaderboard Dataset, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))입니다.

#### 일의 종류와 점수

맡김 세션과 자동 대화의 도구·계정은 저장된 수치로 점수를 매겨 가장 높은 것을 고릅니다. 모델을 부르지 않습니다.

- 점수 = 그 일의 종류에서 모델의 순위 점수 × 남은 사용량(0.85~1.15) × 독립(리뷰어가 작성자와 같은 도구·제작사면 0.8) × 유지(대화가 쓰던 도구 1.1) × 선호(1.1).
- 하루 여유(가장 긴 창의 남은 비율을 리셋까지의 날수로 나눈 값)가 `agents-min-pace`(기본 7%) 아래이거나 5시간 창이 90% 이상이거나 가장 긴 창이 3% 미만인 계정은 먼저 빠집니다. 모두 빠지면 하루 여유가 가장 큰 계정이 돕니다.
- 동점이면 `agents` 정책의 순서, 그다음 계정 등록 순서입니다.
- `plan`과 `write`는 일에 필요한 계열보다 한 계열 위의 모델도 함께 점수를 매깁니다. 두 계열 위는 쓰지 않습니다. 그 밖의 종류는 점수가 높아도 계열을 올리지 않습니다.
  - 에포트는 일의 것 그대로입니다. 그 에포트를 받지 않는 위 계열의 모델은 후보가 아닙니다. 동점이면 작은 계열이 돕니다.
  - `--model`이나 선호로 이름을 적은 모델, `agents-models`에서 고른 모델, 도구 자체 설정은 그대로 돕니다.
  - 위 계열이 돌면 `source`는 `score`이고(핀이나 선호가 있으면 그 이름), 경로의 `neededTier`가 일에 필요한 계열 순위입니다. 그 일의 리뷰어는 이 계열로 배정합니다.
- 일의 종류는 `plan`·`write`·`code`·`screen`·`review`·`search`입니다. 태스크의 `kind:`가 먼저이고, 없으면 명령의 `--kind`입니다. 둘 다 없으면 기획 단위는 `plan`, 탐색은 `search`, 비교는 `screen`, 그 밖은 `code`입니다. 리뷰어는 늘 `review`입니다.
- `--kind`는 `vibe loop`, `work scout`, `vibe ab start`·`run`이 받습니다. `--request-file`과 함께 주면 기획 뒤의 일을 가리킵니다. 기획 단위는 늘 `plan`입니다.

#### 조정자의 선호 — `--prefer`

`--prefer <도구>[/<모델>][@<에포트>]`를 쉼표로 이어 앞에서부터 적습니다(예: `codex,claude/opus@high`). 선호한 조합은 점수가 1.1배가 되고, 점수가 같으면 앞의 것이 돕니다. `vibe loop`, `work run`, `work scout`, `vibe ab start`·`run`이 받습니다.

- 선호는 조정자의 선택이고 핀(`--provider`·`--model`)은 사용자가 정한 값입니다. 선호만으로 도구가 정해지지는 않습니다. 선호는 실행을 멈추거나 늦추거나 거절하지 않습니다. 지금 못 쓰는 조합(미설치·로그인 안 됨·목록에 없음·정책 제외·한도·전환 비율 초과)은 이유를 남기고 다음 선호, 없으면 원래 배정으로 갑니다. 핀은 넘어가지 않습니다.
- `--provider`·`--providers`·`--model`과 함께 쓸 수 없습니다. `--effort`·`--difficulty`, 리뷰어의 핀과는 함께 씁니다.
- 선호한 조합이 돌 때 그 모델·에포트는 태스크 `run:`보다 먼저입니다. `agents-models`에서 고른 모델과 명령·`agents-efforts`의 에포트는 선호보다 먼저입니다. 모델이 받지 않는 선호 에포트는 거절하지 않고 맞춥니다.
- `vibe loop`·`work run`에서는 워커에만 적용합니다. 비교는 첫 세션이 조합을 정할 때만 적용합니다.
- 선호와 다르게 돌면 결과의 `preference`가 요청(`asked`)과 넘어간 조합·이유(`passed`)를 담습니다.

#### 비교는 한 조합으로

한 비교의 모든 세션(scaffold·변형·follow-up·`vibe ab bench`)은 첫 세션의 도구·모델·에포트로 돕니다. 모델이 다른 변형끼리는 비교가 되지 않기 때문입니다.

- 첫 세션이 조합을 비교 기록에 저장합니다. 이후 정책·사용량·`agents-models`가 바뀌어도 그대로 쓰고, 다른 기기에서 `resume`해도 유지됩니다.
- 계정은 세션을 띄울 때마다 고릅니다. `--all`에서 기다렸다 시작하는 변형과 bench의 다음 실행도 그때 쓸 수 있는 계정으로 돕니다.
- 세션이 실행 중에 계정 한도에 걸리면 한도를 기록하고 같은 도구의 다음 계정이 같은 조합으로 이어 갑니다. 변형과 scaffold는 그때까지 쓴 것 위에서 계속하고, bench는 그 실행을 처음부터 다시 합니다.
- 남은 계정이 없으면 조합과 리셋 시각을 알리고 멈춥니다. bench는 이미 잰 값을 남기고 나머지를 실패로 적습니다.
- 조합을 쓸 수 없으면 세션을 띄우기 전에 멈추고 조합·이유(한도면 리셋 시각)를 알립니다. 다른 도구로 넘기지 않습니다.
- `--provider`·`--model`은 그 실행에만 적용하고 저장한 조합은 그대로 둡니다. `--model`만 주면 비교의 도구에서 돌립니다(그 모델이 다른 도구에만 있으면 그 도구).
- `--difficulty`는 첫 세션에만 받습니다. `start`에 scaffold 세션이 없으면 첫 `run`에 적용합니다. 조합이 정해진 비교에서는 거절합니다.
- 조합 없이 만든 이전 버전의 비교는 다음 세션의 조합을 저장합니다.

#### 빈틈 읽기

`vibe task gaps <T###> ...`는 구현에 넘기기 전의 태스크를 구현자처럼 한 번 읽습니다. 태스크마다 읽기 전용 세션 하나를 띄우고, 태스크가 구현자에게 남긴 결정(`open`)과 태스크가 인용한 결정과 다르게 말하는 곳(`conflicts`)을 인자 순서대로 출력합니다. 저장소에는 아무것도 쓰지 않습니다.

- `--provider`·`--model`·`--effort`는 `work scout`처럼 세션을 고정합니다. `--difficulty`는 받지 않습니다.
- `--parallel`(기본 3, 최대 8)은 동시에 도는 세션 수, `--timeout-ms`(기본 600000)는 세션 하나의 제한 시간입니다. `--dry-run`은 태스크마다 도구·모델·에포트만 보이고 모델을 부르지 않습니다.
- 실패하거나 시간이 끝나거나 답이 올바르지 않은 태스크는 `ok: false`와 `error`로 남습니다. 다시 돌리지 않으며 다른 태스크의 결과와 종료 코드 0은 그대로입니다.
- `spec/tasks/`에 없는 ID(완료된 태스크 포함)가 하나라도 있거나 쓸 수 있는 도구가 없으면 세션을 띄우기 전에 거절합니다.
- 읽는 동안 HEAD나 파일이 바뀌면 그 태스크에 `checkoutChanged`가 붙습니다. 되돌리지 않습니다.
- Ctrl+C나 SIGTERM은 도는 세션을 멈추고 새 세션을 띄우지 않습니다. 이때는 `ok: false`와 종료 코드 1입니다.

#### 맡김 세션의 난이도

난이도로 배정하는 도구([`agents-models`](#맡김-세션의-모델)의 기본값: `<도구>:difficulty`, `-`, 적지 않은 도구)에서 `run:`이 없는 맡김 세션의 모델과 에포트는 하는 일의 난이도로 정합니다.

| 하는 일 | 모델 계열 | 에포트 |
|---|---|---|
| 탐색(`work scout`) | 균형(계열 순위 2) | medium |
| 빈틈 읽기(`vibe task gaps`) | 가장 작은 계열(순위 1) | high |
| 비교 변형·scaffold(`vibe ab run`) | 균형 | high |
| loop 단위 | 균형보다 한 계열 위(순위 3) | high |
| 리뷰어(`run:`이 있어도) | 워커 모델의 계열(`plan`·`write`에서 한 계열 위가 돌았으면 일에 필요한 계열), 모르면 태스크 `run:`의 계열(둘 다 균형보다 작으면 균형), 둘 다 없으면 순위 3 | high |

- 난이도 이름은 `simple`(가장 작은 계열@high)·`normal`(위 표)·`hard`(순위 3@high)입니다. `work scout --difficulty <이름>`으로 넘기며 `--providers`의 모든 슬롯에 적용합니다. 비교는 `vibe ab start`·`run`의 `--difficulty <이름>`으로 넘기며 첫 세션에만 적용합니다. 다른 값은 거절합니다. 도구 자체 설정(`<도구>:own`)으로 돌게 되는 `--difficulty`는 세션을 시작하기 전에 `<도구>:difficulty`를 저장하라는 말과 함께 거절합니다(선호의 모델로 도는 경우는 제외).
- 리뷰어는 그 계열이나 더 큰 계열의 모델로만 돕니다. 다른 도구에 그런 모델이 없으면 그런 모델이 있는 도구가, 어디에도 없으면 가장 가까운 계열이 리뷰합니다.
- 리뷰어의 모델이 high를 받지 않으면 그 아래 가장 높은 에포트, 없으면 가장 낮은 에포트로 돕니다. `--reviewer-model`만 주면 그 모델도 high이고, 모델 목록에 그 모델이 없는 도구에는 배정하지 않습니다(남는 도구가 없으면 `model-unavailable`). 같은 계열의 다른 버전만 있는 도구도 제외합니다. Claude Code만 목록의 별칭(`opus` 등)이 그 계열의 전체 모델 ID를 대신합니다. `--reviewer-effort`·`--effort`와 `agents-efforts`의 `reviewer`는 high 대신 적용됩니다.
- 그 도구에 정확한 조합이 없으면 score가 가장 가까운 조합입니다. 같으면 같은 계열, 그다음 싼 쪽입니다.
- 그 도구를 쓸 수 없으면 다른 도구의 같은 난이도 조합, 그다음 score가 가까운 조합 순서입니다.
- `--provider`만 주면 그 도구에서 난이도에 맞는 모델을 고릅니다. `--model`만 주면 그 모델에 난이도의 에포트를 맞춥니다.
- `work scout --effort <level>`은 난이도의 에포트만 바꿉니다. 계열은 `--difficulty`(없으면 `normal`)의 것이고, 그 도구에 그 계열이 없으면 고정하지 않았을 때 고를 계열입니다. 그 계열이 에포트를 받지 않으면 가까운 조합으로 바꾸지 않고 넘어가거나 거절합니다([병렬 탐색](#병렬-탐색)).
- `vibe loop --review`가 만든 수정 태스크는 고치는 태스크에 적힌 `run:`을 그대로 싣습니다. 그 태스크에 `run:`이 없으면 수정 태스크에도 없고, 위 표의 loop 단위 조합으로 돕니다.
- 모델 목록을 읽을 수 없는 도구에는 모델·에포트를 넘기지 않습니다.
- 기본 정책에서 `agents-models`에 고른 모델과 추가 계정 없이 `vibe loop --provider`나 `work run`의 도구 고정을 쓰면, 태스크 `run:`은 적힌 대로 넘깁니다. `plan`·`write`는 `run:`이 있어도, 그 도구가 고정한 도구와 달라도 카탈로그를 읽어 고정한 도구의 두 계열을 견줍니다. `run:`이 없는 단위와 리뷰어는 카탈로그를 읽어 난이도의 조합으로 돌립니다. 자체 설정(`<도구>:own`)인 도구는 자체 설정으로 돌립니다. 고정한 도구는 카탈로그에 로그인 안 됨으로 나와도 그대로 돌립니다.
- Chat 조정자와 상시 서버의 로비에는 난이도를 적용하지 않습니다. 도구의 기본 설정으로 돕니다.

#### 맡김 세션의 모델

`agents-models`는 맡김 세션(loop 단위, `work run` 워커·리뷰어, `work scout`, `vibe ab run` 변형·scaffold)이 쓸 모델을 도구마다 고르는 설정입니다. 예: `gusta config --set agents-models=claude:opus,codex:own`.

| 값 | 그 도구의 맡김 세션 |
|---|---|
| `<도구>:difficulty`(기본값. `-`와 적지 않은 도구도 같음) | 태스크 `run:`, 없으면 [난이도](#맡김-세션의-난이도)의 모델·에포트. 리뷰어는 `run:`이 있어도 난이도의 리뷰어 줄을 따른다 |
| `<도구>:own` | 도구 자체 설정. 선호나 태스크 `run:`이 그 도구를 지목하면 그 모델·에포트를 받고, 그 밖의 세션은 난이도의 것도 받지 않는다(`source:'own'`, 아무것도 받지 않은 세션) |
| `<도구>:<모델>` | 고른 모델 하나 |

- 직접 넘긴 `--provider`·`--model`·`--effort`는 세 경우 모두 우선합니다.
- 자체 설정에서 `run:`의 모델·에포트는 loop 단위와 `work run` 워커가 그 도구에서 돌 때만 받습니다. 리뷰어는 `run:`을 받지 않고, 탐색·변형에는 태스크가 없습니다. 지금 못 쓰는 `run:`은 빼고 자체 설정으로 돕니다.
- 자체 설정으로 돈 세션이 빈손으로 끝나면 다른 도구로, 없으면 같은 도구의 같은 설정으로 한 번 더 돌립니다. 모델을 올리지 않습니다.
- 배정된 도구에 고른 모델이 있으면 선호나 태스크 `run:`의 모델 대신 그 모델로 돌립니다(`source:'setting'`). 도구를 고르는 순서는 바꾸지 않고, `--model`을 직접 넘기면 그 값이 우선합니다.
- 에포트는 태스크 `run:`의 값이고, 리뷰어는 `run:`과 관계없이 high입니다. 그 모델이 지원하지 않으면 그보다 낮은 것 중 가장 높은 에포트를, 낮은 것이 없으면 가장 낮은 에포트를 씁니다. `run:`이 없으면 난이도의 에포트를 같은 방법으로 맞춥니다.
- 도구가 지금 제공하지 않는 모델은 무시하고 경고합니다.
- 조정자 대화의 모델, probe, Yammy에는 적용하지 않습니다.

| 키 | 뜻 |
|---|---|
| `remaining` (`vibe status --compact`) | `columns` 순서대로 `rows`에 태스크의 id·title·dep·st·runnable과 지정된 경우 run을 담는다. todo는 st로, 실행 가능 여부는 runnable로 본다. 총수는 counts.todo·counts.runnable에 있다. ID가 중복되거나 행이 불완전하면 원래 목록을 돌려준다. `--section`과 별도로 쓴다. |
| `routing[]` (`vibe loop --dry-run --compact`) | 배정·추천·근거·제외 사유가 같은 연속 태스크의 ID를 `tasks`에 모은다. 실행 디렉터리 아래의 개별 제어·알림 파일 경로는 생략한다. 배정은 예고 시점 기준이며 실행할 때 다시 정한다. `launch.command`에 `--compact`는 들어가지 않는다. |
| `routing[]` (`vibe loop --dry-run`) | 남은 태스크(`--tasks` 범위)마다 `task`·`recommended`(태스크 `run:`)·`run`(실행할 조합)·`source`(`preference`(조정자의 선호)·`task`·`nearest`·`default`·`score`(점수가 `run:`이나 첫 도구와 다른 도구, 또는 한 계열 위의 모델을 고름)·`own`(도구 자체 설정)·`setting`(`agents-models`에서 고른 모델)·`explicit`·`escalated`(무진행 뒤 승격)·`none`)·`skipped`(추천을 못 쓴 이유: `not-in-policy`·`over-switch`·`not-logged-in`·`not-installed`·`model-unavailable`·`effort-unsupported`·`pinned-tool`·`blocked`)·`policy`(정책 출처)·`preference`(선호를 준 경우)·`warning`(낡은 해석이거나 `agents-models`의 모델을 무시했을 때만) |
| `launch` (`vibe loop --dry-run`) | `{command, wait}` — `command`는 이번 실행을 시작할 정확한 loop 명령 줄, `wait`는 기다리는 방법 한 문장(하네스에 완료 알림을 주는 백그라운드 도구가 있으면 그것으로, 없으면 blocking 호출 한 번. sleep하며 반복 조회하지 않음) |
| `objectiveComplete` (`vibe loop` 결과·종료 알림·`loop.json`) | 요청한 범위가 막힘 없이 끝났을 때만 `true`인 계산 값. 판단할 수 없으면 `false` |
| `continuation` (같은 곳) | `kind`(`done`·`run`·`user`)·`next`(영어 지시 한 줄)·`command`(`kind`가 `run`일 때만: 다음에 실행할 정확한 한 줄). `done`은 보고만, `run`은 `command`를 실행하고 기다림, `user`는 `next`("report to the user:"로 시작)를 사용자에게 보고. 조건은 [종료 영수증](autopilot.md#종료-영수증과-이어가기) |
| `route` | 실제 dispatch의 `{tool, model, effort, source, recommended}` — loop의 manifest `dispatches[]`·`unit-route` 이벤트·단위 job, `work run`의 attempt `dispatch.route`·`workerRoute`·어댑터 payload. |

**사용량 한도 폴백.** 내장 어댑터(`bin/gusta-agent-adapter.mjs`)는 실패를 분류합니다: `usage-limit`(범위 `tool` 또는 `family` — Claude session·weekly는 도구 전체, Opus·Sonnet은 계열)·`rate-limit`·`overloaded`·`auth`이면 stdout에 `{"failure":{kind, scope, tool, family?, model?, resetAt?, message}}` 한 줄을 쓰고 종료 코드 75로 끝납니다(그 밖은 1). 리셋은 Claude `resetsAt`, 없으면 "resets 3:45pm"(로컬, 지난 시각이면 다음 날), Codex "Try again at …"이고, 모르면 30분에서 같은 대상이 반복될 때마다 두 배(최대 5시간)입니다. `usage-limit`·`rate-limit`은 clone 공용 `<git common dir>/gusta/v1/limits.json`(`{tool, family?, reason, resetAt, since, source, hits}`)에 남아 모든 worktree의 `vibe loop`·`work run`·`vibe ab run`·`work scout`·preflight probe가 피하고, 리셋이 지나면 풀립니다. 그런 실패는 `vibe loop`의 단위·사다리·연속 실패와 `work run`의 `max-task-runs`에 세지 않고 같은 태스크를 정책의 도구 안 다음 조합으로 다시 띄웁니다(`overloaded`는 같은 조합 1회 재시도 뒤, `auth`는 그 도구를 이번 실행에서 빼고 결정함에 parked). 모두 막히면 `vibe loop`은 첫 리셋이 작업 시간 안이면 모델 호출 없이 기다리고(이벤트 `limit-wait`, manifest `limitWait`), 아니면 `reason:'usage-limit'`·`hint`("<도구> <시각>까지 사용량 한도 — 그 뒤 다시 실행하세요", 알림 attention)로 멈춥니다. `work run`은 `--limit-wait-ms`(기본 5시간) 안의 리셋만 기다리고 아니면 `outcome:'usage-limit'`·`limit`·`hint`로 끝나며, 이후 `work next`는 `action:'usage-limit'`으로 결정함에 남기고 마감하라고 안내합니다. 기록은 loop manifest·결과 `usageLimits[]`, `work run` 결과 `limitHits[]`, 이벤트 `limit-hit`·`route-fallback`·`limit-stop`입니다.

`--force`는 로컬 수정 내용을 덮어쓸 수 있으므로 충돌 내용을 확인한 뒤 사용하세요.

그 밖의 명령은 주제별 문서에 있습니다: `vibe loop`·`vibe brief`는 [오래 맡기기](autopilot.md), `vibe check`·`vibe push`·`vibe ci wait`는 [브랜치·검증](branching.md), `vibe sketch`는 [개발 흐름의 gusta-sketch](workflow.md#기획하기--gusta-sketch), `vibe ab`는 [gusta-sketch 프로토타입](workflow.md#프로토타입--vibe-ab)(`vibe ab bench`는 [gusta-improve](self-improve.md#큰-개선을-측정해-고르기--gusta-improve)), `vibe observe`는 [observe](self-improve.md#평소-작업에서-재료-모으기--settings-observe), `work`는 [병렬 작업](parallel-work.md). 전체 옵션은 `npx @haeram/gusta vibe --help`·`npx @haeram/gusta work --help`로 봅니다.

### 상시 서버의 외부 접속

사설망 밖에서 상시 서버에 접속할 호스트 이름을 연결합니다. 서버를 실행하는 `gusta` 사용자로 실행합니다. 쓰는 방법과 한계는 [상시 서버 준비 안내의 외부 접속](vps-setup.md#외부-접속)에 있습니다.

| 명령 | 용도 |
| --- | --- |
| `gusta vps external connect <host> --token-file <file \| ->` | 호스트 이름 연결. 그 zone의 DNS 편집 토큰을 파일 또는 표준 입력(`-`)으로 받음 |
| `gusta vps external disconnect` | 연결 해제. 모든 외부 세션이 끝남 |
| `gusta vps external status` | 호스트 이름과 상태(`none`·`connecting`·`connected`·`manual`·`failed`) |

### 상시 서버의 에이전트 도구

상시 서버의 에이전트 도구(Claude Code, Codex, agy) 버전을 보고 뒤처진 도구를 업데이트합니다. 실행 중인 서버에 요청합니다. 언제 서버가 스스로 업데이트하는지는 [상시 서버 준비 안내의 에이전트 도구 업데이트](vps-setup.md#에이전트-도구-업데이트)에 있습니다.

| 명령 | 용도 |
| --- | --- |
| `gusta vps tools status` | 도구별 설치 버전(두 사본), 최신 버전, 뒤처진 시점, 마지막 업데이트 결과와 `host-tools-update` 값 |
| `gusta vps tools update` | 뒤처진 도구를 지금 모두 업데이트하고 끝난 뒤의 상태를 출력. 작업 중이면 거절하고 무엇이 작업 중인지 알려 줌 |
| `gusta web tools update --after-turn` | 로비 에이전트용. 바로 돌아오고, 요청할 때 열려 있던 로비 턴이 끝나면 업데이트를 시작 |

## 툴킷

여러 프로젝트에서 반복하는 일을 작업 템플릿으로 묶어 두면 다음 프로젝트에서 다시 기획할 필요가 없습니다. `/gusta create-toolkit`에 어떤 작업을 묶을지 알려 주세요. 이전에 시도한 방법과 실패한 이유, 효과가 있었던 방법, 다시 확인할 검사를 추려 새 템플릿을 만듭니다.

### 설치하기

먼저 `toolkit.json`과 템플릿을 확인하세요. 설치와 업데이트 과정에서 툴킷이 지정한 `hooks.license-check` 명령이 실행될 수 있습니다. `--dry-run`은 이 명령을 건너뛰고 설치 계획만 보여 줍니다.

```bash
npx @haeram/gusta toolkit add ./sample-kit --dry-run
npx @haeram/gusta toolkit add ./sample-kit --answers answers.json
npx @haeram/gusta toolkit status
```

일반 질문에는 터미널에서 답하거나 `--answers`로 JSON 파일을 지정합니다. 답은 `spec/kits/<name>/INTAKE.md`에 들어가므로 비밀값은 별도 입력란이나 환경변수로 전달하세요. 비밀값은 저장소 밖에 보관합니다. `status`로 작업 진행 상황, 산출물, 비밀값 제공 여부와 지출 한도를 확인할 수 있습니다.

설치하면 기획 문서와 작업 목록이 바뀝니다. 구현은 `/gusta`로 시작하세요. `toolkit update ./sample-kit`은 아직 시작하지 않은 작업만 갱신합니다. `toolkit remove sample-kit`은 시작 전인 작업만 지우며 비밀값도 지우려면 `--purge-secrets`를 붙입니다.

### 만들고 검증하기

| 명령 (`npx @haeram/gusta` 뒤에 입력) | 용도 |
| --- | --- |
| `toolkit harvest` | 분야별 작업 이력 요약. `--match`로 검색하거나 `--ref`로 관련 결정을 지정 |
| `toolkit manifest` | `toolkit.json` 항목과 템플릿 작성 규칙 확인 |
| `toolkit lint ./sample-kit --source .` | 빠진 항목과 원래 프로젝트의 이름, 경로, 작업 번호가 남았는지 검사 |
| `toolkit verify ./sample-kit` | 예제 프로젝트 사본에 실제로 설치하고 작업을 실행해 결과 확인 |

## Yammy

Yammy에서는 기획 에이전트가 제안을 만든 뒤 봐 달라고 합니다. 바로 시작하려면 웹 클라이언트의 **Yammy now**, VS Code의 **GUSTA Chat → Yammy**를 누르거나, Claude Code에서 `/gusta-yammy`, Codex에서 `$gusta-yammy`를 입력하세요. 간격으로 시작하려면 늘 켜진 서버에서 `gusta config --set yammy-interval=1d`처럼 정하세요(기본 `off`). 실행의 대화에 글을 쓰면 넘겨받습니다. [실행, 간격, 넘겨받기](self-improve.md#yammy로-제안-받기)

터미널에서 `orchestrator`를 `claude` 또는 `codex`로 설정하고 프로젝트에 스킬을 설치했다면 다음처럼 요청할 수 있습니다. `gusta run`은 요청을 기본 진입 스킬에 전달하고, 이 스킬은 첫 단어 `yammy`를 보고 나머지 요청을 Yammy에 넘깁니다.

```sh
gusta run -- "yammy 30분 동안 시작 속도를 개선해 줘"
```

실행의 수명 주기 명령입니다. 보통은 스킬과 서버가 부릅니다. 한 프로젝트에서 실행은 하나만 돕니다. `run-start --series`는 실행을 첫 제안과 함께 시작하고, 앞 제안이 끝나면 `run-continue`가 같은 마감·범위·초점으로 다음 제안을 새 대화에서 시작합니다. `--series` 없는 실행은 첫 제안으로 끝납니다. `run-stop`은 작업 중인 제안 하나를, `--all`을 붙이면 실행 전체를 멈춥니다. 제안할 것 없음·사용량 한도·오류·시간 제한은 실행을 끝내고, 남은 시간이 20분보다 적거나 질문·되풀이로 끝난 제안이 셋 이어지면 `run-continue`가 실행을 끝냅니다. 간격은 실행의 시작부터 셉니다.

```bash
npx @haeram/gusta vibe yammy run-start --hours 1.5 --json   # 제안 하나
npx @haeram/gusta vibe yammy run-start --series --focus "첫 화면" --conversation <id> --json   # 이어지는 실행의 첫 제안
npx @haeram/gusta vibe yammy run-continue --conversation <id> --json   # 다음 제안
npx @haeram/gusta vibe yammy run-status --json              # 실행과 그 제안들(series), 기다리는 제안, 간격
npx @haeram/gusta vibe yammy run-take --id <run> --json     # 소유자가 넘겨받음
npx @haeram/gusta vibe yammy run-stop --id <run> --reason owner --json   # 이 제안만 멈춤
npx @haeram/gusta vibe yammy run-stop --reason owner --all --json        # 실행 전체를 멈춤
```

아래는 이전 실행이 저장한 후보를 이어서 처리하거나(다른 기기에서도) 고를 때 쓰는 명령입니다. 원래 checkout에서 실행하며 각 후보의 작업은 응답의 `targetRoot`에서 진행합니다.

```bash
npx @haeram/gusta vibe yammy open --tag trial01 --hours 1.5 --json
npx @haeram/gusta vibe yammy status --tag trial01 --json
# 구현과 별도 검토가 끝난 후
npx @haeram/gusta vibe yammy save --tag trial01 --file <review.json> --json
npx @haeram/gusta vibe yammy next --tag trial01 --json
npx @haeram/gusta vibe yammy close --tag trial01 --json
npx @haeram/gusta vibe yammy list --tag trial01 --json
npx @haeram/gusta vibe yammy pick --tag trial01 --commit <selected-sha> --json
npx @haeram/gusta vibe yammy journal --file <name.jsonl> --json
```

- `open`은 같은 tag면 원래 예산으로 재개합니다. `status`의 `remainingMs`·`canStart`로 새 배정 여부를 판단합니다. 보류한 초안은 `next --reason '<이유>'`로 남깁니다.
- 작업 폴더 준비에 실패하면 `prepare-failed`가 남고 새 작업을 배정하거나 저장할 수 없습니다. 준비 명령을 고친 뒤 새 실행을 시작하세요. 마감 뒤에는 새 후보를 시작할 수 없지만, 이미 검토한 결과는 실행을 닫기 전까지 저장할 수 있습니다.
- `save`의 [검토 JSON](../skills/gusta-self-improve/references/workflow.md)은 실제로 검토한 후보의 HEAD와 일치해야 합니다. 원격 실패는 `save --tag <tag>`로 같은 커밋을 재시도합니다.
- `open`·`next`·`save`·`close`는 끝날 때마다 실행 기록과 미검토 후보의 커밋을 원격 `refs/gusta/yammy/<tag>/`에 올리고 `published`로 알립니다. 실패(`push-failed`)는 `next`의 명령으로 다시 올립니다. 실행 기록이 없는 기기에서는 `open --tag <같은 tag>`가 원격 사본을 받아 이어 갑니다. tag는 `list`의 `runs`에 있습니다(후보 목록과 따로 나옵니다). `remote-ahead`는 다른 기기가 더 진행했다는 뜻이며 `open`으로 먼저 받습니다. 미검토 커밋 없이 `close`하면 사본을 지우고 `remoteCopy.removed`로 알립니다.
- `journal`은 [실험 기록](../skills/gusta-self-improve-remote/references/experiments.md)을 원격 `refs/gusta/journal/<파일 이름>`과 맞춥니다. 이 기기에 없는 줄은 받고 새 줄은 올립니다.
- 자동 업로드를 끈 상태에서 저장한 후보는 같은 복제본에서 계속 고를 수 있습니다. 설정을 다시 켜도 이전 후보를 자동으로 올리지 않습니다. 업로드에 실패한 후보는 재시도가 성공할 때까지 목록에 나오지 않습니다.
- `list`는 검토를 마친 후보만 반환합니다. `pick`은 사용자 선택마다 `--commit`을 반복하며 목록의 전체 SHA를 받습니다. 응답의 새 tag와 작업 공간에서 [검수](branching.md#검증과-push)합니다. 선택만으로는 통합이나 배포가 실행되지 않습니다.
- 명시적인 배포 요청에는 `vibe deploy --verified-commit <landed-sha> --diff-base <pick-base> --wait-ci`로 양쪽 커밋을 확인합니다. 선택 밖의 변경이 있으면 일반 배포로 우회하지 않습니다.

## 기존 프로젝트 이관

기존 프로젝트의 `agents` 순서와 `orchestrator` 설정은 그대로 유지됩니다. `orchestrator`가 프로젝트와 전역에 모두 없으면 `off`입니다. 업데이트해도 새 공급자에 로그인할 필요가 없습니다. 스킬은 호출한 세션이 계속 조정합니다. 터미널에서 시작할 때만 `gusta vibe settings --set orchestrator=codex`처럼 원하는 도구를 선택하세요.

`spec/STATE.md` 없이 스킬만 설치했다면 아래 1단계까지만 실행하세요.

`/gusta update`는 새 버전 확인 → 프로젝트 규칙 조사 → 설치·구조 이관 → 문서·설정·실제 실행 대조 → lint → 커밋을 수행합니다. 최신 버전이어도 조사를 생략하지 않습니다. 실제 정책 차이는 프레임워크 기본 절차에 맞추는 안과 원문·범위·영향을 보여 주고 괜찮은지 확인한 뒤 반영합니다.

`gusta upgrade-context --all --out <대상 프로젝트 밖 임시 파일>`은 문서·지침·구현 후보 목록과 설정 출처를 한 번만 계산해 파일에 쓰고(한 줄에 항목 하나), 표준 출력에는 snapshot·total 요약만 냅니다. 파일을 나눠 읽고, snapshot을 확인하려고 다시 실행하지 않습니다. 정책 일치 판정이나 본문 읽기를 대신하지 않습니다. 목록의 complete는 정책 검토 완료가 아닙니다. 실제 원문·참조·적용 범위와 소유권은 [프로젝트 규칙 대조](../skills/gusta-update/references/project-rules.md)대로 확인합니다. 직접 이관할 때는:

1. `gusta outdated`로 설치 버전·최신 버전·그 사이 변경(`changes`)을 봅니다. 그다음 `gusta install --dry-run` → `install` → `check`. 설치는 `.claude/skills`·`.codex/skills`·`.codex/gusta`·`.agents/skills`·`.agents/gusta` 중 선택한 경로와 잠금 파일을 갱신하고, 로컬에서 고친 스킬 파일은 충돌로 보고하며 `--force` 없이 덮어쓰지 않습니다. STATE가 있으면 등록 표시도 갱신합니다. SETTINGS `agent-block`이 true인 프로젝트는 `install` 뒤 `agent-block`으로 지침 파일의 gusta 블록도 갱신해야 `check`가 통과합니다.
2. `lint`로 기존 문서를 검사합니다. 새 검사는 기존 문서를 오류로 만들지 않고 경고·검토 후보로 알립니다.
3. `gusta migrate --dry-run` → `migrate`로 구조 변경을 이관합니다(예: STATE cfg push·plan → `spec/SETTINGS.md`, STATE의 `active`·`inbox`·`log` → 조정 브랜치의 `SESSIONS.md` — 결과 `sessions`에 옮긴 섹션과 커밋). 여러 번, 여러 checkout에서 실행해도 결과가 같습니다 — 조정 브랜치 히스토리에 한 번이라도 있던 inbox·log 줄은 다시 옮기지 않고(그 뒤 해소된 줄이 되살아나지 않게), 조정 브랜치가 이미 있으면 옛 active 행은 버립니다(세션이 다시 등록합니다. 결과 `sessions.dropped`). `coord` 이름(기본 `gusta`)의 코드 브랜치가 이미 있으면 거절하므로 `vibe settings --set coord=<다른 이름>` 뒤 다시 실행합니다. 옛 버전 CLI와 새 버전은 서로의 선점을 보지 못하니 한 프로젝트의 모든 기기를 함께 올립니다. `spec/FORMAT.md`는 이전에 설치된 템플릿(커밋된 lock·설치 사본, Git에서 읽음)과 줄 단위로 대조해, 이전 템플릿 그대로인 줄만 새 템플릿으로 바꾸고 프로젝트가 쓰거나 고친 줄은 그대로 남깁니다(결과 `applied`의 `format-template`). 남은 차이는 `format.missing`(새 패키지 줄)과 `format.extra`(줄마다 `provenance`: `previousTemplate`·`projectOwned`·`unknown`)로 보고하며, 이전 템플릿을 알 수 없으면(`unknown`) 아무것도 바꾸지 않습니다. 새 줄은 옮기고 프로젝트가 고친 규칙은 남깁니다. `spec/reports/`가 남은 프로젝트에서는 `migrate`가 추적 중인 보고서를 지우며 내용은 Git 이력에 남습니다(결과 `applied`의 `reports-removed`). 추적되지 않았거나, 커밋하지 않은 변경이 있거나, 그 tag의 세션이 조정 기록에 등록된 채 열려 있는(`to:-`) 보고서는 남기고 이름을 알립니다(`reports.kept`). `unset`이 있으면 `/gusta init`으로 정합니다. FORMAT에 옮기기 전까지 스킬은 프로젝트 FORMAT에 없는 표기(예: `→!`·`→=`·`→~`)를 쓰지 않습니다.
4. 버전별 이관 항목은 [CHANGELOG](../CHANGELOG.md)에 있습니다.
