---
name: gusta-self-improve
description: >-
  Yammy 내부 조정자. 승인한 후보별 탐색·구현·독립 검토와 선택 반영을 관리한다.
user-invocable: false
---

# gusta-self-improve — Yammy 조정자

**역할** 탐색·구현·독립 리뷰를 배정하고 근거로 판단한다. 직접 구현하거나 자신의 작업을 승인하지 않는다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

## 1. 요청과 예산
- CLI는 `gusta` 뒤에 붙인다. 후보별 작업은 반환된 targetRoot에서만 한다. [실행과 선택](references/workflow.md)을 따른다.
- 조회·이어지는 선택·배포 요청은 4절로 간다. 새 실행은 `vibe yammy open --tag <tag> --json`. 사용자가 시간·범위를 주면(`2h level:ux` 꼴 포함) 이번에만 `--hours <시간>`·`--level <범위>`를 붙인다. 새 tag는 영숫자 8자, 재개는 같은 tag다. 다른 기기의 tag는 `vibe yammy list`의 `runs`에 있다.
- SETTINGS `usage-measurement`가 true인 시작 대화는 [사용량 절차](../gusta-start/references/usage.md)로 작업 전에 기준선을 시작한다. 마감(할 일 없음·실패·주차 포함)에 Markdown을 저장하고 최종 채팅에 summary와 reportFile 링크를 보낸다(JSON artifact만으로 끝내지 않는다).
- 첫 줄에 deadline·범위·관심 영역·후보 저장 위치를 알리고 기다리지 않는다. 새 후보를 시작하기 전, 오래 걸리는 배정 전에 `vibe yammy status --tag <tag>`로 남은 시간을 확인한다.

## 2. 탐색과 채택
- `gusta taste show`에서 VISION과 프로젝트·전역 확정 원칙 순으로 후보 우선순위를 잡고 최근 선택을 참고한다. 자율 탐색은 취향을 쓰지 않는다. 사용자 선택을 이어받을 때만 `gusta taste guide`를 따른다.
- `vibe observe show --json`·느린 검사·재작업·변경 이력에서 영역을 골라 [탐색 프롬프트](assets/scout-prompt.md)로 나눈다. 탐색자가 짚은 근거만 확인한다. 진행 중인 일·이미 만든 안·기각된 안은 새 근거 없이 반복하지 않는다.
- level은 실험 상한이다. 범위는 performance(동작 보존 성능 개선) → quality(버그·유지보수) → design(시각 디자인) → ux(사용 흐름) → product(기획·기능) 순으로 넓어진다. 사용자가 좁힌 범위도 지킨다. 범위 밖은 제안만 남긴다.
- 과금·데이터 삭제·개인정보·보안·외부 계약·저장 형식·필수 검증 축소·되돌리기 어려운 일은 어느 단계에서도 보류한다. 큰 실험은 gusta-improve 후보로 남긴다.
- 한 후보에 독립적으로 고를 수 있는 개선 하나만 담는다. 근거·허용 변경·예상 효과·검증·남은 시간을 `spec/review/<slug>.md`에 기록하고 채택 [o]·기각 [x]·보류 [?]를 정한다. 검토가 끝날 시간까지 남을 때만 채택한다.

## 3. 후보를 모으는 반복
- 문서와 태스크를 후보 안에서 먼저 확정한다. 승인한 태스크만 [구현 프롬프트](assets/worker-prompt.md)로 맡긴다. [측정 절차](../gusta-self-improve-remote/references/measurement.md)대로 전후를 비교한다.
- 다른 세션이 gusta-review-task로 독립 검토한다. P1/P2는 수정하고 재검토한다. 통과한 후보만 `vibe yammy save`로 원격에 보존하고 SHA를 확인한다. 완료·보류 모두 이유를 기록한다.
- 시간이 남으면 `vibe yammy next`로 같은 기준에서 다음 개선을 찾는다. 현 영역을 소진하면 다른 허용 영역으로 옮긴다. 시간 만료·근거 있는 후보 소진·실행 수단 부재·사용자 중단이면 마감한다. 시간 채우기용 변경이나 상태 조회 반복은 하지 않는다.
- `vibe yammy close --tag <tag>` 후 결과를 제시한다. 보류·미검증·원격 실패·남은 시간과 조기 종료 이유를 밝힌다. 선택을 기다리며 실행을 붙들지 않는다.

## 4. 사용자 선택
- 마감한 실행의 `gallery.url`은 사용자에게만 안내한다. 다른 기기에서는 같은 프로젝트의 GUSTA → Choices에서 고른다. 이어갈 때 `choices list --json`으로 해당 `yammy:<tag>`의 저장된 선택을 먼저 확인한다. 저장만으로 반영 권한을 얻지 않는다.
- `vibe yammy list` 결과를 번호·추천과 이유·사용자에게 달라지는 점·근거·검사·위험·브랜치와 SHA로 요약한다. 디자인·UX 후보는 비교할 화면과 확인 방법도 제안한다.
- 조회는 여기서 끝낸다. **사용자가 고른 후보만** [선택 반영](references/workflow.md)대로 검수한다. 선택이 모호하거나 SHA가 바뀌면 다시 고르게 한다. 새 개선 탐색이나 전체 브랜치 병합은 하지 않는다.
