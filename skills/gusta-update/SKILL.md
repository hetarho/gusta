---
name: gusta-update
description: >-
  설치된 gusta 스킬셋을 최신으로 갱신하고 spec/ 구조 이관·프로젝트 규칙 대조·검증까지 한다.
user-invocable: false
---

# gusta-update — 스킬셋 업데이트와 이관

제품 코드는 보존하고 정책 변경은 따로 승인받는다. 전역 CLI가 최신인지 확인한다. 새 버전이 있으면 사용자가 전역 업데이트를 선택한 뒤 `gusta projects list`에서 이 프로젝트의 업데이트 브랜치를 확인한다.

## 1. 시작 조건
- 미커밋 변경은 보존하고 멈춘다.
- `vibe status --section summary`에 `design`이 있으면 디자인이 끝났는지 먼저 묻는다.
- 이 checkout의 `vibe loop`·`work run`이 끝난 뒤 업데이트한다.
- 맡김 세션에서는 업데이트하지 않고 `vibe inbox add --kind parked --about upkeep --why <글> --result <글> --detail <글>`로 남긴다.
- 최신 land에서 자기 소유 하위 브랜치를 만든다(land 미정·current면 현재 HEAD 기준). land 밖 커밋이 이 업데이트뿐인 작업 브랜치는 이어 쓴다.

## 2. 버전과 프로젝트 규칙
- `gusta outdated`의 installed·latest·`changes`를 본다. `error`면 조회 실패를 알리고 멈춘다.
- 최신 버전이어도 설치·이관 전에 [프로젝트 규칙 대조](references/project-rules.md)를 끝낸다. 제품 단계가 미정이면 [제품 지원 정책](../gusta-create-architecture/references/product-support.md)의 최초 추천으로 연결한다.
- package.json 의존성에 @haeram/gusta가 있으면 그 패키지 관리자로 올린다(예: `npm i -D @haeram/gusta@latest`, lockfile 포함).
- `outdated`가 false면 설치 갱신만 건너뛴다. `spec/STATE.md`가 있으면 이관 확인(`gusta migrate --dry-run`)은 한다.

## 3. 갱신과 이관
- `--agent`를 생략해 잠금 파일에 기록된 도구만 갱신한다. 요청이 있으면 공용 스킬(agy 등)은 `--agent shared`, Claude와 Codex는 `--agent both`, 모두는 `--agent all`로 추가하고 전체를 확인한다.
- 기존 SETTINGS의 `agents` 정책·해석(`agents-route`)과 `orchestrator` 선택을 유지한다. 프로젝트에 없는 키는 전역값을 상속하므로 파일에 대신 적지 않는다. `orchestrator`가 양쪽에 없으면 `off`다. 별도 요청 없이 공급자를 활성화하거나 인증을 요구하지 않는다.
- `gusta install --dry-run`에 충돌이 있으면 목록을 보여 주고 `--force`로 덮어쓸지 묻는다. 그다음 `gusta install`, `gusta agent-block`, `gusta check` 순서로 실행한다.
- `gusta agent-block`이 broken을 보고하면 그 파일·줄을 보여 주고 고칠 방법을 승인받아 마커만 정리한 뒤 다시 실행한다.
- `spec/STATE.md`가 없으면 설치 확인까지만 하고 이관과 spec lint를 건너뛰어 4절로 간다.
- `gusta migrate --dry-run`의 `applied`를 보여 주고(expert는 id·파일, novice는 무엇이 어디로 옮겨지는지) `gusta migrate`를 실행한다.
- 이관은 STATE의 active·inbox·log를 조정 브랜치(SETTINGS `coord`, 기본 `gusta`)의 SESSIONS.md로 옮긴다. 같은 이름의 코드 브랜치 때문에 거절되면 `vibe settings --set coord=<다른 이름>` 뒤 다시 실행한다. 옛 버전 기기와는 선점이 서로 보이지 않으니 모든 기기를 함께 올리라고 보고한다.
- `gusta migrate --headers --dry-run`으로 대상 문서를 확인한 뒤 `gusta migrate --headers`를 실행한다. 계층과 우선순위는 기획자가 정한다. `gusta taste init`으로 VISION·TASTE 골격을 추가한다. 제품 가치를 임의로 확정하지 않는다.
- `migrate`가 남긴 `format.missing`·`format.extra`는 줄별 `provenance`로 판단하고(`unknown`은 프로젝트 줄, 출처를 다시 추적하지 않는다) 규칙 대조 3절대로 처리한다. 승인 전에는 의도적인 규칙·예외를 유지하고 역사 기록과 FORMAT 전체를 덮어쓰지 않는다.
- `unset`이 있으면 gusta-init으로 정한다.
- `gusta lint`로 이관이 더한 오류를 고치고 원래 있던 오류는 보고한다.

## 4. 커밋·반영·보고
- 설치(스킬·의존성·lock·관리 블록)는 `chore: update gusta <from> → <to>`, 이관(spec/만)은 `spec: migrate to gusta <to>`, 승인된 운영 문서는 따로 커밋한다. 별도 plan에 발행할 때는 프로젝트 지침과의 충돌을 해결한 뒤 이관 커밋만 `vibe plan-push --commit <SHA>`로 올린다.
- 미반영 업데이트가 있고 SETTINGS `land`가 브랜치면 `vibe integration ready --tag <tag>` 뒤 `vibe integration finish --tag <tag> --json`을 실행한다. `land-via=pr`이면 PR, merge는 `push=true`면 원격 land, `push=false`면 `--no-push`로 로컬 land에 반영한다. land 미정·current면 커밋만 남긴다.
- [공동 마감](../gusta-start/references/verification.md)의 `nextAction`을 따르고 대상 브랜치·push SHA·PR·로컬 반영 또는 보류 사유를 보고한다.
- 보고:
  - 버전(from → to)과 적용된 이관
  - 조사한 문서·범위와 제외·미확인, 해결한 충돌과 남은 판단, 보존한 프로젝트 규칙
  - 테스트 감사 처분·근거·대체 AC·제거/이동 비용·남은 미확인과 승인/구현할 정리 항목
  - 새로 정한 설정과 lint 결과
  - `changes`를 요약한 "달라진 동작"(cfg.level에 맞춰서)
