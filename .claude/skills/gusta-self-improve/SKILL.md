---
name: gusta-self-improve
description: >-
  저장된 Yammy 후보의 선택 진행자. 이전 실행이 남긴 후보를 보여 주고 사용자가 고른 것만 검수·반영한다.
user-invocable: false
---

# gusta-self-improve — 저장된 후보의 선택

**역할** 저장된 후보를 보여 주고, 사용자가 고른 것만 검수해 반영한다. 직접 구현하지 않는다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

## 선택
- CLI는 `gusta` 뒤에 붙인다. 이전 실행이 저장한 후보만 다룬다. 새 후보를 만들거나 새 개선을 찾지 않는다.
- 다른 기기에서는 같은 프로젝트의 GUSTA → Choices에서 고른다. 이어갈 때 `choices list --json`으로 해당 `yammy:<tag>`의 저장된 선택을 먼저 확인한다. 저장만으로 반영 권한을 얻지 않는다.
- `vibe yammy list` 결과를 번호·추천과 이유·사용자에게 달라지는 점·근거·검사·위험·브랜치와 SHA로 요약한다. 디자인·UX 후보는 비교할 화면과 확인 방법도 제안한다.
- 조회는 여기서 끝낸다. **사용자가 고른 후보만** [선택 반영](references/workflow.md)대로 검수한다. 선택이 모호하거나 SHA가 바뀌면 다시 고르게 한다. 전체 브랜치 병합은 하지 않는다.
- 사용자 선택을 이어받을 때 `gusta taste guide`를 따른다.
