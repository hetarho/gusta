# 요청 실행 — `/gusta start <요청>`

규칙·동작 변경 요청이면 시작 대화가 읽고, 3절은 그 요청을 기획하는 첫 loop 단위가 따른다. 묻지 않는다.

## 1. 판별
- 요청 실행: 규칙·동작·화면·데이터 계약을 새로 만들거나 바꾸는 요청("<동작>을 이렇게 바꿔줘", "<기능> 추가해줘"). 같이 준 태스크 ID는 요청 범위에 적고 시간 한도도 적용한다.
- 사용자와 대화 중이면 gusta 1절이 gusta-sketch로 넘기는 화면 변경 요청만 그 스케치를 고른 뒤에 맡긴다.
- gusta 1절의 스케치 예외에 드는 요청은 스케치 없이 그대로 맡긴다.
- 아니다: 경량 경로 조건을 모두 만족하는 작은 수정(2절 경량 경로), inbox 정리·이어가기 보존(2절 표).
- spec/이 없거나 ARCH에 검증 명령이 없으면 실행하지 않고 "/gusta sketch로 아키텍처부터 정하세요"로 끝낸다 — 스택·구조는 사람이 고른다. route design이면 1절 안내로 끝내고, repair면 loop가 수리 단위부터 돌린다.

## 2. 보여 주고 맡기기
1절 실행 정보에 요청 해석을 더해 한 번 보여 주고 기다리지 않는다: 바꿀 도메인·결정(새 도메인이면 그 이름), 요청문이 정하지 않아 추천안으로 채울 공백, 주차할 민감 정책, 이번 범위 밖의 실행 가능한 기존 태스크 수(실행하지 않는다). 해석은 `vibe status`·`vibe brief --summary` 수준에서 끝내고, 기획 스킬·코드는 이 대화에서 읽지 않는다. 사용자가 끼어들어 고치면 그 말을 요청에 합친다.
요청 원문과 해석·공백을 세션 임시 파일에 쓴다. `vibe loop --tag <tag> --request-file <path> --json`에 `--dry-run`을 붙여 실행 정보를 받는다. 시작은 SKILL.md 2절에서 한 번만 한다. 첫 단위가 3절을 하고 남은 요청 태스크와 그 dep만 실행한다(`--tasks`와 함께 쓰지 않는다). 태스크 목록은 `request-planned` 이벤트로 받아 진행 보고에 알린다. 작업 묶음 조건이면 `--max-units 1`로 기획 단위만 돌린 뒤 만든 태스크로 [조정자 절차](coordinator.md)를 시작한다.
`요청 기획`은 대기 요청 전부가 요청 원문이다(승인한 suggest·parked 포함). `vibe inbox requests`의 `text`로 dry-run하고, 통과하면 실행 직전에 `vibe inbox requests --take`를 돌려 요청 파일의 원문을 그 `text`로 바꾼다.

## 3. 요청 단위
- `vibe plan-sync` 후 `vibe status --section summary`와 `vibe brief`로 범위를 정한다. 요청문이 직접 정한 것은 사용자 결정이다. 그대로 SSOT에 쓰고 inbox에 남기지 않는다. 가져온 답은 인용한 항목에만 적용한다.
- 요청문이 정하지 않은 공백만 추천안과 inbox `decided`로 채운다. 화면처럼 갈리는 선택도 추천안 하나로 가고 대안을 decided에 남긴다.
- 과금·데이터 삭제·개인정보·보안 정책의 공백은 `[?]`로 두고 그 공백에 걸린 태스크만 parked로 남긴다. 요청 밖의 큰 변화(결과 의미·공개 계약·검증 범위)도 주차한다.
- `vibe plan-apply --schema`를 보고 결정·태스크를 JSON으로 정해 `vibe plan-apply --commit --file <파일> --tag <tag>` 후 `vibe plan-push`. 새 도메인은 gusta-create-ssot, 표기가 모호할 때만 gusta-update-ssot·gusta-create-task를 참고한다.
- 새 태스크 하나가 실행 가능하고 도구·모델이 맞으면 빈틈 읽기 없이 `vibe task start T### --tag <tag>`로 선점하고 구현한다. `vibe check --tier task`로 영향 검사를 하고 완료기준·result를 채워 `vibe task done T### --tag <tag>` 후 커밋한다. 그 밖에는 기획만 마친다.

## 4. 구현과 마감
- 범위 = 이 요청으로 만들거나 고친 태스크 + 그 태스크가 dep으로 기다리는 미완료 태스크(loop가 기획 단위 뒤 정한다). 다른 기존 태스크는 하지 않는다.
- 실행은 일반 맡김과 같다: 커밋·검증·반영은 SKILL.md 4절, 마감은 5절. 관문은 마지막 한 번이다([최종 검증](verification.md)).
- 끝 요약은 SKILL.md 5절대로 하고 남은 기존 태스크를 적는다. 결정을 바꾸려면 /gusta sketch.
