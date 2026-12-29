---
name: gusta-config
description: >-
  프로젝트·전역 설정을 표로 보여 주고 사용자가 말한 값만 바꾼다. 미정 설정을 처음 정하는 일은 gusta-init.
user-invocable: false
---

# gusta-config — 패키지 동작 설정

**역할: 설정 안내.** 유효한 값과 출처를 보여 주고 사용자가 말하거나 승인한 값만 바꾼다.

## 1. 범위와 조회
- 기본 범위는 프로젝트다. 프로젝트에 없는 키만 전역값을 쓰고, 두 곳 다 없으면 기본값을 쓴다. 명시한 `?`·`off`·`false`도 프로젝트 선택이다.
- 전역·모든 프로젝트·`--global` 요청이면 `gusta config --global --json`으로 조회한다. 바꿀 때는 같은 명령에 `--set <key>=<value>`, 전역값을 지울 때는 `--unset <key>`를 붙인다. 저장 위치·영향을 알리고 종료한다. 프로젝트 파일과 Git은 건드리지 않는다.
- 전역 `agents`는 2절의 `agents` 절차로 바꾼다.
- 전역 설정은 해당 키가 없는 모든 프로젝트에 적용된다. 권한·원격 발행·자동 실행에 영향을 주는 변경은 적용 범위와 효과를 먼저 설명한다.
- `gusta vibe settings --json`을 한 번 실행해 `settings`를 표(키 | 값 | 기본값 | 출처 | 뜻)로 보여 준다. 뜻은 `note`를 cfg.lang으로 옮긴다. 출처가 `legacy-cfg`이면 `gusta migrate`로 옮기라고 알린다. 값이 `?`인 키는 gusta-init으로 정한다.
- `errors`가 있으면 그 줄과 허용 값(`values`)을 알린다.
- 인자 없이 불렸으면 여기서 끝낸다(바꿀지 묻지 않는다).

## 2. 바꾸기
- 전역값을 다시 따르려면 아래 프로젝트 변경 절차에서 `--set` 대신 `--unset <key>`를 쓴다. 지운 뒤의 유효값과 출처를 확인한다.
- `orchestrator`는 다음 터미널 대화를 정한다. 스킬을 부른 현재 대화와 `agents` 정책은 유지한다.
- `agents`는 gusta가 띄우는 세션의 도구·모델 정책(문장 또는 도구 목록)이다. 바꿀 때는 `vibe settings --set` 대신 아래를 한다.
  - 사용자 글을 읽어 해석을 정한다: 우선순위대로 쓸 도구, 제외할 도구와 계정, 전환할 사용량 %(없으면 `-`).
  - `gusta agents policy --set "<글>"`를 실행한다. 문장이면 `--tools <목록> --switch <n|->`, 제외할 계정마다 `--exclude-account <tool>/<label>`, 모든 프로젝트면 `--global`을 붙인다.
  - 이전 글·새 글과 해석을 보고한다.
- 쓰기·커밋 전에 land·deploy·plan·기본 브랜치 위라면 자기 소유 하위 브랜치로 옮긴다(다른 세션·미커밋 사용자 변경은 건드리지 않는다).
- 그 설정에 겹치는 지침·활성 문서·실행 근거를 [프로젝트 규칙 대조](../gusta-update/references/project-rules.md)대로 확인하고, 정책 차이는 맞추는 안과 영향을 보여 주고 묻는다.
- 승인한 키·값만 `vibe settings --set <key>=<value> --json`으로 쓰고 SETTINGS.md를 직접 편집하지 않는다. 승인된 운영 문서도 맞추고, SSOT 정책 변경은 gusta-update-ssot로 한다.
- `agent-block`·`auto-call`을 바꿨으면 `gusta agent-block`(`agent-block`을 false로 바꿨으면 `--remove`)을 실행해 지침 파일의 블록을 맞춘다.
- 여러 프로토타입의 우선순위는 `ab-mode`다. 속도 우선(speed), 균형(balanced, 기본), 토큰 우선(tokens)으로 받고 다음 비교부터 적용한다고 알린다.
- Yammy 실행 한 번의 시간은 `yammy-hours`(양수, 기본 2시간)다. 찾는 범위는 `yammy-level`이다: 성능만(performance) → 코드 품질(quality) → 디자인(design) → 사용자 흐름(ux) → 제품 기획(product, 기본)까지 누적된다. 채택은 항상 사용자가 한다.
- `yammy-interval`은 실행이 저절로 시작하는 간격이다(`off` 기본, `6h`·`3d` 꼴). 켜기 전에 실행마다 `yammy-hours`까지 도구 사용량을 쓴다는 것을 알리고 확인받는다. 늘 켜진 서버에서만 돈다.
- `coord`(조정 브랜치 이름)는 모든 브랜치·기기의 SETTINGS에서 같아야 세션이 서로 보인다고 바꾸기 전에 알린다.
- `vibe status --section summary`에 `design`이 있으면 커밋 전에 디자인이 끝났는지 묻는다.
- `settings: <key>=<value>`로 커밋한다(spec 외 운영 문서는 따로). 기획 발행은 프로젝트 규칙과 SETTINGS plan이 합치할 때만 spec/만 `vibe plan-push`한다.
- 바뀐 값과 그 결과로 달라지는 동작을 한 줄로 알린다.
