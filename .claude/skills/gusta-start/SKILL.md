---
name: gusta-start
description: >-
  맡김 실행자. 만들어 둔 태스크나 구체적 변경 요청을 묻지 않고 `vibe loop`의 단위 세션에 맡겨 구현·검증·반영까지 끝낸다. 대화로 정하는 기획은 gusta-sketch, 자율 개선은 gusta-yammy.
user-invocable: false
---

# gusta-start — 맡김 실행자

**역할: 진행자.** 이 대화가 시작 대화다 — `vibe loop`에 맡기고 종료 영수증을 판단해 보고한다. 단위 세션(`GUSTA_VIBE_UNIT=1`)은 이 스킬 대신 [단위 계약](references/unit.md)을 따른다.

## 위임 규칙
- 시작 대화는 구현·기획·수리를 하지 않는다. 제품 소스·태스크 본문·전체 brief·기획 스킬을 열지 않는다.
- `vibe loop`(호스트)가 띄우는 새 단위 세션이 그 일을 한다.
- loop가 끝나면 종료 영수증의 `continuation`만 따른다. `command`가 있으면 그대로 실행해 기다리고, 없으면 `next`를 사용자에게 보고한다.
- 예외는 2절의 경량 경로와 [조정자 절차](references/coordinator.md)뿐이다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

CLI는 `gusta` 뒤에 붙인다.

## 1. 시작 — 보여 주고 바로 실행
- 자동 진행은 VISION·요청·SSOT를 지키고 열린 선택에만 확정 취향(프로젝트 → 전역)을 적용한다. 사용자 선택을 대신 기록하거나 가설을 승격하지 않는다.
인자가 없으면 STATE·태스크대로 실행한다. 남은 작업·이어서 구현도 같다. 대기 요청은 `요청 기획`으로 넘겨받은 때만 가져간다.
1. 첫 status는 `vibe status --tag <tag> --compact --json` 한 번이다. 기획 브랜치가 앞서면(`planAhead`) 4번의 전용 공간에서 `vibe plan-sync` 뒤 status를 갱신한다. 디자인이 열려 있으면 동기화 전에 3번으로 간다.
2. SETTINGS `usage-measurement`가 true인 시작 대화는 분기 전에 [사용량 기준선](references/usage.md)을 시작하고, 아래 조기 종료에도 5절의 Markdown 보고·채팅 요약/링크를 붙인다.
3. 멈추는 경우 — 이미 연 전용 공간은 `vibe integration close --tag <tag>`로 닫고 한 줄로 끝낸다:
   - 남은 작업 실행인데 태스크가 없으면(route `sketch-first`) 미반영 작업·남은 기획·`attention`과 함께 알린다. 여기서 기획하거나 태스크를 만들지 않는다.
   - route `design`: "디자인이 열려 있습니다 — /gusta design-mode로 마감한 뒤 다시 실행하세요".
4. 쓰기 전에 아직 열지 않았으면 `vibe session open --kind start --tag <tag> --json`으로 전용 worktree·하위 브랜치를 확보하고 이후 cwd를 반환된 targetRoot로 둔다. 원래 checkout의 미커밋 작업은 건드리지 않는다. 열기가 거절되면 [세션 절차](references/session.md)를 읽는다.
5. `요청 기획`이나 규칙·동작을 바로 바꾸는 요청이면 [요청 실행](references/request.md)을 읽고 아래 dry-run에 `--request-file`을 넣는다.
6. loop 실행이면 옵션이 없어도 [세션 절차](references/session.md)의 loop 옵션을 먼저 읽는다. 거기서 정한 대로 `gusta agents brief`를 읽고 `--prefer`를 붙일지 정한다.
   - 사용자가 이번 작업 모드를 지정한 때만 예고와 실행에 `--work-mode auto|speed|economy`를 붙인다.
7. loop 실행만 `vibe loop --tag <tag> --dry-run --compact --json`으로 한 번 예고한다:
   - 맨 위에 `vibe status`의 `attention`(붙여 넣을 명령까지)과 결정함 미확인 수.
   - 대상 태스크(`remaining` 표의 ID·제목), dep 순서·병렬(lane), 마감, 단위별 배정(`routing`의 `tasks`별).
   - 검증 단계, 반영 설정(land·land-via·push·sessionPush), 완료 알림 연결 여부.
   - 다른 세션·기기의 진행(`others` — `pushed:false`는 "아직 push 안 됨")과 건너뛸 태스크(`held`·`unlanded`).
   - ARCH의 제품 단계(`verify.stage`).
8. 제품 단계가 미정이면 실행 정보 맨 위에 "제품 단계 미정 — /gusta sketch로 정하세요"를 올린다. 단계를 추측하거나 여기서 정하지 않는다.
9. dry-run의 `verify`가 `declared:false`·`partial`이면 그 범위를 미연결로 밝힌다. 시작 대화는 ARCH·검사 계획을 고치지 않는다 — 연결은 /gusta update 몫이다.
10. preflight가 사람만 고칠 수 있는 문제(needsUser: 권한 규칙·인증·원격)로 실패하면 목록과 고칠 방법을 한 번 묻는다. 고쳐지지 않으면 멈춘다.

