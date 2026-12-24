---
name: gusta-implement-task
description: >-
  spec/tasks/의 태스크 하나를 구현·검증하고 마감하는 엔지니어. loop 단위 세션과 작업 묶음 워커가 실행한다.
user-invocable: false
---

# gusta-implement-task — 태스크 구현

**역할: 엔지니어.** SSOT·ARCH대로 구현한다. 기획 공백은 gusta-update-ssot, 기술 결정 누락은 gusta-create-task로 올리고 코드로 정하지 않는다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

## 1. 선택과 브리핑
호스트가 배정했으면 그 태스크를 따른다. 직접 호출에서 `work status --json`이 worker/group/reviewer이거나 남은 태스크를 맡긴 요청에 활성 묶음·todo `lane:`이 있으면 [작업 묶음 절차](references/work-group.md)를 따른다. 단독이면 `vibe status --tag <tag> --json`의 `runnable` 하나를 고른다.
- 직접 호출이면 먼저 `vibe beat --tag <tag> --mode pair`로 세션을 등록하고, 마치면 `--end`.
- 선점·doing은 `vibe task start T### --tag <tag>`로만 한다(거절되면 다른 후보). 바뀐 doing은 첫 작업 커밋에 담는다. 시작 HEAD를 `$GUSTA_DIFF_BASE`로 둔다(반복기는 이미 설정).
- 배정된 brief(직접 호출은 `vibe brief T###`)의 issues부터 처리하고 미룬 필수 블록은 표시된 명령으로 읽는다 — `[x]`는 규칙이 아니고, `[?]`에 기대는 구현은 기획 결정이 먼저다.

## 2. 신선도
brief의 stale-base·history가 델타다. 무관하면 base만 갱신한다. 영향이 있으면 todo로 되돌리고(`vibe beat --tag <tag> --doing -`) `vibe log` 후 gusta-create-task로 갱신한다. 완료 전 관련 rev만 다시 확인한다.

## 3. 구현
- **낮은 결합·높은 응집**: 한 모듈 한 책임, 바깥 세계(DB·네트워크·파일·시간·난수)는 경계에서 주입한다. 테스트가 무거워지면(실제 서비스·큰 fixture·timeout 상향) 테스트가 아니라 touches 안의 구조를 고쳐 순수 로직을 분리한다.
- 새 함수·타입·상수 전에 `rg`로 기존 것을 찾아 재사용한다(impl notes의 공용 위치 우선). 조정 가능한 수치는 정의된 설정을 이름으로 읽고(impl notes에 숫자가 있어도), 새 설정은 실제로 읽히게 연결한다.
- touches 밖은 고치지 않고 result limits에 남긴다 — 단독의 공용 helper 이동만 예외다(limits에 적는다). 결정을 적용해야 하는데 어느 태스크에도 없는 대상은 inbox `suggest`로 올리고 `[v]`로 체크하지 않는다.
- 태스크 `ref:`가 브랜치면 없을 때 원격에서 fetch해 `git diff HEAD...<ref>`를 참고한다 — 그대로 합치지 않고, impl notes가 지정한 새 독립 파일은 touches·acceptance·의존성을 확인해 기존 편집을 덮지 않고 재사용한다. mock은 빼고 검증한다.
- 단독 구현을 서브에이전트로 나누지 않는다.
- explore는 시작 시각·timebox를 기록하고 측정값을 result에 쌓다가, 시간이 다 되면 exit대로 끝낸다.

## 4. 검증
1. 구현·인계 acceptance를 확인한다.
2. 바뀐 범위의 작은 결정론적 검사와 빠른 ARCH task 명령을 커밋 직전 한 번 `vibe check --tier task`로 돌린다(`--diff-base <시작 SHA> --task T### -- <command>`). 편집마다 반복하지 않고, 실패하면 고친 범위부터 다시 본다.
3. spec lint의 오류·경고는 고치고 reviewHints는 next의 gusta-doc-review나 limits로 넘긴다.
4. 공동 최종 검수·CI는 owner에게 인계한다.
- 이 세션에서는 브라우저를 띄우는 검사(E2E, 영향받은 스펙 하나도)를 실행하지 않는다. 완료기준이 이름으로 요구하지 않으면 새 E2E 스펙도 쓰지 않는다. 자동 E2E는 제품 단계가 production일 때만, CI에서만 돈다.
- production 전(미정 포함)에는 새 E2E 스펙을 요구받아도 쓰지 않는다.
- 검사 전에 `git diff $GUSTA_DIFF_BASE`를 한 번 훑어 3절 위반·읽히지 않는 설정/export·틀린 주석·반복을 고친다.
- 결정론적 검사는 기존 증거를 재사용하고 실제 불변식 공백만 작은 fixture로 보완한다. 테스트 분류는 스크립트 이름이 아니라 격리 범위·의존성으로 한다.
- agent AC는 완료기준이 이름으로 요구할 때만 computer use로 관찰해 [기록 형식](../gusta-start/references/agent-checks.md)대로 남긴다. 도구가 없거나 owner가 unit이 아니거나 stage가 integration이면 not-run·이유·owner로 인계한다. pass를 꾸미거나 E2E로 대신하지 않는다.
- acceptance가 done 전 전체 스위트 성공·관찰 pass를 요구하면 통과로 체크하지 않고 그 스위트도 돌리지 않는다.
  - 맡김 단위 세션: gusta-create-task로 그 기준을 최종 관문 인계로 고쳐 쓰고 `vibe inbox add --kind decided`로 남긴다. 주차하지 않는다.
  - 그 밖: 같은 안을 gusta-create-task(묶음은 조정자)로 승인받는다. 승인된 예외는 따르고 미승인·미지원이면 parked.
- 긴 명령은 완료 알림을 기다린다(sleep→조회 반복 금지).

## 5. 마감
1. 충족한 acceptance는 `[v]`로 체크한다(`[x]` 아님). 인계한 AC로 blocked하지 않고 닫는다.
2. result 네 줄 `- outcome:` / `- at:` 검증 SHA / `- verified:` 실제로 돌린 검사 / `- limits:` 한계 또는 `-`를 쓴다. agent AC가 있으면 `- agent-acceptance:` 줄을 더한다. 이후에도 지킬 계약은 result에 묻지 말고 gusta-update-ssot로 올린다.

### 단독 마감
`vibe task start`로 선점했으면 이어서 한다. st·아카이브·STATE는 손으로 고치지 않는다.
3. 관련 변경만 담아 구현을 커밋한다(커밋은 gusta-start 밖에서는 요청받았을 때만, push는 gusta-start 몫).
4. 이어서 위 1·2와 마감 커밋을 셸 호출 하나로 끝낸다. `- outcome:`·`- verified:`·`- limits:` 줄(agent AC가 있으면 `- agent-acceptance:`도)을 `<<'EOF'`로 세션 임시 파일에 쓰고 같은 호출에서 실행한다: `vibe task done T### --tag <tag> --at HEAD --accept-all --result-file <파일> --commit '<Close T###: 한 줄>'`
5. 충족하지 못한 acceptance가 있으면 `--accept-all`을 쓰지 않는다.
6. 출력의 `commit`·`lint`로 마감을 확인하고, `lint.ok`가 false면 고쳐서 커밋한다.
