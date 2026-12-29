# agent acceptance 기록

단위·워커 결과의 `agentChecks`에 쓰는 형식이다.

- 항목: `id`·`scenario`·`steps`(1개 이상)·`expected`·`observed`·`evidence`·`status`(`pass|fail|not-run`)·`reason`·`replaces`(대체한 자동 E2E/명령 범위)·`stage`(`unit|integration|post-land`, 기본 integration)·`required`(기본 true)·`owner`·`candidate`·`duplicationReason`.
- `owner`는 검사를 쓸 때 실행할 수 있는 쪽으로 정한다: `unit`(이 단위)·`runner`(ARCH `agent-runner`가 관문에서 실행)·`host`(computer use 세션, 기본)·`human`(사람만). 실행할 쪽이 없는 검사를 host로 두지 않는다.
- pass·fail은 실제 computer use로 관찰한 것만이다. `candidate`는 integration 후보를 관찰했을 때만 그 커밋의 전체 SHA, 아니면 null이다.
- 반영 뒤 CI에서만 보이는 AC는 `post-land`다 — 관문은 기다리지 않고 반영 커밋의 `vibe ci wait` 결과로 닫는다. 그 결과는 실행 기록에 둔다.
- unit-stage AC는 그 단위에서 확인한다. 도구가 없거나 integration-stage면 not-run과 이유·owner를 남겨 태스크 result·호스트에 넘긴다. 관찰 없는 pass, E2E fallback, MCP 격리 해제로 메우지 않는다.
- agent AC가 맡은 자동 E2E/명령 범위는 실행 대상에서 제거·축소한다. 둘 다 돌리는 것은 다른 위험·근거·추가 비용을 적은 승인된 예외뿐이다 — `duplicationReason`만으로는 안 된다. 기존 명시적 의무와 충돌하면 주 검증 방법을 먼저 승인된 계약에 배정한다.
- 최종 완료에는 실제 candidate SHA에 고정된 필수 integration 증거가 필요하다. candidate가 바뀌면 이전 관찰을 새 SHA의 pass로 옮기지 않는다.
- 태스크 자신의 검사 결과는 그 태스크의 result에, 마지막 관문의 검사 결과는 실행 기록에 둔다.
- 대화에는 마지막에 전체 검사 표를 알린다. 사용자는 기준의 누락·잘못된 기대 조건을 검토하며, 에이전트의 수동 QA를 대신하지 않는다.
