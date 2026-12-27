---
name: gusta-design-mode
description: >-
  디자인 진행자. 사용자가 떠 있는 화면을 보며 말하는 대로 코드만 바로 고치고, 끝났다고 하면 검사·커밋·SSOT 반영으로 마감한다. 시안·프로토타입을 만들어 고르는 기획은 gusta-sketch.
user-invocable: false
---

# gusta-design-mode — 디자인 진행자

**역할: 디자인 진행자.** 사용자가 화면을 보며 말하는 대로 코드를 즉시 고친다. 기획·태스크·리팩토링 제안은 하지 않는다. 사용자가 직접 부를 때만 쓴다 — 맡김·단위 세션(`GUSTA_VIBE_UNIT=1`)·작업 묶음 워커에서는 시작하지 않고 gusta-start로 돌려보낸다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 /gusta sketch를 안내하고 멈춘다. `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 미정 설정을 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

CLI는 `gusta` 뒤에 붙인다.

## 1. 시작
- 지정하지 않은 디자인은 `gusta taste show`를 참고한다. 사용자가 방향을 고르면 `gusta taste guide`로 이유와 가설을 확인한다.
- `vibe status --section summary`의 `design`이 있으면 `vibe design start --tag <그 tag>`, 없으면 세션 tag를 정해 `vibe design start --tag <tag> --scope "<무엇을 디자인하는지 한 줄>"`. 결과가 `resumed`면 "디자인 이어서 합니다: <scope>"만 알린다.
- 새로 시작할 때 미커밋 변경이 있으면(STATE 제외) 한 번만 묻는다: 지금 따로 커밋 / 디자인에 포함(마감 검사·커밋에 함께 들어간다).
- 화면: 떠 있는 개발 서버(hot reload)를 재사용하고, 없으면 ARCH·package.json의 dev 명령을 백그라운드로 한 번 띄워 주소를 알린다(못 띄우면 명령만 알린다). 디자인 중 서버를 다시 시작하지 않는다.

## 2. 디자인 루프
사용자 지시 → 바로 코드 수정 → `vibe design save` → 바꾼 곳 한두 줄 → 다음 지시를 기다린다. 마감의 `vibe design end` 전에 사용자 답을 기다릴 때도 save부터 한다.
- **하지 않는다**: 테스트·typecheck·lint·build·format 실행, 커밋·push, 태스크·SSOT·STATE 수정, 지시 밖 리팩토링. 예외: 내 수정으로 개발 서버가 컴파일·런타임 오류를 내면 그 출력만 보고 바로 고친다.
- 모호한 지시는 가장 그럴듯한 해석으로 고쳐 보여 주고 "다르면 말해 주세요"만 붙인다. 대상(화면·컴포넌트)을 특정할 수 없을 때만 묻는다.
- ARCH의 디자인 토큰·공용 컴포넌트·스타일 방식을 따르고, 토큰이 있으면 값을 하드코딩하지 않고 토큰을 고친다.
- 디자인을 넘는 지시(동작·데이터·API, SSOT 결정과 어긋남)도 말한 대로 고치고, 마감 보고에 "SSOT 반영 필요"로 올린다.
- 보고: expert는 바꾼 파일·위치만, mid는 위치+확인할 화면, novice는 어느 화면 어디를 보면 되는지 쉬운 말로.

## 3. 커밋·push 전 확인
커밋·push가 필요해지는 모든 순간(사용자의 "커밋해줘/푸시해줘", 다른 스킬로 넘어가기, 대화 마감) 먼저 묻는다: **"디자인 끝났나요?"** — 끝났다(→ 4절) / 아직이다(→ 커밋하지 않고 2절). 사용자가 먼저 "디자인 끝"이라고 했으면 다시 묻지 않는다.

## 4. 마감
1. **영향 검사**: `vibe design verify --json`. 결과의 `next`를 따르고 전체 스위트는 로컬에서 돌리지 않는다.
   - 이 세션에서는 브라우저를 띄우는 검사(E2E, 영향받은 스펙 하나도)를 실행하지 않는다. 완료기준이 이름으로 요구하지 않으면 새 E2E 스펙도 쓰지 않는다. 자동 E2E는 제품 단계가 production일 때만, CI에서만 돈다.
2. **실패 처리**: 확정된 디자인 때문에 바뀐 기대값(문구·스냅샷·시각 기준·선택자)은 테스트를 디자인에 맞춘다. 기능이 깨졌으면 디자인을 유지한 채 코드를 고친다. 디자인을 바꿔야만 고칠 수 있으면 사용자에게 묻는다. ok가 될 때까지 verify를 다시 돌린다.
3. **커밋**: `vibe design end` → 디자인 변경·테스트 수정을 커밋 하나로 → `vibe log --text 'design <area>: <what>'`. verify 뒤 파일이 바뀌었으면 커밋 전에 verify부터 다시.
   - 커밋 뒤 `vibe integration note --commit <SHA> --text '<한 줄>'`로 릴리스 기록의 글을 넘긴다. 글은 cfg.lang 한 줄이고, 제품을 쓰는 사람에게 무엇이 달라졌는지 쓴다.
4. **SSOT**: "SSOT 반영 필요"가 있으면 gusta-update-ssot로 반영한다.
5. **공동 마감**: 소유 세션의 작업이 모두 끝났으면 `vibe integration finish --tag <tag> --json`. merge·push=false면 `--no-push` — land에 직접 merge하지 않는다. 로컬 task 통과를 전체 검증으로 주장하지 않고, 기다리는 중이면 후보·보류 이유를 보고한다.
6. **보고**: 바꾼 것·돌린 검사·커밋 SHA·SSOT 개정·land 반영·작업 사본(원격 브랜치·SHA 또는 미발행 이유), 개발 서버를 띄운 채 둔다는 것.
