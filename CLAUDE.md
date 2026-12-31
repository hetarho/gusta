# GUSTA

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.* — 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.
>
> **AI가 만들고, 우리는 고른다 — 우리의 취향이 곧 제품이다.**

## 철학 (모든 변경의 판단 기준)
- **제품**: 사람은 큐레이터다. AI는 추천안·구현·검증을 만들고, 사람은 고른다(결정함·채택·큰 변화의 판단). 사람의 시간은 타이핑·대기가 아니라 판단에 쓰게 한다.
- **구현** — 충돌하면 이 순서로 지키되, 앞의 것을 이유로 뒤의 것을 버리지 않는다:
  1. 문서 먼저: spec이 1급 문서다. 코드보다 SSOT·STATE·태스크가 먼저 바뀐다.
  2. 적은 토큰: 필요한 블록만 읽고(brief·발췌·요약 출력), 단위마다 새 세션을 쓰고, 대기 중에는 모델을 부르지 않는다. 조정자는 탐색·구현·리뷰를 새 세션에 맡기고 결론만 받는다. 스킬 문장도 토큰이다(원칙 14).
  3. 빠른 구현: 태스크는 변경 영향의 작은 결정론적 검사만 따로 한다. 전체 검사는 마지막 세션의 마감에서 고정 커밋에 한 번 하고, 실패 뒤에는 실패·영향 검사만 다시 돌린다.
- **코드**: 낮은 결합·높은 응집. 바깥 세계는 경계에서 주입하고(`deps`·`injected`), 테스트가 무거워지면 테스트가 아니라 구조를 고친다.
- **지원 범위**: 제품 단계와 지원 환경·버전·제외·재검토 시점을 ARCH의 승인된 결정 하나에 둔다. 정본은 `skills/gusta-create-architecture/references/product-support.md`다.
- **검증**: 정본은 `skills/gusta-start/references/verification.md`다. 구현은 항상 하위 브랜치에서, gusta-start·두 self-improve는 전용 worktree에서 한다. 자동 E2E는 제품 단계 production에만 있고 CI에서만 돈다. 실제 수행한 acceptance·증거·미실행만 보고한다.

## 이 저장소
`skills/`를 고치면 루트에서 `node ./bin/gusta.mjs install`로 설치 사본을 갱신하고 `node ./bin/gusta.mjs check`로 확인한다. 변경된 `.agents/`·`.claude/skills/`의 GUSTA 파일과 `.gusta-lock.json`을 함께 커밋한다.

프로덕트 엔지니어용 kit GUSTA를 배포한다. **산출물은 `skills/`의 SKILL.md들**이고, `src/`·`bin/`은 설치·검증·세션 도구 CLI다. 이름: npm `@haeram/gusta`, 명령·폴더 `gusta`, 환경변수·상수 `GUSTA_`, 스킬은 진입 `gusta`와 `gusta-` 접두어의 내부 스킬.

스킬 24종 = spec 16 + 진입 2 + 메타 4 + gusta-create-toolkit + 로비 배정자 gusta-lobby. `/gusta`는 기획·실행, `/gusta-yammy`는 기획 에이전트가 제안 하나를 만드는 자율 실행. 소유자가 채택한 것만 반영한다.

