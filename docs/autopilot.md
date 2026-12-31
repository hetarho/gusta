# 오래 맡기기

[README](../README.ko.md) · [개발 흐름](workflow.ko.md) · [브랜치·검증](branching.md) · **오래 맡기기** · [병렬 작업](parallel-work.md) · [자가 개선](self-improve.ko.md) · [CLI](cli.md)

`/gusta start`가 맡긴 실행의 결정·주차 규칙은 [개발 흐름의 실행하기](workflow-reference.ko.md#실행하기--gusta-start)를, 검증·반영 규칙은 [검증과 push](branching.md#검증과-push)를 따릅니다. 실행은 이미 만든 태스크만 합니다 — 기획과 태스크 만들기는 그 전에 [`/gusta sketch`](workflow-reference.ko.md#기획하기--gusta-sketch)에서 끝냅니다. `/gusta start <요청>`은 요청을 `--request-file`로 넘겨 첫 단위 세션이 SSOT·태스크로 옮기고, 이어지는 단위가 그 태스크만 구현합니다([요청 실행](workflow-reference.ko.md#실행하기--gusta-start)).

`/gusta start`를 받은 대화(시작 대화)는 구현·기획·수리를 하지 않습니다. 아래 `vibe loop`를 시작하고, 기다리고, [종료 영수증](#종료-영수증과-이어가기)을 판단해 보고합니다. 호스트(`vibe loop` 프로세스)가 단위마다 새 세션(단위 세션)을 띄워 일을 맡깁니다.

## 오래 맡기기 — `vibe loop`

```bash
npx @haeram/gusta vibe loop --tag k3f9 --dry-run --json      # routing: 태스크별 도구·모델·에포트, launch: 이번 실행을 시작할 명령 줄과 기다리는 방법
npx @haeram/gusta vibe loop --tag k3f9 --max-units 30 --max-hours 8 --json
# 이 태스크(와 이번 실행이 그것을 위해 만든 태스크)만
npx @haeram/gusta vibe loop --tag k3f9 --tasks 'T012 T013 T014' --json
# 사람이 실행 전체를 한 도구·모델·에포트로 고정할 때만
npx @haeram/gusta vibe loop --tag k3f9 --provider claude --model opus --effort high --json
# 실행 중 변경: 현재 단위를 끝낸 같은 호스트가 적용합니다. pending은 적용 완료가 아닙니다.
npx @haeram/gusta vibe loop --tag k3f9 --configure --no-push-each-unit --wait-ms 30000 --json
npx @haeram/gusta vibe loop --tag k3f9 --status --json
# 현재 단위와 마감 검증을 끝낸 뒤 정지
npx @haeram/gusta vibe loop --tag k3f9 --stop-after-unit --json
# 즉시 취소(실행 중 단위도 종료, 새 마감 검증·반영 없음 — 커밋된 작업 사본은 원격에 올림)
npx @haeram/gusta vibe loop --tag k3f9 --stop --json
```

단위마다 어떤 AI가 도는지는 실행하는 모델이 아니라 CLI가 정합니다. 태스크의 `run:`은 일에 필요한 모델 계열과 에포트를 주고, 도구는 SETTINGS `agents` [정책 해석](cli.md#agents-정책) 안에서 [일의 종류와 남은 사용량의 점수](cli.md#일의-종류와-점수)가 고릅니다. 사용자가 지정한 도구는 점수와 관계없이 그대로 씁니다. `run:`이 없는 단위의 계열과 에포트는 [난이도](cli.md#맡김-세션의-난이도)가 정합니다. 모델 하나나 도구 자체 설정을 고른 도구는 [`agents-models`](cli.md#맡김-세션의-모델)를 따릅니다. 막힌 태스크를 푸는 단위·쪼개기·마감 수리 단위는 원래 배정보다 낮아지지 않습니다. `--dry-run`의 `routing`이 태스크별 `recommended`·`run`·`source`를 보여 주고, 실행 중에는 manifest의 dispatch·`unit-route` 이벤트에 실제 조합이 남습니다. Claude는 `--model`·`--effort`와 자식 환경의 `CLAUDE_CODE_EFFORT_LEVEL`(셸에 export한 값보다 우선하게)로, Codex는 `--model`(-m)·`-c model_reasoning_effort`로 받습니다. 사용률이 정책의 전환 비율(기본 90%) 이상인 계정은 그 아래인 계정이 있으면 빠집니다. 정책 문장이 저장된 해석과 다르면 멈추지 않고 기본 정책으로 배정하며 `routing`의 `warning`으로 알립니다 — `gusta agents policy --set`으로 다시 해석하면 풀립니다. `--provider`·`--model`·`--effort`는 사람이 실행 전체를 고정할 때만 씁니다.

반복기는 preflight·세션 행(조정 브랜치)을 한 번 준비한 뒤 태스크 하나마다, 또는 막히거나 끊긴 태스크를 풀고 쪼개는 기획 한 조각(gusta-update-ssot+gusta-create-task)마다 새 세션을 시작합니다. 새 기능은 기획하지 않습니다 — 실행할 태스크가 없고 태스크로 안 쪼갠 SSOT 변경·채택된 review·미룬 구상만 남으면 `needs-sketch`로 멈추고 `/gusta sketch`로 태스크까지 만든 뒤 다시 실행하라고 안내합니다(아무것도 없으면 `no-work`). 시간 한도의 마지막 구간은 **마감 전용**입니다 — 그 구간에 들어서면 새 단위를 시작하지 않고(`reason: final-window`, 단위의 상한도 이 구간 시작까지라 실행 중이던 단위가 구간을 먹지 않습니다) 통합 브랜치에 병합하고 [마감](branching.md#마감)을 판정합니다. 일하는 다른 세션이 있으면 병합만 하고 끝나며, 마지막 세션이면 전체 검사 한 번 뒤 push·CI까지 진행합니다. 전체 검사가 실패하면 호스트가 실패한 명령을 담은 수리 태스크 하나를 대기열에 넣고, 다음 실행의 단위 세션이 고칩니다([종료 영수증](#종료-영수증과-이어가기)). 끝나면 검사 시도·실패·남은 수리 태스크·push 여부를 반환합니다. 구간 길이는 실측입니다: `vibe check --tier batch`·`work finish`가 기록한 전체 검사 시간의 2배(첫 검사와 재검사) + 최근 단위 시간 + (push 브랜치가 있으면) CI 대기 시간. 아직 한 번도 측정되지 않았을 때만 max-hours의 20%를 쓰고, 측정은 단위 경계마다 다시 읽습니다. `--final-reserve-hours`로 직접 정할 수 있습니다.

### 단위 상한과 이어가기

**단위 상한은 멈춘 세션을 끊는 장치이지 실행의 끝이 아닙니다.** 단위 하나는 `--timeout-ms`(기본 1시간)까지, explore 태스크는 timebox+30분까지 돕니다(남은 작업 시간에 timebox가 들어가지 않으면 그 태스크는 건너뛰고, 그것만 남으면 `explore-no-time`으로 마감합니다). 단위가 남긴 미커밋 변경은 결과(완료·`continue`·`blocked`·실패·끊김)와 무관하게 ref(`refs/gusta/units/<tag>/…`)에 스냅샷한 뒤 그 경로만 HEAD로 되돌리고, 다음 단위가 그 스냅샷에서 이어갑니다. 이전 버전이 남긴 미커밋 변경도 HEAD가 같은 tag의 마지막 단위가 끝난 자리 그대로면 다음 실행이 스냅샷으로 받아들입니다. 단위는 남은 일을 `continue`(next에 남은 일)로 넘기고, `blocked`는 외부 의존성과 재개 조건(`blocker.dependency`·`blocker.resume`)이 있을 때만 씁니다 — 없으면 어댑터가 같은 세션에 한 번 되돌려 일을 마치게 하고, 그래도 blocked면 `continue`로 받습니다. 커밋도 새로 체크한 acceptance도 없이 끝난 태스크의 다음 단위는 정책 안의 다른 도구나 상위 tier로 승격하고(`--provider` 고정은 유지) 결정함에 decided로 남깁니다. 같은 태스크가 다시 끊기거나 `continue`로 끝나면 한 단위에 맞게 쪼개는 기획 단위를 돌리고, 쪼갠 뒤에도 끊기면 inbox에 parked로 남기고 다른 태스크로 넘어갑니다. 변경 없이 끊긴 단위만 실패로 세며(2회 연속이면 `session-failures`로 정지), 실패로 멈춰도 앞 단위들이 커밋한 코드는 병합·마감을 거칩니다. 이어받은 태스크가 끝나면 스냅샷 ref를 지우고, 남은 ref는 실행 기록에 남습니다.

### 사용량 한도와 폴백

AI 도구가 토큰·사용량 한도에 걸리면 그 단위는 **실패가 아니라 시도 하나**로 봅니다. 어댑터가 도구의 출력(Claude: 거절된 `rate_limit_event`·오류 result·API 재시도, Codex: 끝부분의 `turn.failed`·`error`)을 `usage-limit`(도구 전체 또는 Opus·Sonnet 같은 모델 계열)·`rate-limit`·`overloaded`·`auth`로 분류해 리셋 시각과 함께 넘기면(`resetsAt`, "resets 3:45pm", "Try again at …"; 모르면 30분, 같은 대상이 반복되면 두 배씩 최대 5시간), 반복기는 같은 태스크를 `agents` 정책의 도구 안 다음 조합으로 바로 새 세션에 다시 띄웁니다. 단위 수·사다리 칸·연속 실패에는 세지 않고, 미커밋 변경은 같은 스냅샷 경로로 넘깁니다(원인 `usage-limit`). 차단은 clone 공용 `<git common dir>/gusta/v1/limits.json`에 남아 다른 worktree·다른 반복기도 피하고, 리셋 시각이 지나면 저절로 풀립니다. `overloaded`는 기록하지 않고 같은 조합으로 30초 뒤 한 번 더, 그래도면 다음 조합(갈 곳이 없으면 보통 실패)으로 갑니다. `auth`는 그 도구를 이번 실행에서 빼고 결정함에 "로그인 필요"를 parked로 남깁니다. 모든 조합이 막히면 첫 리셋이 작업 시간(마감 예약 구간 앞) 안일 때 모델을 부르지 않고 1분마다 정지 파일·설정 요청·마감만 확인하며 기다리고(`limit-wait`), 아니면 `usage-limit`으로 멈춰 다른 정지처럼 병합·마감을 마칩니다. 정지 알림은 attention이고 `hint`가 "<도구> <시각>까지 사용량 한도 — 그 뒤 다시 실행하세요"를 알려 줍니다(남은 도구가 모두 로그인 실패면 `needs-login`). 이벤트는 `limit-hit`·`route-fallback`·`limit-wait`·`limit-stop`로 남습니다. `work run`도 같은 분류로 `max-task-runs`에 세지 않고 진행분을 WIP 커밋한 뒤 다음 조합으로 넘기며, 모두 막히면 `--limit-wait-ms`(기본 5시간) 안의 리셋만 기다리고 아니면 `usage-limit`으로 끝납니다.

**태스크 완료는 단위의 보고가 아니라 spec 마감으로 셉니다** — `tasks/done/`에 `done@날짜`로 옮겨지고 STATE 행이 사라졌으며 새 lint 오류가 없어야 합니다. 어기면(손으로 닫은 태스크 포함) 고치는 단위를 한 번 주고 다시 어기면 parked로 넘기며, spec lint 오류나 미해결 마감 거절이 있으면 병합·마감하지 않고 마감은 실패로 끝납니다. 명시적 WIP 원격 인계는 가능하며, 시작 대화는 수리·주차 근거를 영수증으로 받아 `continuation`대로 처리합니다.

`--tasks 'T### …'`는 그 태스크만 합니다. 범위 밖 선행 태스크가 끝나지 않았으면 시작하지 않고, 이번 실행이 범위 태스크를 위해 만든 태스크(쪼갠 후속·선행·마감 수리)는 범위에 들어갑니다. 범위가 끝나면 `scope-done`으로 병합·마감을 하고 멈춥니다. STATE next 줄의 형식이나 갱신에 기대지 않습니다.

### 시간과 캐시

어디서 시간이 갔는지도 남깁니다. 단위마다 걸린 시간·그 안의 `vibe check` 시간·토큰 수를 기록하고, `loop.json`·결과 JSON의 `time`(`totalMs`·`units`·`gateMs`·`ciMs`·`hostMs`·`slowest`·`tokens`)으로 구현·기획·태스크 검사·전체 검사·CI·호스트 몫을 나눠 보여 줍니다. 다음 속도 개선은 이 숫자에서 고릅니다(`vibe check`를 거치지 않은 명령은 모델 시간에 포함됩니다). 태스크 검사는 결과 JSON `taskChecks`에 횟수·합계와 평균 60초가 넘는 명령으로 따로 나오고, 그런 명령마다 batch로 옮기자는 inbox `suggest`가 한 번 남습니다(이미 있으면 다시 넣지 않고, 옮길지는 사람이 정합니다).

단위마다 새 세션이어도 프롬프트 캐시를 버리지 않습니다. 시스템 프롬프트·도구 정의처럼 세션끼리 같은 앞부분은 새 세션의 첫 요청에서도 캐시에서 읽힙니다(실측: 새 헤드리스 세션 첫 요청에서 약 18K 토큰 캐시 읽기). 새로 쓰는 것은 단위마다 다른 스킬 본문·브리핑·태스크뿐입니다. 반대로 한 대화를 오래 이어 쓰면 매 턴 쌓인 맥락 전체를 다시 읽고, 캐시가 만료(Claude Code는 1시간)된 뒤에는 그 전체를 2배 값으로 다시 씁니다. 시작 대화는 종료 영수증만 받아 판단합니다. 할 일이 남았으면 직접 이어서 하지 않고 `continuation.command`로 다음 실행을 시작합니다. 실행기의 자동 회복 상한은 사용자 작업의 완료가 아닙니다. 이전 시도 이력과 사용자의 원래 마감·전체 예산·검증·권한을 유지하고, 같은 실행기를 새 예산으로 무작정 재시작하지 않습니다. CLI 결함은 결정함(`parked`)에 남겨 나중에 패키지에서 고칩니다. 작업이 끝난 뒤 사용자가 돌아올 때는 새 대화에서 `/gusta start`로 시작할 수 있습니다 — 필요한 상태는 태스크 결과·결정함·`vibe status`에 있습니다. 캐시를 살려 두려고 빈 요청을 보내지는 않습니다. 실제 비율은 결과 JSON `time.tokens`의 `cacheRead` 값으로 확인합니다.

### 종료 영수증과 이어가기

실행이 끝나면 시작한 대화와 알림에 다섯 가지(끝낸 태스크, 종류별로 더한 결정함 줄 수, 주차한 것, 못 돌았거나 통과하지 못한 검사, 다음 단계)가 남습니다.

loop가 끝나면 결과 JSON(`vibe loop … --json`)·종료 알림·`loop.json`에 같은 영수증이 남습니다. 시작 대화는 이 두 값으로 다음 행동을 정합니다.

- `objectiveComplete` — 요청한 범위가 막힘 없이 끝났을 때만 `true`입니다. CLI가 계산합니다: 깨끗하게 끝났고, 범위의 태스크가 모두 done이고, 이번 실행이 남긴 태스크화 안 된 일·주차·보류가 없고, 마감이 통과했거나 필요 없고, spec·CI 실패와 세션 밖 대기와 secret 유출이 없어야 합니다. 판단할 수 없으면 `false`입니다.
- `continuation` — 다음에 일어날 일 하나입니다. `kind`(`done`·`run`·`user`), `next`(영어 지시 한 줄), `command`(`kind`가 `run`일 때만 있는, 다음에 실행할 정확한 한 줄)를 가집니다.

| `kind` | 뜻 | 시작 대화가 하는 일 |
| --- | --- | --- |
| `done` | 요청한 범위가 끝남 | 결과를 사용자에게 보고합니다 |
| `run` | 새 단위 세션이 할 수 있는 일이 남음 — 대기 중인 수리 태스크, 리셋된 사용량 한도, 호스트가 다시 시도할 수 있는 보류된 마감, 기기 재시작이나 종료 신호(SIGTERM)로 끊긴 실행 | `command`를 그대로 실행하고 다시 기다립니다 |
| `user` | 그 밖의 모든 경우 — `next`가 "report to the user:"로 시작해 사람이 할 일을 말함 | 그 내용을 사용자에게 보고합니다 |

어떤 `next`·hint도 "이 세션에서" 이어서 하거나 병합하거나 고치라고 하지 않습니다. 회복할 수 있는 일은 호스트가 띄우는 단위 세션이 합니다 — 같은 실행 안에서, 또는 `continuation.command`가 시작하는 다음 실행에서입니다.

- **실패한 전체 검사**: 검사가 실제로 실패했으면(대기·보류가 아니라) 호스트가 실패한 명령을 담은 수리 태스크 하나를 대기열에 넣고 `kind: run`으로 끝냅니다. 다음 실행이 그 태스크를 보통 단위로 고친 뒤 검사를 다시 돌립니다. 수리를 두 번 이어 해도 실패가 줄지 않거나 환경 실패·시간 소진이면 마감을 끝내고 작업은 통합 브랜치에 남습니다.
- **land 충돌**: 호스트가 병합 단위 세션을 한 번 띄웁니다. 그 단위는 land와 통합 브랜치를 세션 worktree에 merge하고(rebase 없음) 양쪽의 의도를 모두 살려 커밋합니다. 풀지 못하면 `kind: user`로 끝납니다.
- **원격 무응답**: 호스트가 30초마다 다시 시도하고 10분이 지나면 `remote-unreachable`로 끝납니다. 연결을 복구한 뒤 안내된 `vibe integration finish`를 실행합니다.
- **기기 재시작**: 재시작에 끊긴 단위는 실패로 세지 않고, 시간과 단위가 남아 있으면 `kind: run`으로 같은 실행을 이어 갈 명령을 줍니다. 기록을 먼저 복구할 필요 없이 그 명령을 실행하면 끊긴 태스크가 남긴 변경부터 이어 갑니다.
- **`vibe task start`**: 태스크를 구현하는 세션이 부르는 명령입니다. 시작 대화가 부르면 거절되고 `vibe loop --tag <tag> --json`을 안내받습니다.

병합과 마감은 loop 사건으로 남습니다: `integration-merged`·`integration-merge-waits`(병합 결과), `shared-integration`(마감 결과), `integration-waiting`·`integration-settled`(원격 재시도), `integration-attention`(주인이 볼 관찰), `gate-failed`·`repair-merged`·`closing-ended`(실패한 검사와 수리), `land-conflict`·`land-synced`.

### loop와 E2E

단위 세션은 제품 단계와 무관하게 E2E를 실행하지 않고, 태스크 단계의 `vibe check`는 E2E 명령을 거절합니다. 마감의 전체 검사는 production 전이면 E2E만 하는 검사를 건너뛰어 `skipped[]`에 기록하고, production이면 선언된 E2E를 "CI에 둔다"는 hint와 함께 실행합니다. 전체 규칙은 [E2E](branching.md#e2e)에 있습니다.

### 실행·제어·알림

`.git/gusta/v1/loops/<tag>/loop.json`에 상태·로그·세션 ID·정지 파일 경로를 남깁니다. 시작하는 명령 줄과 기다리는 방법은 `vibe loop --dry-run --json`의 `launch`가 줍니다: 하네스에 완료 알림을 주는 백그라운드 도구가 있으면 그것으로, 없으면 blocking 호출 한 번으로 기다립니다. sleep하며 반복 조회하지 않습니다. `--detach`는 부모 터미널과 분리하므로, 시작 대화로 실제 완료 이벤트와 후속 실행을 돌려주는 연결이 있을 때만 사용합니다. 연결이 없으면 자동 후속/채팅 통지를 약속하지 않습니다. macOS에서는 caffeinate를 사용합니다. STOP 표식은 재시작 전에 직접 지웁니다. headless 세션 권한은 SETTINGS `permission-mode`(기본 `bypass`)를 따르고 메인 checkout에서 실측합니다. `acceptEdits`로 두었다면 필요한 명령을 `--allow-tool 'Bash(pnpm *)'`처럼 추가합니다. `--permission-mode`는 그 실행에만 적용됩니다.

**멈춘 자리는 원격에 있습니다.** SETTINGS `session-push`(기본 켬)와 원격이 있으면 호스트는 단위가 끝날 때마다, 그리고 완료·실패·사용량 한도·취소 어느 쪽으로 멈추든 세션 브랜치와 그 곁의 스냅샷·사다리(먼저 할 태스크, 이어가기·쪼개기 단계, 막힌 조합)를 작업 사본으로 올립니다 — land 반영·검증 주기와는 별개이고, 결과의 `sessionBranch`(와 그 `record`)가 올라갔는지 또는 이 기기에만 있는 이유(`no-remote`·`push-disabled`)를 말합니다. 호스트가 죽었으면 그 기기에서 `vibe loop --tag <tag> --recover-metadata`가 세션 행을 내려놓고 같은 사본을 올립니다. 다른 기기에서는 같은 tag로 `npx @haeram/gusta vibe session open --kind start --tag <tag> --json` 뒤 `npx @haeram/gusta vibe loop --tag <tag> --json`을 실행하면 그 브랜치를 합치고 스냅샷을 가져와 멈춘 단계부터 이어가며 결과 `continued`로 알립니다. 그 세션이 다른 기기에서 아직 살아 있거나 합칠 때 충돌하면 시작하지 않고 이유를 말합니다. 한 기기가 도는 동안 다른 기기가 이어 갔다면 먼저 돌던 쪽이 단위 뒤 `session-moved`로 멈춥니다. 기기를 옮기면 예산·마감·사용량 한도 기록·실패 계수는 새로 시작하고, 호스트가 죽을 때 돌던 단위의 미커밋 변경과 secret이 든 스냅샷(`-leak`)은 원래 기기에 남습니다.

작업 사본 업로드에 실패하면 영수증의 `sessionBranch.nextAction`을 확인합니다. 권한과 연결을 복구한 뒤 같은 작업 공간에서 `npx @haeram/gusta vibe session publish --tag <tag> --json`으로 실패한 커밋만 다시 올릴 수 있습니다. 기록한 원격·브랜치·커밋이 달라지면 거절합니다.

진행 보고는 `vibe loop --tag <tag> --wait-event unit-finished,needs-judgment,finished --json`을 백그라운드로 걸어 두는 방식입니다. CLI가 모델 호출 없이 다음 사건까지 기다렸다가 사건 한 줄과 `cursor`를 돌려주고, 시작 대화는 한 줄 보고한 뒤 `--after <cursor>`로 다시 겁니다. 같은 tag의 이전 run 사건은 건너뜁니다(`--run <runId>`로 고정, `--detach` 출력에 `runId`·`cursor`). 요청 한 줄로 시작한 실행(`/gusta start <요청>`)은 `--request-file`로 기획(SSOT·태스크)을 첫 단위에 맡기고, 그 단위가 만들거나 고쳤다고 보고한 태스크 중 커밋에서 확인된 것과 그 dep만 이어서 실행합니다. 절전 등으로 멈췄다 돌아온 실행은 단위 사이마다 land를 merge합니다(rebase 하지 않음). 충돌하면 호스트가 병합 단위 세션 하나를 띄워 풀고, 그 단위가 풀지 못하면 `land-conflict`로 멈춥니다. 다른 기기가 가져간 태스크는 멈추고 결정함에 남깁니다.

마감 시각은 `--deadline '<ISO with Z or offset>'`, 마감 전 예약 길이는 `--final-reserve-hours <hours>`로 각각 정합니다. 실행 중에도 `--configure`에 이 옵션을 넘겨 같은 호스트에 적용하고 receipt의 실제 deadline·workDeadline·예약 값을 확인합니다. pending이나 push 주기 변경만으로 마감이 설정됐다고 말하지 않습니다. 실행 중에는 `--status`로 heartbeat·요청/적용 설정·운영 오류를 보고, `--configure --no-push-each-unit|--push-each-unit`로 단위별 작업 사본을 끄거나 다시 켭니다(기본 켬) — 현재 단위가 끝난 뒤 같은 호스트에 적용되며 receipt의 `status:applied`로 확인합니다(pending은 적용 전). 단위별 작업 사본도 [작업 브랜치 보존 설정](branching.md#브랜치-전략)을 따릅니다. `--stop`·SIGINT·SIGTERM은 즉시 취소라 새 마감 검증·push를 시작하지 않고, `--stop-after-unit`은 현재 단위와 마감까지 마친 뒤 멈춥니다. 호스트는 조정 브랜치의 자기 세션 행만 정리합니다. 성공을 보고한 단위 뒤에 그 밖의 변경이 남으면 사람의 편집일 수 있으니 보존한 채 다음 단위와 게시를 멈춥니다(끝내지 못한 단위의 변경은 위처럼 스냅샷으로 넘깁니다). 종료된 호스트는 `--recover-metadata`로 정리합니다(세션 행을 내려놓고 작업 사본을 올립니다. 모델·land 반영·재시작 없음). 시작 때 알림 연결 여부를 표시합니다. `--notify-command`가 없으면 로컬 outbox만 남으며 사용자에게 자동 통지되지 않습니다. 훅 성공도 사용자 수신 증거는 아닙니다. 시작 대화는 종료 영수증의 실제 검증·반영·원격 WIP 보존·미완료 상태를 확인해 보고합니다. 독립 감시자·알림(`--notify-command`: 실패·판단 대기·종료 요약)·복구 계약은 [loop 제어 계약](../skills/gusta-start/references/loop-control.md)에 있습니다.

결정·주차 규칙은 [실행하기](workflow-reference.ko.md#실행하기--gusta-start)와 같습니다. 구현이 판단 문제로 막히면 기획 한 조각으로 해소해 재개하고, CI 실패는 근거를 담은 수정 태스크로 만들어 다음 단위로 먼저 실행합니다. 시간·단위·반복 실패 한도에 닿으면 `loop.json`에 우선 재개할 태스크를 남깁니다.

## 결정 브리핑 — `vibe brief`

구현 세션은 SSOT 문서·STATE·FORMAT을 통째로 읽는 대신 **그 태스크가 기대는 결정 블록**을 우선 받습니다. 단독은 `vibe brief`, 작업 묶음 워커는 `work brief`(실행기가 자동 전달), `vibe loop`의 단위가 같은 조립기를 씁니다.

```bash
npx @haeram/gusta vibe brief T201 --summary       # 전체 크기·섹션별 블록 수·조회 경로
npx @haeram/gusta vibe brief T201 --section decisions --offset 0 --limit 10 --json
npx @haeram/gusta vibe brief T201 --section guidance --offset 0 --limit 10 --json # 조건부 검증 지침
npx @haeram/gusta vibe brief T201                 # 작업 트리의 첫 페이지(미커밋 포함), 마크다운
npx @haeram/gusta vibe brief T201 --full          # 전체 브리핑, 마크다운
npx @haeram/gusta vibe brief T201 --ref HEAD      # 그 커밋만 기준
npx @haeram/gusta vibe brief AUTH-4               # 결정 하나 + 필수 의존 + 이 결정을 가리키는 곳(referrers)
npx @haeram/gusta vibe brief AUTH@3               # r3 이후 chg 줄과 바뀐 결정 (gusta-create-task 델타)
npx @haeram/gusta vibe brief T201 --deep --json   # 미분류 참조까지 끝까지, JSON
```

첫 페이지의 목표는 40,000바이트입니다. `readingComplete:no`가 보이면 안내된 `--only`나 `--section`으로 필요한 블록을 읽고, `next`가 있으면 그 명령으로 이어 가세요. 마크다운 후속 페이지는 안내문까지 28,000바이트에 맞춰 `--limit`보다 적게 담을 수 있습니다. 블록 하나가 더 크면 통째로 보여 줍니다. `--summary`와 JSON 페이지는 항목 수로 나눕니다.

조정 로그만 추가되면 같은 스냅샷으로 계속 읽을 수 있습니다. 브리핑에 실린 내용이 바뀌어 조회가 거절되면 `--summary`로 새 범위와 스냅샷을 확인하세요. 읽기 전용 환경에서도 조회할 수 있습니다. 태스크 시작 기록을 저장할 수 없고 기존 기록도 없으면 다음 조회의 기본 비교 기준은 그때의 HEAD입니다.

브리핑에는 태스크 본문, 상위 문서부터 정렬한 `gusta-first` 결정, 인용한 결정(`brief: cited`, 새 프로젝트 기본) 또는 인용 도메인의 현재 결정 전체(`brief: domain`), 필수(`→!`)·정본(`→=`) 참조를 끝까지, 인용 결정을 가리키는 결정, 전역 규칙(cfg `always`, 없으면 ARCH 전체), 관련 도메인의 flow·constraints, 뒤처진 base 이후 chg, 관련 결정함 줄이 들어갑니다. 빠진 것은 `## not included`, 문제는 `## issues`(complete:no, 종료 코드 1)에 남고 크기 때문에 잘라내지 않습니다 — 마지막 `end …` 줄이 없으면 출력이 잘린 것입니다. 참조 표기(`→!`·`→=`·`→~`·`→`)는 [FORMAT](../skills/gusta-create-architecture/assets/FORMAT.md) Notation에 있고, 기존 `→`는 추측으로 분류하지 않고 결정을 고칠 때 하나씩 표시합니다.

**범위와 전역 규칙** (STATE cfg): `- brief: domain|cited`, `- always: ARCH-1 ARCH-4 SEC`(결정 ID나 도메인, `-`는 없음). 둘 다 없으면 `domain`·ARCH 전체입니다. `cited`는 훨씬 작지만 **태스크가 지켜야 할 결정을 빠짐없이 인용할 때만** 안전합니다 — 기존 태스크가 그렇지 않다면 `domain`으로 두세요. 측정과 한계는 [0.7.0 보고](history/0.7.0.md)에 있습니다.
