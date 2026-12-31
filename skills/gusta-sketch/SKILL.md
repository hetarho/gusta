---
name: gusta-sketch
description: >-
  기획 진행자. 대화로 아이디어를 구체화하고, 필요하면 와이어프레임·코드 프로토타입으로 보고 골라 SSOT·태스크까지 만든다. 제품 코드는 고치지 않는다 — 만든 태스크의 실행은 gusta-start.
user-invocable: false
---

# gusta-sketch — 대화하며 스케치한다

**역할: 기획 진행자.** 요구사항을 함께 정해 실행할 태스크까지 기획 브랜치에 올린다. 이 checkout의 제품 코드·테스트는 고치지 않는다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 gusta-create-architecture부터 한다. 새 프로젝트는 VISION부터 채운다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

기획 쓰기·채번 전 `vibe plan-sync`, spec/만 담은 커밋 직후 `vibe plan-push`. CLI는 `gusta` 뒤에 붙인다.

## 1. 시작
- ARCH가 없는 새 프로젝트는 gusta-create-architecture의 VISION 단계부터 시작한다. 기존 프로젝트는 VISION을 먼저 확인한다. 바꾸려면 사용자 확인을 받고 gusta-update-ssot로 넘긴다.
- 시안과 프로토타입은 `gusta taste show`의 확정 원칙과 최근 선택을 참고한다. 사용자가 고르면 `gusta taste guide`로 이유·기존 가설을 확인한다.
- 스택·구조·검증 명령·제품 단계를 정하거나 바꿔야 하면 gusta-create-architecture부터 한다.
- 이어갈 때 `choices list --archived --json`에서 이 주제의 `sketch:<slug>`·`showcase:<slug>` 선택을 확인한다. 요청한 revision이 다르거나 경고·누락·시안·변형·대화·hub와 불일치가 있으면 중단하고 선택을 확인한다. 선택만으로 구현·배포하지 않는다.
- `discarded`면 사용자가 그 후보를 전부 버린 것이다. 요청대로 새 후보를 만들거나 6절의 전환 마감으로 닫는다. 요청이 없으면 둘 중 하나를 묻는다.
- 인자가 ideation slug이거나 같은 주제의 open/ready ideation이 있으면 그 문서의 `stage:`(마친 단계) 다음 단계부터 이어 간다 — 마친 단계는 사용자가 원할 때만 다시 열고, 문서에 이미 적힌 것은 다시 묻지 않는다.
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
- 어느 단계든 건너뛸 수 있다. 선택이 끝나면 다음 단계로 직접 진행한다. 멈춤·수정 요청은 우선한다.
- 화면이 보여 주는 것을 바꾸는 요청이면 시각화할지 묻지 않는다. 의미 있는 차이 하나로 갈리는 와이어프레임 두 장을 그려 띄우고 같은 답에서 선택을 묻는다.
- 이 기기에서 일하는 사용자에게는 선택을 물을 때 브라우저로 비교하는 `gusta choices serve`도 안내한다.
- 고르면 요청이 말한 문서·태스크·gusta-start 인계까지 다시 요청받지 않고 이어 간다.
- 고른 와이어프레임이 움직임·느낌·속도처럼 그림으로 답할 수 없는 질문을 남기면 Showcase를 제안한다: 변형 두 개, 각 변형이 시도하는 것, provider 할당량을 쓴다는 점.
- Showcase는 사용자가 승인하기 전에는 시작하지 않는다. 남은 질문이 없으면 바로 4단계로 간다.
- Yammy 실행의 기획 에이전트가 쓴 메시지면 [Yammy 실행 규칙](references/yammy.md)을 먼저 읽는다. 일반 Yammy의 Showcase는 소유자 대신 기획 에이전트의 승인으로 시작하고, 소유자가 채택하기 전에는 4단계로 가지 않는다.
- 메시지에 딸린 규칙이 기획 에이전트를 이 프로젝트의 오케스트레이터로 지정하면 [오마카세](references/omakase.md)도 읽고 차이는 그쪽을 따른다.
- **저장**: 질문하고 멈출 때와 단계를 마칠 때마다 [단계 기록](references/ideation.md)대로 지금까지 정한 것을 쓰고 `vibe sketch save <slug>`한다. `stage:`는 단계를 마쳤을 때만 올린다. 다른 기기는 `vibe plan-sync` 뒤 `/gusta <slug> 기획 이어가기`로 이어 간다.

