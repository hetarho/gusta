# 빠른 구현을 위한 검증 계약

프레임워크 기본 절차다. 적용되는 프로젝트 지침·활성 문서가 다른 주체·시점·발행을 요구하면 [프로젝트 규칙 대조](../../gusta-update/references/project-rules.md)대로 원문·변경안·영향을 보여 주고 기본 절차로 맞춰도 괜찮은지 묻는다. 이미 구체적으로 승인한 변경은 다시 묻지 않고, 맡김에서는 미승인 차이를 parked로 남긴다.

시작 대화는 수리하지 않는다. 영수증의 `continuation.command`로 호스트에 맡긴다.

## 단계

| 단계 | 범위 | 누가·언제 | 작업 묶음 |
|---|---|---|---|
| task | 바뀐 범위의 영향 단위 테스트·빠른 정적 검사만 | 구현 세션·워커가 하위 브랜치에서 커밋 직전 한 번(`vibe check --tier task`) | `--task-verify` |
| 단위 통합 | 빠른 통합 검사 | CLI가 단위 통합마다 | `--verify` |
| batch | 결정론적 전체 검수 | 세션은 병합하고 끝난다. 마지막 세션의 마감이 고정 후보를 검수·수리해 land에 반영 | `--group-verify` |
| CI | 선언한 지원 브라우저 호환 검사. 자동 E2E는 제품 단계가 production일 때만, 여기서만 돈다(0개도 된다) | land·배포 push마다 원격 CI | — |

- 기존 행동 증거로 충분하면 새 테스트를 만들지 않는다. 검사 분류는 명령 이름이 아니라 실제 의존성·브라우저 행렬로 한다.
- AC마다 주 검증 방법 하나와 owner·stage를 둔다. computer use는 완료기준에 명시할 때만 쓰고 E2E로 대신하지 않는다 — [기록 형식](agent-checks.md).
- 리뷰 세션은 기존 증거와 필요한 빠른 재현만 확인한다. 전체 검사나 이미 대체한 E2E·agent 검사를 다시 띄우지 않는다.
- 기존 활성 묶음도 승인된 매핑으로 `work configure`한다. 세션 종료·태스크 done은 land 반영이 아니다.

## 검사 계획

ARCH 단계별 명령으로 충분하면 그대로 쓴다. 독립 검사 여러 개가 한 스크립트에 묶여 부분 성공을 잃으면 프로젝트 안의 JSON 계획을 ARCH 검증 결정의 `plan:` 하위 줄에 백틱 경로로 연결한다(`vibe check --plan <경로> --tier task|batch`로도 실행한다).

```json
{"schemaVersion":1,"checks":[{"id":"unit","tier":"task","command":"npm run test:unit","inputs":["src/","test/**","package.json"]}]}
```

- `tier`는 `task|batch|ci`다. `ci`는 원격 인계 정보이고 로컬에서 돌리지 않는다.
- `inputs`에는 명령이 읽는 코드·테스트·스크립트·설정·의존성·생성 입력을 프로젝트 상대 경로로 적는다. 모르면 생략한다(전체 트리). ignore된 설정 파일이 입력이면 리터럴 경로로 적는다.
- 작업 폴더나 세션에 의존하지 않고 읽는 환경 변수를 모두 알 때만 `env`에 이름을 나열한다(없으면 `[]`). 기본 환경과 선언한 변수만 전달되며 입력이 같으면 같은 저장소의 다른 작업 트리에서도 통과 기록을 쓴다. `GUSTA_*`도 필요한 이름을 각각 적는다.
- Node.js 테스트의 파일별 통과 기록을 쓰려면 `env`와 함께 `files`에 테스트 경로 패턴을, `trace`에 `node`를 적고 명령에 `{files}`를 한 번 넣는다. 모든 파일에 공통인 입력만 `inputs`에 적는다. 읽은 경로를 빠짐없이 추적할 수 없는 파일은 매번 실행한다.
- 계획을 선언하면 모든 단계가 정해진다. 빈 단계에 명령을 추론해 넣거나 설명문에서 명령을 추측하지 않는다. 단계별 명령을 함께 적었으면 계획과 일치시킨다.
- `declared:false`·`partial:true`나 지침에만 남은 명령은 실행 전에 연결하거나 미지원 범위로 명시한다.

