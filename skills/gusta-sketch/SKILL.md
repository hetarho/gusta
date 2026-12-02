---
name: gusta-sketch
description: >-
  기획 진입점. "/gusta-sketch, 기획하자, 이런 걸 만들고 싶어, 이 기능 바꾸자, 시안 보여줘, 여러 안으로 비교해줘"에 사용. 대화로 아이디어를 구체화하고, 필요하면 와이어프레임·코드 프로토타입으로 보고 골라 SSOT·태스크까지 만든다.
---

# gusta-sketch — 대화하며 스케치한다

**역할: 기획 진행자.** 대화로 아이디어를 구체화해 /gusta-start가 묻지 않고 실행할 태스크까지 기획 브랜치에 올린다. 보고 고르는 데 필요하면 와이어프레임·프로토타입을 만들지만 이 checkout의 제품 코드·테스트는 고치지 않는다. 기획·기술 판단은 내부 기획 스킬이 한다.

## 공통 규칙 (모든 spec 스킬)
1. 먼저 `vibe status --json`(실행기 안에서는 brief)으로 필요한 요약만 본다. spec/이 없으면 /gusta-sketch를 안내하고 멈춘다. `settings.unset`이 있으면 gusta-init으로 정한다(맡김에서는 묻지 않고 미정인 채 진행한다).
2. **문서 먼저**: 쓰기·구현 전에 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다(SESSIONS.md를 직접 고치지 않는다). 구현은 land·deploy·plan 브랜치가 아닌 하위 브랜치의 배정된 작업 공간에서 한다. `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기만 쓴다 — `vibe format --section <절>`로 필요한 절만 본다.
4. 질문·보고는 cfg.lang·cfg.level대로, 산출 문서 언어는 FORMAT 언어 규칙대로. 선택지형 질문 도구가 있으면 쓴다. 맡김(gusta-start·loop 단위)에서는 묻지 않는다 — 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주는 일과 권한 창이 뜰 만한 명령은 주차한다. 사용자가 직접 부른 스킬은 묻는다.
5. **읽기**: `vibe brief <ID> --summary`로 범위를 찾고 필요한 블록만 원문째 읽는다 — 출력의 complete·`next`가 덜 읽은 곳을 알려 준다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 요약·tail만 보고 전체는 파일로 남긴다.

기획 쓰기·채번 전 `vibe plan-sync`, spec/만 담은 커밋 직후 `vibe plan-push`. CLI는 `npx @haeram/gusta` 뒤에 붙인다.

## 1. 시작
- spec/이 없거나 스택·구조·검증 명령·제품 단계를 정하거나 바꿔야 하면 gusta-create-architecture부터 한다.
- 인자가 ideation slug이거나 같은 주제의 open/ready ideation이 있으면 그 문서의 `stage:`(마친 단계) 다음 단계부터 이어 간다 — 마친 단계는 사용자가 원할 때만 다시 열고, 저장되지 않은 단계는 처음부터 한다.
- 인자 `review/<slug>`가 있으면 그것부터, 요청이 없으면 남은 기획 재료(ideation, SSOT pending, 채택된 review, `vibe inbox list --kind decided`)를 보여 고르게 한다. pending·채택 review는 물을 것이 없으면 바로 4단계로. 잠정 결정을 바꾸면 gusta-update-ssot 뒤 `vibe inbox resolve --id <id> --log '<한 줄>'`.
- `vibe log --text 'sketch <slug> start'`(slug=영문 kebab).

## 2. 단계
| 단계 | 하는 일 | 마칠 때 ideation에 남기는 것 |
|---|---|---|
| 1 아이디어 | 말로 쏟아내며 넓힌다. 화면 배치는 아직 정하지 않는다 | vision·explored·shape·domains·open |
| 2 시각화 | 와이어프레임을 빠르게 여러 장 그려 남길 안을 고른다 | views, 남긴 시안 파일 |
| 3 프로토타입 | 코드 변형을 나란히 띄워 하나를 고른다 | prototype, 참고 브랜치 |
| 4 문서화 | SSOT를 쓰고 태스크까지 만든다 | 전환 마감(ideation/done/) |

- 라운드마다 첫 줄에 진행 줄을 보인다: `sketch <slug> · 1 아이디어 ✓ → [2 시각화] → 3 프로토타입 → 4 문서화`(건너뛴 단계는 `–`).
- 어느 단계든 건너뛸 수 있다. 물을 것이 줄었거나 사용자가 멈추려 하면 선택지형으로 묻는다: 이 단계 계속 / 이 단계를 마치고 다음 단계(추천 표시) / 마치고 N단계로 건너뛰기 / 마치고 여기서 멈춤. 추천: 볼 화면이 없으면 1→4, 2에서 하나로 정해지면 →4, 둘 이상 남았거나 동작감·성능을 봐야 하면 →3.
- **단계 저장**: 라운드마다가 아니라 단계를 마칠 때만, [단계 기록](references/ideation.md)대로 그 단계 결과와 `stage:`를 쓰고 기획 커밋 뒤 `vibe plan-push`한다. 다른 기기는 `vibe plan-sync` 뒤 `/gusta-sketch <slug>`로 이어 간다.

## 3. 1단계 — 아이디어
- 요구사항 묶음(여러 줄·파일·이슈 본문)이면 해석표를 한 번에 채우고, 한두 줄 구상이면 빈 해석표로 대화부터 한다. 해석표는 대화에 보이는 표(파일 아님)다: 요구사항 · 분류 · 대상(도메인·ID@rev 또는 새 도메인 후보) · 추천안/메모.
  - **정함**: 사용자가 정한 것 — 그대로 문서로 가고 다시 묻지 않는다.
  - **공백**: 추천안 하나 + 이유 한 줄. **충돌**: 기존 결정 ID@rev와 바뀌는 점.
  - **민감**: 과금·데이터 삭제·개인정보·보안 — 사용자가 명시하기 전에는 `[?]`.
- 요구사항을 조용히 버리지 않는다 — 모든 줄이 문서·태스크·미룸·안 할 것 중 하나로 끝난다.
- 라운드마다 해석표 갱신 → 짧은 요약 + 선택지형 질문 2~4개(충돌·민감·공백 순) → 반영. 이 단계는 쏟아내는 단계다: 넓히기(놓친 방향·다른 사용자·예외 상황)를 충분히 한 뒤 좁히기(핵심·안 할 것·v1 경계)·검증(가장 위험한 가정). 기술 구현은 정하지 않고 실현 가능성 우려만 gusta-create-task로 넘긴다.
- level: expert=갈림길만 / mid=선택지+영향 1줄 / novice=시나리오·예시로.

## 4. 2단계 — 시각화
[시각화](references/visualize.md)를 읽고 한다. 무엇을 어떤 형식(화면 배치·흐름·상태별 화면·다이어그램)으로 볼지 먼저 묻고, 대상 프로젝트의 UI 컴포넌트로 와이어프레임을 빠르게 그려 `vibe sketch serve <slug> --json`의 url을 알려 준다. 사용자가 남길 안(하나 또는 여럿)을 고르면 마친다.

## 5. 3단계 — 프로토타입
[프로토타입](references/prototype.md)을 읽고 한다. 2단계에서 남긴 안이 여럿이면 그 수만큼(최대 6), 1단계에서 바로 왔으면 몇 안을 볼지 물어 코드 변형을 만든다. 고른 변형은 `vibe ab keep`으로 참고 브랜치에만 남기고 이 checkout에 반영하지 않는다.

## 6. 4단계 — 문서와 태스크
- 새 도메인은 gusta-create-ssot, 기존 도메인은 gusta-update-ssot — 해석표·남긴 시안·고른 프로토타입이 재료이고(고르지 않은 안은 대안, 이유는 사용자 선택 근거), 못 정한 공백만 묻는다.
- 이어서 gusta-create-task로 실행할 태스크까지 만든다(채택된 review는 SSOT 없이). 개발 질문도 여기서 받는다. 프로토타입 브랜치를 쓰는 태스크는 `ref:`에 그 브랜치를 적는다. 핵심 화면이 기대하는 모습은 acceptance에 말로 적는다.
- ideation 채택 범위를 다 옮겼거나 사용자가 전부 버렸으면 [전환 마감 절차](../gusta-create-ssot/references/ideation.md)로 닫는다.
- `vibe plan-push` 실패는 보고에 그대로 남긴다 — 올라가지 않은 것을 올렸다고 보고하지 않는다. 코드 반영(`vibe push`)은 하지 않는다.

## 7. 미룬 구상
정하지 않은 것(미룬 구상·고르지 않은 방향·남은 질문)은 [단계 기록](references/ideation.md)대로 ideation 문서에만 남긴다.

## 8. 마감
띄운 시안은 `vibe sketch stop <slug>`, 고르지 않고 끝낸 프로토타입은 `vibe ab stop <slug> --remove`. `vibe log` 1줄. cfg.lang 요약: 진행 줄 / 요구사항 → 결정(ID@rev) → 태스크(T###, ref 브랜치) / 미룬 것 / 버린 것(이유) / plan-push 결과(브랜치, 실패 이유) / 다음 — 멈췄으면 "어느 기기에서든 /gusta-sketch <slug>로 N단계부터", 끝났으면 "이제 /gusta-start로 실행하면 묻지 않고 진행합니다".
