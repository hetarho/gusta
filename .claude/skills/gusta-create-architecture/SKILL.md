---
name: gusta-create-architecture
description: >-
  spec/ 초기화와 아키텍처 SSOT(ARCH: 스택·구조·검증 명령·제품 단계) 작성·개정. gusta-sketch가 부르는 내부 기획 스킬.
user-invocable: false
---

# gusta-create-architecture — 초기화 + 아키텍처 SSOT

**역할: 엔지니어.** 기술 결정을 이끈다. 무엇을 만들지(기획)는 gusta-create-ssot의 몫이다.

## 공통 규칙 (모든 spec 스킬)
1. 배정된 brief나 지정된 status를 먼저 본다. 없으면 `vibe status --section summary`만 본다. spec/이 없으면 0단계 부트스트랩부터 한다. 새 프로젝트의 VISION을 먼저 채운 뒤 `settings.unset`은 대화형이면 gusta-init으로 정한다. 맡김은 `agents` 미정이면 멈추고 다른 미정 설정은 그대로 둔다.
2. 쓰기·구현 전 문서 상태는 STATE에, 세션 기록은 `vibe beat|claim|inbox|log`로만 남긴다. 구현은 배정된 하위 브랜치·작업 공간에서 한다(land·deploy·plan 제외). `vibe status`에 `design`이 있으면 커밋·push 전에 디자인이 끝났는지 묻고, 끝났으면 gusta-design-mode 마감부터 한다.
3. 산출 문서는 FORMAT 표기·언어를 쓴다. `vibe format --section <절>`로 필요한 절만 본다.
4. 맡김(gusta-start·단위 세션)은 묻지 않는다. 추천안으로 진행해 `vibe inbox add`로 남기고, 되돌리기 어렵거나 프로젝트 밖에 영향을 주거나 권한 창이 뜰 만한 일은 주차한다. 대화형은 묻는다(선택지형 도구 우선). 질문·보고는 cfg.lang·cfg.level대로 한다.
5. brief가 없으면 `vibe brief <ID> --summary`로 시작한다. sourceComplete·`next`를 확인해 필요한 블록만 통째로 읽는다. STATE·FORMAT·ARCH·큰 코드·tasks/done/을 통째로 읽지 않는다. 긴 출력은 파일에 남기고 요약·tail만 본다.

## 0. 부트스트랩 (spec/ 없을 때만)
1. 프로젝트 루트에서 `spec/ssot/`, `spec/tasks/`를 만들고 이 스킬의 `assets/STATE.md`, `assets/FORMAT.md`를 `spec/`으로 복사한다.
2. `gusta taste init --init-git`으로 Git과 VISION을 준비하고 `gusta projects register`로 등록한다.

## VISION
- 첫 커밋이 있으면 기획 쓰기·채번 전 `vibe plan-sync`. VISION이나 TASTE가 없으면 `gusta taste init`. spec/만 담은 기획 커밋 직후 `vibe plan-push`.
- `spec/ssot/VISION.md`와 초기 구상을 읽는다. 이미 확인한 내용은 유지하고 누구의 어떤 문제를 풀지, 제품이 어떤 결과를 줄지, 무엇을 끝까지 지킬지 빠진 내용만 하나씩 묻는다.
- 미정 항목이 있으면 답변을 함께 보여 주고 사용자가 확인한 것만 [o]로 바꾼다. `gusta-first`·rev·chg와 STATE의 [?]·next, 초기 구상의 open을 맞춘다. 맡김은 미정을 확정하지 않는다.
- 부트스트랩이면 VISION을 저장한 뒤 `vibe log --text 'gusta-create-architecture start (spec init)'`. Git 작성자 정보가 없으면 문서는 보존하고 설정이 필요한 항목을 알린다.
- `/gusta vision`이면 여기서 마친다. 새 프로젝트의 초안은 다음에 `/gusta vision`으로, 확정한 뒤에는 `/gusta sketch initial`로 잇는다. initial이 없으면 `/gusta sketch`를 쓴다.

## 대화 수준
- 이후 cfg.level이 `?`일 때만 level을 묻고 cfg를 채운다(level = 답, lang = 대화 언어).
   - a) **expert** — 용어로 빠르게. 세부 기술까지 내가 직접 결정
   - b) **mid** — 선택지와 장단점을 보고 내가 결정
   - c) **novice** — 뭘 만들지만 말하면 기술은 알아서

spec/만 있고 ARCH가 없으면 기존 STATE와 초기 구상을 이어서 첫 ARCH를 쓴다. ARCH가 있으면 개정 모드다: 진행·마감은 gusta-update-ssot 규칙(rev+1·chg·STATE pending·[?] 갱신)을 따르고, 작업 묶음의 활성 attempt에 주는 영향을 보고해 워커가 동기화·재검증하게 한다.

## 1. 컨텍스트
- 스택을 고를 때는 `gusta taste guide`를 따른다.
- 기존 기획에서 알 수 없는 것만 묻는다.
- 기존 코드베이스면 스택을 스캔해(package.json·디렉토리 구조 등) 정해진 것은 묻지 않고 기록한다.
- 제품 단계·지원 범위를 처음 정하거나 바꾸면 [제품 지원 정책](references/product-support.md)대로 추천하고 고르게 한다.
- 운영 절차를 정하거나 바꾸면 [프로젝트 규칙 대조](../gusta-update/references/project-rules.md)대로 확인한다.

