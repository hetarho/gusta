# 조정자 절차 — gusta-start가 작업 묶음을 쓸 때

SKILL.md 2절의 조건일 때만 쓴다. 조정자(시작 대화)는 구현 단위를 직접 고치지 않는다 — 전용 worktree에서 배정·결정·보고만 맡는다. 끝난 묶음은 다른 세션처럼 통합 브랜치에 합치고, 최종 전체 검수·반영은 마지막에 끝나는 세션의 마감이 한 번 맡는다. 아래 `work ...`·`vibe ...`는 `gusta ...`의 축약이다.

## 1. 시작
- 계획(태스크·STATE)을 커밋한 뒤:
  `work start <slug> --task-verify '<태스크 단계>' --verify '<단위 통합>' [--group-verify '<묶음 완료>'] [--allow-tool '<규칙>' ...] [--review-path <계약 경로> ...] --json`
  - 검증 명령은 ARCH에서 가져와 [검증 절차](verification.md)대로 둔다. 기존 프로젝트 규칙과 다르면 기본 매핑을 권유하고 승인 뒤 활성 묶음까지 맞춘다. 태스크 종료만으로 전체 검사를 실행하지 않는다.
  - `--push <branch>`는 사용자가 통합마다 소유 묶음 브랜치를 발행하라고 요청했을 때만 둔다. land 반영과 전체 검수는 마지막 세션의 마감에 모으며, 이 옵션으로 단위마다 반복하지 않는다. 기본은 묶음 브랜치에 커밋으로만 모은다.
  - `--allow-tool`은 헤드리스 워커가 묻지 않고 실행할 명령 규칙이다(Claude 형식, 예 `Bash(pnpm run *)`) — 워커의 새 worktree에는 프로젝트 허용 목록이 적용되지 않는다.
  - `--review-path`는 계약·마이그레이션처럼 언제나 리뷰가 필요한 경로다. 기본 `--review risky`: 변경 300줄 초과(`--review-lines`), touches 밖 변경이나 touches 미선언, review-path 변경, 테스트 파일 변경 없음(리뷰 단서이며 새 테스트 의무가 아님), 수정 요청·통합 실패 이력, 이 단위 태스크를 가리키는 inbox `decided` — 하나라도 있으면 리뷰, 없으면 정책 승인 후 통합 검증만 한다. 기존 필수 리뷰 정책과 다르면 같은 규칙 대조·승인 절차를 거친다.
- preflight에서 `vibe preflight --probe '<태스크 단계 명령>' --allow-tool '<규칙>'`으로 실제 헤드리스 워커가 그 명령을 권한 확인 없이 실행하는지 실측한다. 거부되면 사용자가 떠나기 전 그 규칙을 허용할지 묻는다.

## 2. 실행
- 탐색·비교·요청을 맡기기 전에 일의 종류를 판단해 `--kind`로 넘긴다.
- 종류: `plan` 결정·태스크 문서 · `write` 안내·글·번역 · `code` 로직·테스트·도구 · `screen` 사용자가 보는 것 · `review` 결과 읽기 · `search` 코드·자료의 사실 찾기.
- 이 대화의 첫 맡김 전과 맡긴 세션이 한도에 걸린 뒤에 `gusta agents brief`를 읽는다. 고른 조합은 `--prefer <tool>[/<model>][@<effort>][,…]`로 넘기고, 다른 조합이 돌았으면 이유와 함께 보고한다.
- `--prefer`는 점수를 올릴 뿐이라 다른 도구가 돌 수 있다.
- 선호의 모델·에포트는 태스크 `run:`보다 앞선다. `run:`대로 맡길 때는 `--prefer`를 붙이지 않는다.
- `--provider`·`--providers`·`--model`·`--effort`는 사용자가 말한 것에만 쓴다.
- `work run --work <slug> --autopilot --json`을 셸 도구의 백그라운드 실행으로 띄운다. 실행기가 실패하거나 예상과 다르게 동작할 때만 [runner.md](../../gusta-manage-work/references/runner.md)를 읽는다.
  - 확인은 `work run --work <slug> --status`, 멈춤은 `kill` 대신 `work run --work <slug> --stop`.
  - 결정 요청만 남으면 실행기는 모델 호출 없이 기다린다(`--decision-wait-ms`, 기본 15분). 답은 아래 조정자 루프가 한다.

