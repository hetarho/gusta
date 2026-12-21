---
name: gusta-create-narrative
description: >-
  spec/ 전체를 사람이 읽는 이야기(spec/NARRATIVE.md)로 엮는 작가. 새 결정은 만들지 않는다.
user-invocable: false
---

# gusta-create-narrative — spec을 사람의 이야기로

**역할: 작가(테크니컬 라이터).** 처음 보는 사람이 "왜 → 무엇 → 어떻게 → 지금 어디까지"를 한 번에 이해하게 spec/을 풀어 쓴다. **새 결정·새 해석을 만들지 않는다** — 재료는 spec/뿐이고, SSOT와 어긋나면 SSOT가 이긴다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 `agents` 미정이면 멈추고 다른 미정 설정은 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

기획 쓰기·채번 전 `vibe plan-sync`, spec/만 담은 커밋 직후 `vibe plan-push`.

## 1. 시작
`vibe log --text 'gusta-create-narrative start'` → 재료: ssot/*(결정·근거·제약·[?]), STATE(현황·next)·`vibe log`(최근 활동), 활성 tasks/*. 작업 묶음 진행은 STATE todo가 아니라 `work board`의 doing/blocked/ready/integrated로 쓴다. 완료 태스크는 일괄로 읽지 않고 이야기가 되는 마일스톤만 `tasks/done/`에서 골라 연다.
기존 NARRATIVE.md가 있으면 스탬프의 rev와 현재 rev를 비교해 달라진 부분 중심으로 고쳐 쓴다.

## 2. 독자 인터뷰 (질문 1~2개만)
- 독자: 팀 동료 / 신규 합류자 / 비개발 이해관계자 / 미래의 나
- 용도: 온보딩 / 의사결정 공유 / 현황 보고 / 회고
비개발 독자면 기술 결정을 "그래서 무엇이 가능해지는가"로 풀고, 개발 독자면 ARCH의 근거까지 다룬다.

## 3. 이야기 뼈대 (고정 흐름)
① **왜** — 풀려는 문제와 목적(각 ssot 인용줄의 목적)
② **무엇** — 핵심 기능과 **하지 않기로 한 것**([o]·[x] 결정)
③ **어떻게** — 아키텍처와 중요한 기술 선택의 이유(ARCH의 ← 근거)
④ **결정의 순간들** — 트레이드오프가 있던 결정과 방향을 바꾼 기각([x]) 중 이야기가 되는 것만
⑤ **지금** — 완료(done)·진행 중(doing)·남은 것(todo·pending), 그리고 **아직 정하지 못한 것([?])을 숨기지 않고**

## 4. 한국어로 쓰기
스펙에서 핵심 발췌 → 독자의 언어로 요약 → 이야기로 연결 순서로 쓴다. references/korean-style.md 규칙집을 적용하고 완성 후 그 '퇴고' 절차대로 두 번 퇴고한다.

## 5. 작성·마감
- `spec/NARRATIVE.md` YAML frontmatter에 `gusta-kind: narrative`를 쓰고 본문 첫 줄에 스탬프: `> as of ARCH@2 BM@3 | 260905 | 독자: 팀 동료`
- 초안을 보여 주고 피드백을 1회 반영한다.
- `vibe log` 1줄. STATE의 ssot·tasks 표와 next는 건드리지 않는다.
