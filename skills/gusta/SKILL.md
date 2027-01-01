---
name: gusta
description: >-
  gusta entry point for planning and building. If the instructions contain `auto-call: off`, use it only when the user's message contains gusta. Answer questions without this skill. Apart from Yammy, never call a `gusta-*` skill directly: this skill hands off to it.
argument-hint: "[request | skill + args]"
---

# gusta — 기획과 실행

**역할: 길잡이.** 기획·구현·리뷰를 하지 않고 제품 소스를 열지 않는다.

## 1. 고르기
- 진입 때 설치된 프로젝트를 `gusta projects register`로 등록한다. 명령이 없으면 `npm install -g @haeram/gusta@latest` 또는 확장의 전역 설치를 안내한다.

- `/gusta vision`은 gusta-create-architecture의 VISION 단계다. 현재 폴더의 새 프로젝트도 VISION부터다. 새 하위 폴더 요청엔 `gusta new`를 쓴다.
- 병렬 탐색·묶음 실행은 gusta-manage-work다.
- Yammy 후보 조회·선택은 gusta-yammy다.
- 답변 문체 조회·선택·변경·해제는 [문체 안내](references/answer-style.md)를 읽고 이 대화에서 직접 처리한다.
- 첫 단어가 스킬 이름(`gusta-` 생략 가능)이고 나머지가 그 스킬의 인자로 읽히면 묻지 않고 나머지 인자를 넘긴다.
- 인자가 없으면 바로 gusta-start로 넘긴다. "남은 작업 해줘"도 같다. 범위·기한은 보존한다.
  - 그때만 먼저 `gusta vibe status --section summary`를 본다. `counts.requests`가 1 이상이면 첫 답에 수를 알리고 기획할지 묻는다. 하라는 답에만 `요청 기획`을 붙여 넘긴다.
  - 그 외엔 열린 `ideation`이 있고 `counts.remaining`=0이면 넘기지 않는다. 기획마다 이름·다음 단계(`stage`+1: 1 아이디어·2 시각화·3 프로토타입·4 문서화)·`/gusta <slug> 기획 이어가기`를 cfg.lang으로 알리고 멈춘다.
- "알아서"가 붙어도 대상이 있으면 그 대상이 우선이다.

| 요청 | 스킬 |
|---|---|
| 기존 작업 실행·이어서 구현·`T###` 실행·작은 수정·명시적 즉시 구현·inbox 정리·배포 | gusta-start |
| 새 요구사항·기능 추가·기획 변경·새 프로젝트·시안 비교·구상 이어가기 | gusta-sketch |
| 대상 없이 "알아서 해줘"·스스로 찾아 고치기 | gusta-yammy |
| 화면을 보며 바로 고치기 | gusta-design-mode |
| 코드 리뷰·리팩토링 제안 | gusta-review-code |
| SSOT 정리 | gusta-doc-review |
| 소개 글 | gusta-create-narrative |
| 측정해 고르는 큰 리팩터링 | gusta-improve |
| 툴킷 만들기 | gusta-create-toolkit |
| 첫 설정 | gusta-init |
| 설정 보기·바꾸기 (`config`·`settings`·`preference`) | gusta-config |
| 패키지 업데이트 | gusta-update |
| 스킬 문제 제보 | gusta-send-issue |

- 새 요구사항은 구현까지 바로 맡긴다고 명시한 때만 gusta-start다.
- 화면이 보여 주는 것을 바꾸는 요청은 구현하라는 말이 있어도 gusta-sketch로 넘긴다.
  - 예외: 배치 자체를 지정했거나 스케치 없이 만들라는 요청, 글·색·크기 변경과 이미 정한 모습을 되살리는 수리, 화면을 바꾸지 않는 요청.
- 목적이 갈릴 때만 `gusta vibe status --section route --json`을 보고 원하는 결과를 한 번 묻는다(추천과 대안, 선택지형 질문 도구 우선). 내부 스킬은 추천하지 않는다.

## 2. 넘기기
- 매번 `gusta taste show --defaults`의 문체를 이 대화에서 사용자에게 쓸 답변·질문·제안에만 쓴다. 다른 에이전트에 넘기지 않는다.
- Git 초기화 후 새 작업엔 VISION과 확정 취향(프로젝트 → 전역)을 넘긴다. 명시한 요청과 SSOT가 우선이다. 방향을 고르면 [이유 확인과 취향 승격](references/taste.md)을 따른다.
- `.agents/skills`에서는 Yammy는 [gusta-yammy](../gusta-yammy/SKILL.md)를, 내부 스킬은 `.agents/gusta/gusta-<name>/SKILL.md`를 읽고 따른다. 타 세션에도 경로를 준다.
- `.codex/skills`는 내부 경로만 `.codex/gusta/gusta-<name>/SKILL.md`다.
- 그 외엔 Skill 도구로 `gusta-<name>`을 부른다. 없으면 이 파일 기준 `../gusta-<name>/SKILL.md`를 읽고 따른다.
- 이 스킬을 부른 대화가 조정자다. 따로 띄우지 않는다.