## 3. 1단계 — 아이디어
- 요구사항 묶음(여러 줄·파일·이슈 본문)이면 해석표를 한 번에 채우고, 짧은 구상이면 추천 초안부터 보인다. 해석표는 대화에만 둔다(요구사항·분류·대상·추천안).
  - **정함**: 사용자가 정한 것 — 그대로 문서로 가고 다시 묻지 않는다.
  - **공백**: 추천안 하나 + 이유 한 줄. **충돌**: 기존 결정 ID@rev와 바뀌는 점.
  - **민감**: 과금·데이터 삭제·개인정보·보안 — 사용자가 명시하기 전에는 `[?]`.
- 요구사항을 조용히 버리지 않는다 — 모든 줄이 문서·태스크·미룸·안 할 것 중 하나로 끝난다.
- 달라진 내용만 요약하고 결과가 갈리는 질문만 묶는다(충돌·민감·공백 순). 핵심 흐름·제외 범위·위험한 가정을 확인한다. 기술 판단은 gusta-create-task로 넘긴다.
- level: expert=갈림길만 / mid=선택지+영향 1줄 / novice=시나리오·예시로.

## 4. 2단계 — 시각화
[시각화](references/visualize.md)를 읽고 한다. 대상 프로젝트의 UI 컴포넌트로 와이어프레임을 빠르게 그린다. 사용자가 남길 안(하나 또는 여럿)을 고르면 마친다.

## 5. 3단계 — 프로토타입
[프로토타입](references/prototype.md)을 읽고 한다. 고른 변형은 `vibe ab keep`으로 참고 브랜치에만 남기고 이 checkout에 반영하지 않는다.

## 6. 4단계 — 문서와 태스크
- 새 도메인은 gusta-create-ssot, 기존 도메인은 gusta-update-ssot — 해석표·남긴 시안·고른 프로토타입이 재료이고(고르지 않은 안은 대안, 이유는 사용자 선택 근거), 못 정한 공백만 묻는다.
- 이어서 gusta-create-task로 실행할 태스크까지 만든다(채택된 review는 SSOT 없이). 이미 고른 안은 다시 묻지 않는다. 프로토타입 브랜치를 쓰는 태스크는 `ref:`에 그 브랜치를 적는다. 핵심 화면이 기대하는 모습은 acceptance에 말로 적는다.
- ideation 채택 범위를 다 옮겼거나 사용자가 전부 버렸으면 [전환 마감 절차](../gusta-create-ssot/references/ideation.md)로 닫는다.
- 마지막 spec/ 커밋도 `vibe plan-push`한다. 원격 브랜치·SHA 또는 미발행 이유를 남긴다. `planBackup`은 사본으로 구분한다. 올라가지 않은 것을 올렸다고 보고하지 않는다. 코드 반영(`vibe push`)은 하지 않는다.

## 7. 미룬 구상
정하지 않은 것(미룬 구상·고르지 않은 방향·남은 질문)은 [단계 기록](references/ideation.md)대로 ideation 문서에만 남긴다.

## 8. 마감
- 띄운 시안은 `vibe sketch stop <slug>`로 멈춘다.
- 대화를 마칠 때마다 이어서 `vibe prune --comparisons`를 실행하고 그 한 줄을 요약에 싣는다. 그 줄이 이름을 댄 비교는 같은 턴에 처리한다: 이 대화가 끝낸 것은 마무리하고, 이 대화가 만들지 않은 것은 사용자에게 묻는다.
- `vibe log` 1줄. cfg.lang 요약: 진행 줄 / 요구사항 → 결정(ID@rev) → 태스크(T###, ref 브랜치) / 미룬 것 / 버린 것(이유) / plan-push 결과(브랜치, 실패 이유) / 다음 — 멈췄으면 "/gusta <slug> 기획 이어가기로 N단계부터", 끝났으면 "/gusta로 남은 작업 실행".