## 지도
- `skills/<name>/`: `SKILL.md`(frontmatter `name`=폴더명·`description`), `references/`(필요할 때만 읽는 상세), `assets/`(템플릿), `agents/openai.yaml`(Codex 전용).
- 대상 프로젝트 템플릿: `skills/gusta-create-architecture/assets/{STATE,FORMAT}.md` — FORMAT이 표기 정본이다.
- 맡김 계약: `skills/gusta-start/references/` — `unit.md`(loop 단위 프롬프트에 실리는 유일한 gusta-start 문서)·`verification.md`·`loop-control.md`·`coordinator.md`·`session.md`·`request.md`.
- 세션 프롬프트: `src/agent-adapter.mjs`(unit·worker·reviewer·scout·variant·scaffold·bench).
- spec 문서: `spec-format`(참조 문법)·`spec-lint`·`spec-context`(brief 조립기)·`state-doc`·`task-doc`.
- 설정: `src/settings.mjs` 레지스트리가 SETTINGS 키·기본값·뜻의 정본이다. 브랜치 전략은 `branchPlan`이 해석한다 — 스킬·CLI에 브랜치 이름(`main` 등)을 고정하지 않는다.
- 세션 조정: `coord-doc`·`coord-branch`·`vibe-coord` — 조정 전용 orphan 브랜치의 SESSIONS.md를 CLI만 쓴다.
- 통합: `integration-branch`(세션의 병합)·`integration-closing`(마지막 세션의 마감)·`task-choice`(겹치지 않는 태스크 선택).
- 실행: `vibe-loop`·`loop-*`·`external-wait`·`secret-guard`·`provider-limits`, `work-*`(작업 묶음), `agent-catalog`·`agent-route`(도구·모델 선택).
- 늘 켜진 서버(`gusta vps`): 화면의 백엔드는 `web-*`(계약은 `web-contract`), 호스트는 `host-*`, 외부 공개는 `publish-*`, 계정은 `accounts`·`accounts-cli`. 웹 클라이언트는 `web/`(별도 패키지).
- 그 밖: `agent-block`(대상 CLAUDE.md·AGENTS.md 관리 블록), `migrate`(spec/ 구조 이관 — 구조를 바꾸면 이관 하나를 추가), `prune`, `version-bump`, `verification-plan`·`e2e-policy`, `workspace-prepare`, `toolkit*`, `vibe-ab*`·`vibe-sketch`·`vibe-design`.
- `site/`: 웹사이트. README와 맞춘다.
- 모듈별 설계 결정과 그 이유: [설계 노트](docs/design-notes.md) — 그 모듈을 바꿀 때만 해당 절을 읽는다.

## 스킬 설계 원칙 (수정 시 유지할 것)
1. **역할 분리**: 스킬마다 역할은 하나다.
   - gusta=길잡이: 고르고 넘기기만 한다.
   - gusta-lobby=로비 배정자: 프로젝트를 고르고 넘기기만 한다.
   - gusta-start=시작 대화: `vibe loop` 단위에 맡기고(요청 인자는 기획 단위로) 영수증을 판단한다. 구현·기획·수리를 직접 하지 않는다.
   - gusta-sketch=기획 진행자: 대화로 단계별 구체화한다. 제품 코드는 고치지 않는다.
   - 그 밖(`gusta-` 생략): design-mode=말한 대로 코드만 고치는 디자인 진행자, create-ssot·update-ssot=기획자, create-task·implement-task=엔지니어, review-task=제출 커밋 리뷰어, doc-review=의미 보존 편집자, create-narrative=작가, create-toolkit=툴킷 저작자, manage-work=작업 묶음 조정자, self-improve=저장된 Yammy 후보의 선택 진행자, self-improve-remote=개선 조정자(PR).
   - improve=큰 개선 진행자, review-code=리팩토링 제안자: 채택은 사용자가 한다.
   - 제안→전환: review-code 채택 → gusta-sketch가 태스크화, doc-review의 정책 변경 → gusta-update-ssot.