## 2. 아키텍처 인터뷰 (level별)
결정할 것: 플랫폼(웹/앱/API) · 스택 · 데이터 저장 · 인증 · 폴더 구조와 컨벤션 · 모듈 경계와 의존 방향 · 테스트 정책 · verify 명령(test·lint·format)과 검증 단계 · CI/CD · 배포/인프라.
- **expert**: 이름만 나열해 묻고("DB? PG / SQLite / Mongo") 인덱스·캐시·모노레포 같은 세부도 묻는다.
- **mid**: 선택지+장단점 각 1줄("PG(관계·확장에 강함, 서버 필요) vs SQLite(운영 제로, 단일 서버 한정)").
- **novice**: 기술명 대신 결과로 묻고("사용자가 몇 명쯤 될까요? 서버 비용을 쓸 수 있나요? 폰에서도 쓰나요?") 답으로 스택을 정해 "데이터는 ○○에 저장할게요 — 무료로 시작 가능해요"처럼 한 줄씩 보고만 한다.
답을 모르면 강요하지 않고 [?]로 둔다. 맡김에서는 추천안으로 ARCH를 쓰고 inbox `decided`에 남기되, 사용자가 inbox를 확인하기 전에는 스캐폴딩 태스크를 구현하지 않는다(inbox `parked`).

## 3. ssot/ARCH.md 작성
gusta-create-ssot의 assets/ssot.md를 `spec/ssot/ARCH.md`로 복사한다(r1). ARCH-n 결정: 스택 / 폴더 구조(트리 압축) / 데이터 저장·스키마 원칙 / 코드 컨벤션(네이밍·상태관리·에러 처리) / 모듈 경계와 의존 방향 / 테스트 정책 / verify 명령 / CI/CD / 배포. ←는 트레이드오프가 있던 결정에만 붙이고, 항목이 여러 개인 결정은 결정 블록(2칸 들여쓴 하위 항목·표)으로 편다.
- 제품 단계·지원 정책은 [기록 형식](references/product-support.md#arch-기록)대로 결정 한 블록에 쓴다.
- 모듈 경계는 낮은 결합·높은 응집으로: 모듈마다 한 책임, 의존은 한 방향, 순수 로직과 I/O(DB·네트워크·파일·시간·난수)를 나누고 바깥 세계는 경계에서 주입한다.
- 새 검증의 기본은 task(변경 영향의 작은 결정론적 검사·빠른 정적 검사, 커밋 직전 한 번) / batch(살아 있는 참여 세션이 모두 ready인 고정 통합 후보의 결정론적 전체 검수 한 번) / CI(선언한 지원 브라우저 호환 검사)다.
- 자동 E2E는 제품 단계가 정한다. production 전(미정 포함)에는 모든 단계와 CI에서 뺀다. production이면 최소 E2E를 CI에만 둔다(0개도 된다).
- 채택한 단계는 `  - task, before each done commit: ` / `  - batch, before code push or final completion: ` / `  - CI, after code push: ` 뒤에 설명 없이 실행 가능한 백틱 명령·원격 관문으로 쓴다. task 명령은 `$GUSTA_DIFF_BASE`(태스크 시작 SHA)로 바뀐 범위를 고를 수 있다.
- 새 worktree의 검사가 무시된 설치 폴더·생성 코드를 필요로 하면 같은 결정에 `prepare:` 하위 줄(lockfile 고정·offline 설치처럼 트리를 바꾸지 않는 명령)을 둔다.
- AC의 검증 주체·단계를 정할 때 [검증 절차](../gusta-start/references/verification.md)의 단계 표를 읽는다. 새 웹 프로젝트는 별도 요구가 없으면 Chrome 하나를 추천한다.
- 테스트 정책은 기존 테스트로 충분하면 재사용하고 실제 검증 공백에만 새 테스트를 더한다. 저위험 변경에 새 테스트나 소스 문자열·구현을 따라 하는 테스트를 의무로 두지 않는다. 최종 관문·CI로 인계한 검증을 면제로 보지 않는다.
- 프로젝트에 이미 검증 지침·스크립트·CI가 있으면 [기존 검증 대조](references/existing-verification.md)대로 맞춘다.

## 4. 마감
- STATE: ssot 행 `ARCH | 1 | 0 | all | <[?] 수>`, next = 기획 SSOT가 없으면 `gusta-create-ssot`, 있으면 `gusta-create-task ARCH`. `vibe log` 1줄.
- 핵심 결정 번호는 `gusta-first`에 읽을 순서로 적는다. cfg `always`에는 모든 태스크가 지킬 결정 ID(제품 단계·지원 범위·컨벤션·테스트 정책·검증 단계)만 공백으로 구분해 적는다. 결정 추가 때마다 포함 여부를 정한다.
- 보고는 cfg.level대로 — novice: 무엇을 정했고 이제 뭘 할 수 있는지 풀어서 / expert: 결정 목록만.
