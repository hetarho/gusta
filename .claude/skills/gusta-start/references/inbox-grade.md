# inbox 등급 매기기 요청

소유자가 저장된 줄의 등급을 매겨 달라고 했을 때만 한다. 시작 대화가 직접 한다.

## 순서
1. `vibe inbox list --level none --json`으로 단계 없는 줄과 id를 읽는다. 요청이 범위를 좁혔으면 `--kind`·`--ref`로 좁힌다.
2. 줄마다 `{"id":"…","about":"…","why":"…","result":"…","detail":"…"}` 한 줄을 세션 임시 폴더의 파일 하나에 쓴다.
3. 파일이 다 차면 `vibe inbox rewrite --file <path>`를 한 번만 호출한다.
4. 보고한다.

## 등급 판단
- about은 줄이 다루는 것이다: direction|cost|deletion|privacy|security|experience|quality|speed|upkeep|record. level은 넣지 않는다.
- why는 소유자가 골라야 하는 이유 한 문장, result는 승인하면 제품이 어떻게 되는지 한 문장이다. 둘 다 cfg.lang으로 200자까지 쓴다.
- detail에는 옛 본문을 모두 남긴다. 질문·선택·대안·이유를 줄이거나 바꾸지 않는다.
- 줄 끝의 ` — until@<host>:` 절은 detail에서 뺀다. rewrite가 저장된 절을 그대로 둔다.
- `task-check@`·`merge-hold@`·`review-findings@`로 시작하는 표식은 병합 보류를 판별하는 리터럴이다. detail에 그대로 둔다.
- 단계가 있는 줄은 파일에 넣지 않는다.
- 등급 매기기는 확인이 아니다. 어떤 줄도 resolve하지 않고 결정을 바꾸지 않는다.

## 보고
cfg.lang으로 결과 `replaced`의 수와 `skipped`의 id·reason을 말한다.