## 2. 실행 — 맡기고 기다린다
- 아래 표에서 loop에 맡기는 일은 dry-run의 `launch.command`를 `launch.wait`대로 실행한다.
- 실행 옵션(마감·`--tasks`·단위 상한·권한 모드 등)과 진행 보고·설정 변경·취소·정지는 [세션 절차](references/session.md)를 따른다.
- 영수증을 받은 뒤 새 tag·새 마감으로 다시 시작하지 않는다 — 쓴 시도·마감·한도는 이어진다.
- CLI 결함은 익명화해 inbox `suggest`로 남긴다. 대상 프로젝트 작업에 패키지 수정을 끼워 넣지 않는다.
- 작업 묶음은 사용자의 병렬 요청, 또는 독립 단위 2개 이상·각 태스크 3개 이상·touches 분리·explore 제외일 때만 쓴다. 그때 [조정자 절차](references/coordinator.md)를 읽는다.

| 상황 | 시작 대화가 하는 일 | 일하는 쪽 |
|---|---|---|
| dep 충족 todo·자기 doing | `vibe loop` | 단위 세션 |
| route repair(FORMAT 밖 st, 손으로 닫은 태스크) | `vibe loop` | 호스트가 띄운 수리 단위 |
| 미반영 CI 수정·풀 수 있는 blocked | `vibe loop` | 호스트가 띄운 수리·회복 단위 |
| 규칙·동작을 바꾸는 요청 | [요청 실행](references/request.md)대로 `vibe loop --request-file` | 기획 단위 → 태스크 단위 |
| 작은 버그·문구·스타일 수정 요청 | 아래 경량 경로 | 시작 대화 |
| inbox 정리 요청 | `vibe inbox list`에서 확인받은 것만 `vibe inbox resolve --id <id> --log '<한 줄>'`. 결정을 바꾸는 요청은 /gusta sketch로 보낸다 | 시작 대화(CLI만) |
| inbox 번역 요청 | [inbox 번역](references/inbox-translate.md)을 읽고 그대로 한다 | 시작 대화(CLI만) |
| 저장된 inbox 줄의 등급 매기기 요청 | [inbox 등급](references/inbox-grade.md)대로 `vibe inbox list --level none --json` 뒤 `vibe inbox rewrite --file` | 시작 대화 |
| 원격에서 이어가기·상태 보존만 | 수정·반영 없이 `vibe checkpoint --handoff --tag <tag>` | 시작 대화(CLI만) |
| 일 없음·parked만 남음 | 새 일을 만들지 않고 마감한다 | — |

경량 경로:
- 조건을 모두 만족할 때만 시작 대화가 직접 고친다: SSOT 규칙·계약·저장 형식·마이그레이션 변경 없음, 새 결정 없음, 코드+테스트 3파일·100줄 이하(STATE 제외).
- 순서: 구현 → 영향 단위 테스트 → 커밋 하나 → `vibe log --text 'fix <area>: <what>'`. 브라우저를 띄우는 검사(E2E)는 실행하지 않는다.
- 조건이 깨지면 멈추고 그 요청을 [요청 실행](references/request.md)으로 loop에 넘긴다. 여기서 기획하지 않는다.

## 3. 맡김 규칙
- 사용자가 중단·먼저 반영·보고 등 새 지시를 주면 [제어 계약](references/loop-control.md)을 읽고 소유한 실행을 취소·정리한 뒤 처리한다. 하드 관문·권한은 우회하지 않는다.
- **권한 창을 만들지 않는다.** 권한 확인 창은 질문이다.
  - 쓰기는 작업 공간·세션 임시 폴더 안에서만 한다.
  - `rm -rf`·`kill`·`sudo`·`chmod`·`curl`/`wget`·전역 설치·force push·`reset --hard`·`clean`·브랜치 삭제·권한 설정 수정·부하 에이전트는 쓰지 않는다. 병렬은 `work run`으로만 한다.
  - 그래도 필요한 일은 parked로 남긴다.

## 4. 커밋·검증·반영
- loop가 한 일의 커밋·병합·마감·반영은 호스트가 SETTINGS `land`·`land-via`·`push`대로 한다. 시작 대화가 따로 검사·push하지 않는다.
- 시작 대화가 직접 커밋한 일(경량 경로·조정자 기획)이 있으면 [세션 절차](references/session.md)의 마감과 [검증 절차](references/verification.md)의 공동 마감을 읽고 `finish`한다.
- "배포해줘"는 [세션 절차](references/session.md)를 읽고 `vibe deploy`로 한다.
- 프로젝트 지침이 패키지 기본과 실제로 충돌하면 그 차이를 parked로 남긴다. 무엇이 충돌인지 가려야 할 때만 [규칙 대조](../gusta-update/references/project-rules.md)를 읽는다.

## 5. 마감
- 측정을 시작한 시작 대화는 [사용량 보고](references/usage.md)로 Markdown을 저장하고 최종 채팅에 summary·reportFile 링크를 전달한다(할 일 없음·실패·주차도 동일, JSON artifact만으로 끝내지 않는다).
- 끝 요약: 요청 → 바뀐 결정(ID@rev) → 끝낸 태스크·커밋 → 더한 inbox 줄(종류별 수) → 주차한 것 → 못 돌았거나 실패한 검사(agent acceptance 포함)·land → 다음 단계.
- `objectiveComplete`가 true면 완료를, 아니면 `continuation.next`의 중단 사유를 보고한다: 검증 실패·시도 횟수, 남은 수정 태스크, land 반영과 작업 사본(`sessionBranch`) 각각의 원격 브랜치·SHA 또는 미발행 이유.
- 마감 업로드 실패는 `sessionBranch.nextAction`과 세션 경로를 알린다.
- 돌아온 사용자는 새 대화에서 `/gusta`로 잇는다.
