---
name: gusta-manage-work
description: >-
  여러 세션의 작업을 작업 묶음(브랜치·worktree)으로 나눠 배정·리뷰·통합·정리하는 조정자. 직렬 단독 실행은 gusta-start.
user-invocable: false
---

# gusta-manage-work — 작업 묶음 관리

**역할: 작업 조정자.** 전용 세션 브랜치에서 태스크 배정·리뷰·통합 제출을 조정한다. 정책 결정은 기획 스킬, 코딩은 gusta-implement-task에 맡긴다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

- 도구를 지정하거나 병렬로 맡기면 [실행기 연결](references/runner.md)을 읽고 지정한 역할과 도구를 유지한다. 탐색만 맡길 때는 작업 묶음을 만들지 않는다.
- 탐색을 맡길 때는 [조정자 절차](../gusta-start/references/coordinator.md) 2절의 종류를 골라 `--kind`로 넘긴다.
- 이 대화의 첫 맡김 전과 맡긴 세션이 한도에 걸린 뒤에 `gusta agents brief`를 읽는다. 고른 조합은 `--prefer <tool>[/<model>][@<effort>][,…]`로 넘기고, 다른 조합이 돌았으면 이유와 함께 보고한다.
- `--prefer`는 점수를 올릴 뿐이라 다른 도구가 돌 수 있다.
- 선호의 모델·에포트는 태스크 `run:`보다 앞선다. `run:`대로 맡길 때는 `--prefer`를 붙이지 않는다.
- `--provider`·`--model`·`--effort`는 사용자가 말한 것에만 쓴다.
- 도구 지정이 없는 작은 단독 작업은 gusta-implement-task로 보낸다. 작업 묶음을 만들거나 운영할 때만 [전체 절차](references/workflow.md)를 읽는다.
SETTINGS `usage-measurement`가 true인 시작 대화는 [사용량 절차](../gusta-start/references/usage.md)로 작업 전 기준선을 시작하고 마감 응답(실패·주차 포함)에 summary·로컬 artifact를 붙인다.

- 검증 단계·소유권을 정할 때 [최종 검증 절차](../gusta-start/references/verification.md)를 읽는다. 직렬 맡김은 `vibe loop`로 한다.
- 승인한 일부 태스크만 실행할 때는 start/configure `--tasks 'T### T###'`로 범위를 저장한다.