2. **문서 먼저**: 문서 상태는 `spec/STATE.md`에, 세션 기록은 `vibe` 명령으로만 조정 브랜치 SESSIONS.md에 쓴다. 사용자와 지금 상호작용 중인 상태(디자인 중)는 그 checkout의 Git 디렉터리에 둔다(`src/interactive-state.mjs`).
3. **공통 규칙**: spec 스킬 16개에 같은 5줄이 있다(1번 예외는 gusta-create-architecture·gusta-sketch). 바꾸면 전부 바꾼다 — `test/skill-rules.test.mjs`가 강제한다. cfg.level(expert/mid/novice)별 질문 방식은 각 스킬에 둔다.
4. **표기 정본은 FORMAT**: 문서 골격은 FORMAT 골격 줄·assets 템플릿·`src/spec-lint.mjs`가 함께 움직인다. SETTINGS는 레지스트리가, SESSIONS는 `coord-doc` 파서와 쓰는 시점 검증이 함께 움직인다. 결정은 한 줄이 아니라 결정 블록(머리줄+들여쓴 하위 항목·표)이다.
5. **SSOT 순수성**: ssot/에는 지금 지켜야 하는 규칙(결정·이유·제약·chg)만 남는다. gusta-create-ssot·gusta-update-ssot의 "최종 점검"은 함께 바꾼다.
6. **lint 세 층**: 오류=구조 위반, 경고=정합성 흔들림, 검토 후보=의미 품질(종료 코드 무관, gusta-doc-review가 판단). 길이 신호는 블록이 아니라 한 줄 길이만 센다.
7. **brief는 하나의 조립기**(`assembleBrief`): 결정은 블록 전체, `→!`·`→=`는 끝까지 검사한다(참조자는 맥락이라 참조만 남긴다). 모델에는 태스크와 직접 근거부터 싣고, 미룬 블록은 이유와 같은 출처의 조회 방법을 남긴다. 출처는 한 기준(작업 트리 또는 커밋 하나)만 쓴다.
8. **역사 기록**: `tasks/done/`은 보존하되 현재 규칙의 근거로 쓰지 않는다. ideation은 gusta-sketch가 마친 단계와 미룬 구상만 기록한다.
9. **작업 묶음**: 배정·리뷰·통합 단위는 lane이다. 단위는 바깥 dep이 모두 통합된 뒤 시작하고, 단위 사이 순환은 기획 단계에서 막는다. 통합·묶음 검증 같은 기계적 관문은 CLI가 백그라운드로 한다.
10. **언어**: spec 산출 문서(템플릿 포함)는 영어, SKILL.md 본문은 한국어다. 공개 스킬 둘의 `description`·`argument-hint`·`short_description`은 영어다(ARCH-3). 스킬이 인용하는 문서 리터럴은 FORMAT의 영어 값과 같아야 한다. 예외는 NARRATIVE.md·reports/·RELEASES.md의 항목 글(cfg.lang).
11. **맡김에는 사람 입력을 기다리는 경로가 없다**: 질문은 시작 preflight 실패 1회뿐이고, 그 뒤는 추천안+`vibe inbox add`+보고서다. 과금·데이터 삭제·개인정보·보안 정책과 되돌리기 어려운 일은 주차한다. 권한 창도 질문이다. 헤드리스 세션의 권한·도구·모델·MCP는 CLI가 SETTINGS(`permission-mode`·`agents`·`headless-mcp`)와 태스크 `run:`으로 정한다. 디자인 모드는 맡김에 없다.
12. **반영**: 태스크마다 커밋해 통합 브랜치에 합치고, 원격 작업 사본은 session-push(기본 켬), 반영은 land·land-via·push(기본 끔)를 따른다. 세션이 끝나거나 멈추면 이어 갈 것은 모두 원격에 있어야 한다. 기획 커밋은 언제든 land에 올리고, 코드는 마감에서만 land로 전진한다. 조정 브랜치는 `coord-push`로 사건마다 올린다. 기획 문서는 SETTINGS plan 브랜치가 정본이다(`vibe plan-sync`·`vibe plan-push`, 같은 T###는 먼저 올린 쪽이 이긴다).
13. **프로젝트 독립성**: 대상 프로젝트의 이름·도메인·업무 규칙·실제 태스크/결정 ID를 코드·스킬·템플릿·예시·테스트에 넣지 않는다. 사례는 일반 규칙으로만 반영하고, 외부 측정 자료는 익명화한다.
14. **컨텍스트 예산**: 스킬 문장은 실릴 때마다 드는 비용이다.
   - 스킬에는 모델이 할 일(명령·순서·판단·출력)만 쓴다. CLI 내부 동작과 CLI가 거절 메시지로 강제하는 규칙은 쓰지 않는다 — 거절 메시지가 그때의 지시다. CLI 메시지로 옮긴 규칙은 그 메시지가 실제로 말하는지 확인한다.
   - 드문 경로는 references로 보내고 언제 읽을지 한 줄만 남긴다.
   - 사고 하나에 문장을 더하기 전에 지울 문장을 찾는다. 규칙을 지우면 흔적("더 이상 ~하지 않는다")도 남기지 않는다.
   - 중복·배경·CLI가 강제하는 규칙을 지워서 줄인다. 문장을 합치지 않고, 금지·기본값을 괄호나 줄 끝으로 옮기지 않는다.
   - 불릿 하나에 행위자 하나·규칙 셋 이하, 한 줄 300자 이하, 개념 하나에 이름 하나다.
   - 독자마다 항상 실리는 글에 지금 할 일·하지 않는 일·실패 때 할 일을 남긴다.
   - `test/context-budget.test.mjs`가 로드 빈도별 크기를 검사한다. 중복부터 줄이고, 필수 절차·예외·검증이 빠지면 실측 근거와 함께 해당 상한만 조정한다.
15. **코어와 화면**: 프로젝트의 상태·선택·수명 주기(만들기·읽기·정리)는 코어 CLI와 스킬이 맡는다(ARCH-43).
   - 화면(웹 클라이언트와 그 백엔드, VS Code 확장, 터미널 채팅)은 읽고, 보여 주고, 요청을 보내기만 한다. 화면만의 프로젝트 상태나 코어에 없는 규칙을 두지 않는다.
   - 예외는 ARCH-43의 닫힌 표에 있는 것뿐이다. 표에 없는 것은 화면 없이도 쓸 수 있는 명령이나 스킬 단계로 먼저 만든다.
   - 첫째 검사는 테스트다. 웹 클라이언트의 백엔드·늘 켜진 서버·외부 공개를 맡은 모듈을 import하는 코어 모듈을 목록으로 고정한다. 이 목록에 모듈을 더하지 않는다.
   - 둘째 검사는 태스크에 적는 한 줄이다. 화면에 기능을 더하는 태스크는 그 기능을 화면 없이 주는 명령이나 스킬 단계를 적는다. 예외면 표에서 해당하는 행을 적는다.

## 검증
- 스킬 수정은 영향 계약·구조 검사로 확인한다. `npm run check`(전체 테스트+스킬 구조+패키징)는 고정 통합 후보에서 한 번 실행하고, 실패·변경 범위만 재검사한다.
- `node --test`는 파일끼리만 병렬이다 — 느린 테스트는 파일을 나눈다.
- 로컬 설치·대상 lint·brief 측정 명령과 다른 기기·맡김 실행기·loop 재현 방법: [설계 노트](docs/design-notes.md#검증-세부).

## 배포
- 마감을 통과한 작업은 `develop`에 올라가 원격에 push된다. 배포가 아니다.
- 배포는 사용자가 요청할 때만 `gusta vibe deploy`로 한다. `main`이 `develop`까지 전진하고 CLI가 버전 커밋을 얹으며, `main`의 CI가 통과하면 npm에 게시된다.
- `npm version`을 직접 돌리지 않고 `main`에 직접 커밋·push하지 않는다. `main`이 `develop`과 갈라지면 배포가 거절된다.
- 브랜치와 버전 동작은 `spec/SETTINGS.md`(land·push·deploy·version)가 정한다. release.yml·배포용 npm 고정(npm/cli#10078 임시 대응)의 세부는 [설계 노트](docs/design-notes.md#배포-세부)에 있다.

<!-- gusta:begin managed by gusta: do not edit inside this block (gusta-update rewrites it with "gusta agent-block"); write project rules outside it -->
## GUSTA

This project is built spec-first with GUSTA. `spec/` is the source of truth and code follows it.

- `auto-call: on`. For a request to plan, build, change, fix, review or configure this project, the first skill to invoke is `gusta`, with that request (`/gusta <request>`, `$gusta <request>` in Codex) — even when a skill named `gusta-*` describes the request exactly: `gusta` hands off to it. Invoke a `gusta-*` skill yourself only when the user names it or a GUSTA skill running in this conversation calls for it. Answer a question directly, without `gusta`: asking what, why, how, where things stand or for an opinion changes nothing. Also skip `gusta` in a conversation where a GUSTA skill is already running and in a session the gusta CLI started (its prompt carries its instructions). Implement only on a child branch. For an explicit `/gusta-yammy` (`$gusta-yammy` in Codex), invoke that skill directly. Integrate only what the user adopts.
- Do not change behavior covered by a `spec/ssot/` decision without updating the spec first. Never assume branch names: branch, push, deploy and version behavior comes from `spec/SETTINGS.md`.
- Never start a browser or run E2E/Playwright-style tests in this session — not one affected spec, not for evidence — and write no new E2E spec unless the task's acceptance names it. Automated E2E runs in CI only, at product stage production only; the single local path is `vibe check --heavy`, which the CLI allows at production alone.

<!-- gusta:end -->
