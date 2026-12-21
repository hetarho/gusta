# GUSTA

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.* — 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.
>
> **AI가 만들고, 우리는 고른다 — 우리의 취향이 곧 제품이다.**

이 저장소는 프로덕트 엔지니어용 kit GUSTA이고, GUSTA로 만든다. 산출물은 `skills/`의 SKILL.md들이고 `src/`·`bin/`은 설치·검증·세션 도구 CLI다.

## 규칙은 spec/ssot/에 있다
- VISION: 목적. ARCH: 스택·폴더와 모듈 지도·테스트·검증 단계·배포·지원 범위. KIT: 실행 원칙(문서 먼저·적은 토큰·빠른 구현·검증·작업 묶음·맡김·반영·프로젝트 독립성). SPEC: spec 문서 규칙. SKILL: 스킬 역할·공통 규칙·컨텍스트 예산.
- 바꿀 곳에 걸린 결정 블록만 읽는다: `gusta vibe brief <ID-n> --summary` 또는 `rg -n '^- KIT-' spec/ssot/KIT.md`.
- 규칙을 바꾸는 변경은 SSOT부터 고친다. 지금 진행 상태는 `spec/STATE.md`, 설정은 `spec/SETTINGS.md`다.
- 이 저장소의 T###·결정 ID와 대상 프로젝트의 고유명은 `skills/`·`src/`·`bin/`·`test/`에 넣지 않는다(KIT-9).
- `.claude/skills/`·`.agents/`는 배포판 설치 사본이다. 손으로 고치지 않는다 — 원본은 `skills/`다(ARCH-14).
- 모듈별 설계 결정과 그 이유: [설계 노트](docs/design-notes.md) — 그 모듈을 바꿀 때만 해당 절을 읽는다. 로컬 설치·대상 lint·brief 측정·loop 재현 방법은 [검증 세부](docs/design-notes.md#검증-세부)에 있다.
