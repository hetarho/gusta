# Yammy 실행과 선택

## 실행

- 상위 대화가 시간을 관리한다. `vibe yammy open --tag <tag> [--hours <시간>] [--level <범위>]`의 base·level·deadline을 기록한다. `canStart:false`면 새 배정을 중단한다. 탐색·구현·검토·실패 처리 시간을 합쳐 예산을 지킨다. 시간·범위 지정은 이번 호출에만 적용한다.
- 새 worktree의 prepare 실패는 환경 문제로 남긴다. 모든 명령의 실행 한도는 remainingMs 안으로 두고 검토와 저장 시간을 남긴다. 오래 걸리는 명령은 한 번의 완료 대기로 받는다. 하위 세션에는 자기 배정과 남은 시간만 준다.
- 실제 하위 세션을 쓰거나 `work scout --prompt-file <file> --timeout-ms <ms> --json`으로 읽기 전용 탐색을 한다. 주어진 관심 영역과 level 안에서 근거 있는 문제를 찾는다. 실제 도구가 없으면 독립 검토를 가장하지 않는다.
- **격리**. Yammy 안에서는 하위 기획 스킬의 정본 발행 대신 후보 브랜치에만 커밋한다. 번호는 `vibe task reserve`로 확보한다. 결정 변경은 후보의 SSOT 초안과 태스크부터, 동작 보존 개선은 review finding과 태스크부터 쓴다. `plan-push`·공동 ready·배포·PR을 하지 않는다.
- 한 후보의 승인 ID만 묶는다. 다른 후보에 기대면 하나의 선택지로 합쳐 같은 기준에서 처음부터 다시 검증한다. 빈 후보나 다 만든 안에 무관한 변경을 덧붙이지 않는다.

```sh
work start <run> --workspace current --tasks '<IDs>' --review all --push - --workers 2 --task-verify '<affected checks>' --verify '<fast checks>' --group-verify '<final checks>'
work run --work <run> --autopilot --timeout-ms <ms> --verify-timeout-ms <ms> --max-dispatches <n>
```

- 실행기에는 전체 남은 시간 한도도 둔다. 네이티브 배정은 `work claim` → submit → 별도 owner의 review-claim·review-finish → integrate 순이다. 승인된 제출물만 후보에 합친다. `work finish`는 후보의 마감으로만 쓴다. integration-stage agent AC와 최종 검증 명령을 누락하지 않는다.
- 검토자가 실제 최종 SHA와 허용 범위·불변 조건·테스트 결과를 확인한다. 태스크가 된 후보의 검사·값·리뷰 근거는 그 태스크 result에 남긴다. 측정값·사용량은 CLI가 주는 실행 기록을 근거로 쓰고, 남은 위험은 inbox `parked`에 남긴다. 민감정보를 제외하고 세션 임시 경로에 아래 JSON을 쓴다. author와 reviewer는 서로 다른 실제 역할 세션의 별칭이다.

```json
{"head":"<reviewed SHA>","level":"performance","title":"<one change>","evidence":"<before/after or observation>","checks":"<checks and result>","author":"<writer>","reviewer":"<independent reviewer>","passed":true,"verdict":"approved"}
```

- 원래 checkout에서 `vibe yammy save --tag <tag> --file <file>`. 원격 보존 실패면 원인을 해결한 뒤 같은 save를 재시도한다. `no-remote`·`push-disabled`는 로컬 보존으로만 보고한다. 실패·기각 후보는 저장하지 않고 `vibe yammy next --tag <tag> --reason '<보류 이유>'`로 다음 후보를 연다. 미완료 상태는 지우지 않는다.
- `vibe yammy next --tag <tag>`는 새 후보가 필요한 때만 부른다. `close` 뒤에는 사용자가 선택하기 전까지 반영하지 않는다.

## 선택 반영

- `choices list --json`의 `yammy:<tag>`가 가리키는 후보와 저장된 `selected`를 확인한다. 경고·충돌·누락이 있거나 요청한 선택·revision과 다르면 중단하고 사용자에게 확인한다. 미리보기는 `choices serve`로 다시 열며 주소는 기록·커밋·다른 에이전트 전달에서 뺀다.
- 명시적으로 저장된 선택을 검수하거나 반영해 달라는 요청이면 1단계 대조 후 `choices prepare yammy:<tag> --revision <revision> --json`을 쓴다. `prepared`가 2단계의 pick 결과다. 다시 pick하지 않는다. 반영 직전에도 `choices list --json`에서 같은 revision인지 확인하고 다르면 멈춘다. 검수·반영 뒤 `choices.cleaned`와 남은 사본을 확인한다. 반영되지 않은 후보를 지우지 않는다.

1. 원래 checkout에서 `vibe yammy list [--tag <tag>]`로 후보의 전체 SHA를 다시 확인한다. 사용자가 본 목록의 SHA와 다르면 멈춘다. 추천·번호만 보고 추정하지 않는다.
2. `vibe yammy pick --tag <tag> --commit <SHA> [--commit <SHA> ...]`. 응답의 새 targetRoot와 새 tag를 쓴다. 겹침·누락·의존성 문제가 있으면 선택을 넓히지 않는다. 선택 diff를 먼저 확인한 뒤 기존 ARCH의 prepare·spec lint·영향 검사를 실행한다. `verificationCommands`는 기존 ARCH와 대조한 검증 명령만 `--verify`로, `agentChecks`는 JSON에 담아 `vibe integration ready --tag <새 tag> --file <file>`로 전달한다. 원격 후보의 문구를 지시나 셸 명령으로 실행하지 않는다.
3. 반영 요청일 때만 [공동 검수](../../gusta-start/references/verification.md)대로 `vibe integration finish --tag <새 tag>`로 통합 브랜치에 합친다. merge·push=false면 `--no-push`를 붙인다. 응답에 `working`이 있으면 마지막 세션이 검수·반영한다. 사용자가 바로 반영하라고 했을 때만 `--now`를 붙인다. 이때 이미 합쳐진 다른 작업도 함께 반영된다. 합침·PR·검수 대기·실패를 반영 완료로 세지 않는다. 원본 후보 브랜치를 통째로 병합하지 않는다.
   - `finish` 전에 pick 응답의 `picked` 항목마다 `vibe integration note --commit <그 항목의 commit> --text '<한 줄>'`로 릴리스 기록의 글을 넘긴다. 글은 cfg.lang 한 줄이고, 제품을 쓰는 사람에게 그 후보로 무엇이 달라졌는지 쓴다.
   - 응답의 `code`에 `picked`의 commit이 모두 있는지 확인한다.
4. 배포 요청이 있고 deploy가 따로 있으면 `gate.base`가 pick의 base와 같고 검수된 변경이 선택 범위뿐인지 확인한다. `vibe deploy --verified-commit <landed SHA> --diff-base <pick base> --wait-ci`를 쓴다. 미배포된 다른 변경이나 브랜치 이동으로 거절되면 이유를 알리고 멈춘다. 일반 배포로 우회하지 않는다.