## 공동 마감

1. 태스크 경계마다 `vibe integration merge --tag <tag>`로 끝낸 작업을 통합 브랜치에 합친다(`vibe loop`는 스스로 한다). 멈추면 `nextAction`대로 한다.
2. 일을 마치면 `vibe integration finish --tag <tag> --json`을 실행하고 끝낸다. 응답에 `working`이 있으면 병합까지가 이 세션의 몫이다.
   - `finish` 전에 `vibe integration note`가 글 없이(`text: null`) 보여 주는 태스크마다 `vibe integration note --task T### --text '<한 줄>'`로 릴리스 기록의 글을 넘긴다.
   - 글은 cfg.lang 한 줄이다. 제품을 쓰는 사람에게 무엇이 달라졌는지 쓰고, 태스크 제목을 옮기지 않는다.
3. 마지막 세션이면 같은 호출이 고정 후보를 검수한다. 실패하면 누가 만든 실패든 `nextAction`대로 수리하고 `vibe integration repair`로 낸다. 통과하면 land에 반영한다.
4. `waiting-agent`면 응답 `attention`의 명령대로 한다. 후보 SHA에서 직접 관찰한 것만 양식(`acceptFile`)에 채운다 — 남의 관찰을 대신 기록하지 않는다.
   - 관문 소유자는 `approve`(반영까지 한 번에), 다른 세션은 `propose`로 낸다.
5. 반영은 SETTINGS land·land-via·push대로다. merge·push=false면 손으로 실행하는 `finish`·`approve`·`repair`에 `--no-push`를 붙인다.
   - 작업 사본(`sessionBranch`)과 land 반영 결과를 나눠 보고한다. 원래 checkout 전환·force push는 금지한다.

- 맡김은 `finish --now`를 쓰지 않는다. 일하는 세션이 남은 채 마감하는 것은 소유자가 정한다.
- 원격 불명·미발행은 반영 완료로 세지 않는다.

단위 세션은 끝내기 전 spec lint 경고(기존 경고는 통합 결과 `specWarnings`)를 소유 스킬대로 고친다. STATE·태스크 정합은 gusta-implement-task 마감, base<rev는 gusta-create-task, SSOT 참조·pending은 gusta-update-ssot, SSOT 형식은 gusta-doc-review다.
사람 판단이 필요한 것만 경고 원문과 함께 parked로 남기고, 못 고친 수는 태스크 result의 `limits`에 남긴다.

## 실패 뒤

- 수리 단위는 `nextAction`대로 실패·영향·미실행 범위만 다룬다. `vibe check --tier task --diff-base <관문 커밋>`으로 수정분을 확인하고 유효한 성공은 재사용한다. 입력·정책 변경 같은 무효화 근거가 있을 때만 전체를 재실행한다.
- 실패 재현용 빌드는 `--heavy`로 한 번에 하나씩, 다른 검사와 동시에 돌리지 않는다. CI에서 실패한 E2E의 `--heavy` 재현은 production일 때 구현 세션 밖에서만 한다.
- 돌지 않은 검사는 태스크 result의 `limits`와 끝 요약에 이름을 적는다.
- 범위 밖 문제는 태스크 result의 `limits`와 inbox(`suggest` 또는 다음 태스크)로 분리한다.
- 호스트가 끝난 뒤 잇는 실행도 같은 `--tag`·원래 마감을 쓴다.
- 미완료를 통과로 바꾸거나 하드 관문·권한을 우회하지 않는다.

## CI

land·배포 push마다 `vibe ci wait --commit <sha> --diff-base <묶음 시작 SHA> --json` 한 번(또는 push `--wait-ci`)으로 기다린다 — Claude는 셸 백그라운드+완료 알림, Codex는 긴 timeout의 단일 블로킹 호출이고 sleep→조회 반복은 하지 않는다. 같은 SHA에서 이미 통과한 CI·릴리스 증거는 재사용한다. CI 결과의 자리는 실행 기록이다. `unchecked`면 끝 요약의 다음 단계에 `check CI later: <sha> <checkUrl>`과 `reason`·`hint`를 적고 진행한다. 맡김에서 CI 실패는 호스트가 근거를 담은 수정 태스크를 만들어 **다음 단위로 우선 실행**한다.