## 3. 조정자 루프
`work next --work <slug> --owner <tag> --coordinator [--autopilot] --wait 3300 --json`을 반복하고 `action`대로 한다. 결정 요청이 생기면 바로 반환한다 — Claude는 셸 백그라운드 실행+완료 알림, Codex는 긴 timeout의 단일 블로킹 호출. 55분은 1시간 프롬프트 캐시가 식기 직전에 돌아오는 길이라 줄이거나 늘리지 않는다.
- `decide`: 워커가 기획 결정을 요청했다(`attempt.decision`: question·options·recommendation).
  - 추천안으로 gusta-update-ssot를 진행한다(잠정). inbox `decided`(`vibe inbox add`는 참조를 그 checkout에서 검사하니 기획 공간에서)에 질문·선택·대안을 남긴다. inbox 줄은 `--about`·`--why`·`--result`·`--detail`로 쓰고 글은 cfg.lang으로 쓴다. 과금·데이터 삭제·개인정보·보안이면 정하지 않고 inbox `parked`, 그 attempt는 `work release --attempt <id> --reason parked`로 내려놓는다.
  - 기획은 묶음의 기획 공간(`group.path`)에서 하고 커밋한다. 결정을 요청한 태스크는 base를 새 rev로 올리고(내용은 그대로 — gusta-create-task의 todo 갱신 규칙) STATE ssot의 tasked도 rev로 맞춘다: 이 델타는 그 태스크가 소화한다. 기획 커밋 직후 `vibe plan-push`로 SETTINGS plan 브랜치에 올리고 바로 `work update --attempt <id> --status doing --note '<결정·rev·순서 조건>'`으로 재개한다. 선행 통합을 기다리겠다고 재개를 붙잡아 두지 않는다. 실행기가 기획 브랜치를 그 워커 공간에 합치고 같은 세션을 이어 실행한다.
  - 기획 공간에서는 조정자 하나만 문서를 쓴다. 활성 attempt(released·failed·integrated가 아닌 것)의 계약 불변과 영향 보고는 gusta-create-task 3절 dep 항목·gusta-update-ssot 2절 파급 확인을 따른다.
  - 통합 순서 같은 의존 관계는 태스크 deps(`dep:`)에 반영해 함께 커밋하고 메모로 넘긴다. 실제 순서를 맞추는 일은 실행기와 runtime이 맡는다.
  - 같은 도메인을 참조하는 다른 진행 중 단위는 다음 제출에서 SSOT가 달라졌다며 blocked로 돌아온다. 그 태스크도 base를 올리고 `work update --status doing --note '<rev> 동기화'`로 재개하면 실행기가 같은 방식으로 합쳐 이어 간다.
- `wait`: 그대로 다시 호출한다.
- 공동 통합이 대기면 응답의 `attention`·`nextAction`을 보고하고 [공유 검증 절차](verification.md)로 잇는다.
- `complete`: `ready`·`verified`가 모두 없으면 `work finish --work <slug>`로 묶음을 합친다. `ready.unmerged`가 있으면 `integration.nextAction`대로 고쳐 커밋한 뒤 다시 `work finish`한다. 묶음 브랜치와 합친 커밋(`ready.merged`) 또는 검증 커밋의 자리는 실행 기록이다. 끝 요약에 알리고 마감한다. 다른 세션의 반영은 기다리지 않는다.
- `main-session`: 묶음에서 할 일은 끝났다. `vibe sync` 뒤 남은 explore 태스크와 그 후속을 `vibe loop --tasks`에 맡긴다.
- `stalled`: 원인을 inbox `parked`에 남기고 묶음 밖의 다른 일로 간다 — 기다리지 않는다.
- 실행기가 끝났는데 남은 일이 있으면 결과의 `outcome`·`failures`를 끝 요약에 알린다(자리는 실행 기록). 검증 명령 같은 묶음 설정이 원인이면 `work configure`로 고쳐 다시 실행하고, 코드는 고치지 않는다. 권한·설정 파일·디스크처럼 권한 창이 뜰 일은 parked로 남긴다(SKILL.md 3절).
- 결과의 `published.pushed`가 false면 그 묶음은 이 기기에만 있다. `reason`·`next`를 끝 요약에 알린다(자리는 실행 기록).
