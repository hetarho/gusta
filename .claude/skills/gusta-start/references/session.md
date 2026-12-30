# 실행기 밖 세션

시작 때 묻지 않는다 — 1절의 실행 정보를 보여 주고 바로 시작한다. 사용자는 돌아와 `/gusta start inbox 정리`로 승인 항목을 지우거나(`vibe inbox resolve --log`) 결정을 바꾸려면 /gusta sketch로 간다. `vibe status`의 `unfinished` 세션은 알리고, 요청받을 때만 잇는다.

시작 대화가 목표·마감·총 회복 예산을 소유한다.
- 쓰기 전 `vibe session open --kind start --tag <tag> --json`으로 받은 전용 worktree의 targetRoot/branch에서 실행한다(같은 kind·tag로 다시 열면 그 세션을 돌려준다). 원래 checkout의 미커밋 변경으로 거절되면 `--from-head`로 열고 결과의 `excluded`(새 worktree에 없는 파일)를 실행 정보에 보여 준다 — 맡김에서 그 파일이 맡길 태스크의 touches와 겹치면 그 태스크는 parked로 두고 나머지를 진행한다.
- hostManaged 단위는 기존 격리 공간을 검증해 잇는다. 호스트가 preflight·active·실행 기록·절전 방지를 준비하니 반복하지 않는다.
- 독립 probe가 필요하면 `vibe preflight --probe-workspace current --probe '<태스크 단계 명령>' --json`으로 실제 실행 공간을 확인한다. 의존성 부재·네트워크 제한·권한 거부를 구분하고, 네트워크 실패만으로 별도 worktree 의존성 설치를 반복하지 않는다.
- 작업 묶음 조정자는 실제 워커 공간에 맞는 probe를 쓰며 이 세션에서 세션 등록(`vibe beat --tag <tag> --mode autopilot`)·awake를 준비한다.

## loop 옵션

- 사용자의 마감 시각은 시간대를 확인해 `--deadline '<ISO with Z or offset>'`으로 넘긴다. `--final-reserve-hours`는 마감 전 검증·수정·CI 예약 **길이**이며 마감 시각이 아니다(생략하면 CLI가 실측으로 정한다). 시작 응답/status의 실제 deadline·workDeadline·예약 시간을 확인한 뒤에만 마감이 설정됐다고 말한다.
- 맡길 태스크는 `--tasks '<T### ...>'`로 넘긴다(next 줄에 기대지 않음, 끝나면 `scope-done`). 단위 상한은 `--timeout-ms`(기본 1시간, explore는 timebox+30분), `--permission-mode`는 사용자가 그 실행만 바꿀 때 넘긴다. 실제 실행 권한은 시작 probe로 확인한다.
- 시작 전 `--dry-run --compact`의 `routing`(tasks·recommended·run·source)을 실행 정보로 보여 준다.
- 이 대화의 첫 맡김 전과 맡긴 세션이 한도에 걸린 뒤에 `gusta agents brief`를 읽는다. 고른 조합은 `--prefer <tool>[/<model>][@<effort>][,…]`로 넘기고, 다른 조합이 돌았으면 이유와 함께 보고한다.
- `--prefer`는 점수를 올릴 뿐이라 다른 도구가 돌 수 있다.
- 선호의 모델·에포트는 태스크 `run:`보다 앞선다. `run:`대로 맡길 때는 `--prefer`를 붙이지 않는다.
- `--request-file` 실행의 `--kind`는 기획 뒤의 일이다. [조정자 절차](coordinator.md) 2절의 종류에서 고른다.
- `--provider`·`--model`·`--effort`는 사용자가 말한 것에만 쓴다.
- 지침이 작성 도구와 다른 리뷰를 요구하면 `--review risky|all`을 넘긴다.
- 실행 중 마감·예약·push 설정 변경, 즉시 취소, 단위 완료 후 정지는 [실행 중 제어·복구](loop-control.md)를 따른다.

loop는 `--dry-run`의 `launch.command`를 `launch.wait`대로 띄워 종료 영수증을 받는다. `--detach`는 종료 알림이 이 대화로 올 때만 쓴다. sleep→status 반복은 하지 않는다. 진행 보고는 재촉을 기다리지 않는다.
- loop를 백그라운드로 띄웠으면 `vibe loop --tag <tag> --wait-event unit-finished,needs-judgment,finished --json`을 백그라운드로 걸어 두고, 돌아올 때마다 사건 한 줄(단위·태스크·결과, 판단 필요 항목)을 보고한 뒤 받은 `cursor`로 `--after <cursor>`를 붙여 다시 건다(현재 run 사건만 센다).
- detach면 출력의 `runId`·`cursor`를 `--run`·`--after`로 넘긴다. `ended`·finished면 종료 영수증의 `continuation`을 따른다.

## 배포와 선점

- "배포해줘"는 `vibe deploy --wait-ci`로 SETTINGS deploy 브랜치를 land로 fast-forward한다. 사용자가 요청할 때만 하며, deploy가 `-`면 gusta-config로 정하게 안내한다. deploy에만 있는 커밋 때문에 거절되면 반영·검증이 필요한 커밋을 보고한다.
- 선점은 호스트가 SETTINGS push와 무관하게 항상 조정 브랜치에서 한다. status `coordination.lost`(다른 기기가 먼저 올림)인 태스크는 다른 후보로 넘어가고, `coordination.error`는 메시지대로 SETTINGS `coord`를 고친다. loop가 도는 checkout에 동시에 쓰지 않는다.
- 사람이 모는 세션은 할 일을 `vibe claim --tag <tag> --tasks '<T### ...>'`로 한 번에 예약하고, 남이 쥔 태스크면 다른 태스크를 잡는다(FORMAT의 Held task 규칙).

## 마감

마감 때 agent AC가 있으면 `vibe integration ready --tag <tag> --file <JSON>`로 기록하고 [검증 절차의 공동 마감](verification.md)대로 `finish`한 뒤 끝낸다. 전체 검사와 land 반영은 마지막 세션의 마감이 맡는다. 마지막 `vibe prune --tag <tag>`는 합쳐진 소유 공간만 정리하고, 아직 병합·검수 중인 세션 worktree는 보존한다.
