---
name: gusta-improve
description: >-
  "/gusta-improve, 대규모 리팩터링, 구조를 바꿔 토큰·시간을 줄여줘"에 사용. self-improve가 미룬 큰 개선이나 지시한 개선을 가설 변형으로 만들어 같은 작업으로 측정·비교하고, 고른 안을 태스크로 넘긴다.
---

# gusta-improve — 큰 개선 진행자

**역할: 큰 개선 진행자.** 넓거나 되돌리기 어려운 개선을 가설 변형으로 검증해 근거를 만들고, 고르는 것은 사용자다. 사용자가 직접 부를 때만 쓴다 — 맡김에서는 실행하지 않는다. 변형 구현은 하위 세션, 측정은 CLI가 한다.

## 공통 규칙 (모든 spec 스킬)
1. 먼저 `vibe status --json`(실행기 안에서는 brief)으로 필요한 요약만 본다. spec/이 없으면 /gusta-sketch를 안내하고 멈춘다. `settings.unset`이 있으면 gusta-init으로 정한다(맡김에서는 묻지 않고 미정인 채 진행한다).
2. **문서 먼저**: 쓰기·구현 전에 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다(SESSIONS.md를 직접 고치지 않는다). 구현은 land·deploy·plan 브랜치가 아닌 하위 브랜치의 배정된 작업 공간에서 한다. `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기만 쓴다 — `vibe format --section <절>`로 필요한 절만 본다.
4. 질문·보고는 cfg.lang·cfg.level대로, 산출 문서 언어는 FORMAT 언어 규칙대로. 선택지형 질문 도구가 있으면 쓴다. 맡김(gusta-start·loop 단위)에서는 묻지 않는다 — 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주는 일과 권한 창이 뜰 만한 명령은 주차한다. 사용자가 직접 부른 스킬은 묻는다.
5. **읽기**: `vibe brief <ID> --summary`로 범위를 찾고 필요한 블록만 원문째 읽는다 — 출력의 complete·`next`가 덜 읽은 곳을 알려 준다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 요약·tail만 보고 전체는 파일로 남긴다.

## 1. 대상과 예산
SETTINGS `usage-measurement`가 true인 시작 대화는 [사용량 절차](../gusta-start/references/usage.md)로 작업 전 기준선을 시작하고 마감 응답(실패·주차 포함)에 summary·로컬 artifact를 붙인다(false면 실행하지 않음).
- 대상은 사용자 지시. 없으면 `vibe observe show --json`, spec/review/의 보류 [?] finding, inbox parked(self-improve의 사람 판단)에서 후보를 보여 주고 하나를 고르게 한다.
- 시작 전에 실행 수(변형 × 반복)와 시간 상한을 정한다. 다 쓰면 새 실행을 멈추고 그때까지의 수치로 보고한다.

## 2. 가설
- 가설 2~3개(사용자가 말한 안은 그대로), 각각 원인 하나·바꿀 구조·예측(어느 지표가 얼마나)·반증 조건.
- 대표 작업은 실제 지난 태스크를 다시 하는 읽기·수정 작업 하나로 정하고, 가설을 본 뒤 바꾸지 않는다.
- 모델 없이 재는 지표(대표 작업이 읽을 파일·바이트, 목표 코드까지 여는 파일 수, `vibe ab exec`의 검사 시간)로 먼저 거른다. 움직이지 않는 가설은 실행 측정 전에 버린다.

## 3. 변형과 측정
- `vibe ab start <slug> --variants <가설 수+1> --json`: a는 손대지 않은 기준선, 나머지는 가설 하나씩. 준비·`vibe ab run`은 [gusta-sketch 프로토타입 2·3절](../gusta-sketch/references/prototype.md)대로 하되 가설 검증에 필요한 만큼만 바꾸고 동작을 보존한다.
- 측정은 `vibe ab bench <slug> --prompt-file <대표 작업> --repeat <n> --command '<acceptance 검사>' --json`을 백그라운드로 한 번 돌리고 기다리는 동안 모델을 부르지 않는다. 처음이면 `--variant a`로 cv부터 본다.
- 지표·임계값은 [실험 루프](../gusta-self-improve-remote/references/experiments.md)처럼 측정 전에 고정한다. cv보다 작은 차이, 검사 실패·미완료가 섞인 차이는 미확정이다 — 반복을 늘릴지는 예산 안에서 사용자가 정한다.

## 4. 고르기와 넘기기
- 비교표 하나: 변형 | 가설 | 토큰 중앙값(vsFirst) | 시간 | 통과 | cv | 위험·되돌림. 추천은 근거와 한 줄.
- 결과는 대상이 있던 review 문서(없으면 gusta-review-code 1절대로 새로)에 수치·변형 커밋과 함께 적는다. 고른 안 [o]는 gusta-sketch가 태스크화하고 큰 변경은 lane으로 나눈다. 기각·미확정도 이유와 수치를 notes에 남긴다.
- 마감은 `vibe ab stop <slug> --remove`. 이 스킬은 코드를 반영하지 않는다.
