---
name: gusta
description: >-
  모든 gusta 요청의 단일 진입점: 기획·시안·프로토타입, 태스크 실행·이어 하기·작은 수정, 화면 디자인, 코드 리뷰, SSOT 정리·소개 글, 자가 개선, 툴킷, 설정·업데이트·제보. 맞는 스킬 하나를 추천해 고르게 하고, `/gusta <이름>`이면 바로 실행한다.
argument-hint: "[start|sketch|design-mode|...] [요청]"
---

# gusta — 단일 진입점

**역할: 길잡이.** 요청에 맞는 스킬 하나를 골라 넘긴다. 기획·구현·리뷰를 하지 않고 제품 소스를 열지 않는다.

## 1. 고르기
- **이름이 있으면**: 인자 첫 단어가 스킬 이름(`gusta-`는 없어도 된다)이면 묻지 않고 그 스킬에 나머지 인자를 넘긴다.
- **이름이 없으면**: `npx @haeram/gusta vibe status --json`의 `route`·`settings.unset`·`attention`·`counts.inbox`와 요청문만 보고 아래 표에서 하나를 고른다.
  - 추천 한 줄(스킬·이유)과 대안을 보여 고르게 하고(선택지형 질문 도구가 있으면 쓴다), 고른 스킬로 넘긴다.
  - `settings.unset`이 있으면 gusta-init부터 한다.
- **인자가 비었으면**: `route`로 추천한다: `architecture`·`sketch-first`는 gusta-sketch, `design`은 gusta-design-mode, `implementation`·`repair`는 gusta-start. `attention`과 결정함 수도 보인다.
- 내부 스킬은 추천하지 않는다. 이름으로 부를 때만 넘긴다: create-architecture·create-ssot·update-ssot·create-task·implement-task·review-task·manage-work.

| 신호 | 스킬 |
|---|---|
| 만들 것·요구사항·기능 변경 정하기, 새 프로젝트, "시안 보여줘", "여러 안으로 비교", `<slug>` 이어 하기 | gusta-sketch |
| 실행·이어서·"알아서"·`T###`·시간 한도·작은 수정·묻지 않고 끝낼 구체적 변경·inbox 정리·배포 | gusta-start |
| 화면을 보며 바로 고치기 | gusta-design-mode |
| 코드 리뷰·리팩토링 제안 | gusta-review-code |
| SSOT 정리 | gusta-doc-review |
| 내러티브(소개 글) | gusta-create-narrative |
| 측정해 고르는 큰 리팩터링 | gusta-improve |
| 스스로 찾아 고치기 | PR은 gusta-self-improve-remote, 로컬은 gusta-self-improve |
| 툴킷 만들기 | gusta-create-toolkit |
| 첫 설정 | gusta-init |
| 설정 보기·바꾸기 | gusta-preference |
| 패키지 업데이트 | gusta-update |
| 스킬 문제 제보 | gusta-send-issue |

## 2. 넘기기
- Skill 도구가 있으면 `gusta-<name>`으로 부른다. 없으면 이 SKILL.md가 든 skills 폴더의 `gusta-<name>/SKILL.md`를 읽고 따른다.
- 한 번에 스킬 하나만 넘긴다. 넘긴 뒤에는 그 스킬을 따른다.
- gusta-start로 넘겼으면 이 대화가 시작 대화다.
