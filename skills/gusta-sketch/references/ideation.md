# 단계 기록

gusta-sketch는 단계를 마칠 때만 ideation 문서(`spec/ideation/<slug>.md`)에 그 단계의 결과를 쓴다. 다른 기기·세션은 이 문서로 마친 단계 다음부터 이어 간다. 정한 것은 4단계에서 SSOT·태스크로 가고, 이 문서는 단계 결과와 미룬 구상("이 부분은 나중에 다시 고민하자")·남은 질문을 담는다.

- 같은 주제의 open/ready 문서가 있으면 이어 쓴다. 없으면 [템플릿](../assets/ideation.md)을 `spec/ideation/<slug>.md`로 복사해 채운다(slug는 활성·done 양쪽에 중복 금지). STATE에 `## ideation`(`| id | st |`)이 없으면 `## ssot` 바로 앞에 추가하고 행 `<slug> | open@YYMMDD`를 둔다.
- 인용줄 `stage:`는 마지막으로 마친 단계다. 아직 안 했거나 건너뛴 단계의 절은 `- -`로 둔다.
- 1단계: vision에 문제·핵심 가치, explored에 논의한 방향을 [o] 채택·[x] 폐기(이유 필수 — 같은 논의를 반복하지 않게)·[?] 미정으로, shape에 흐름·v1 경계, domains에 SSOT 후보, 미정 질문은 open에 쓴다. 대화는 커밋되지 않으니 다시 볼 핵심(요구사항 원문·흐름)을 말로 남긴다.
- 2단계: views에 [o] 남긴 안 → 파일, [x] 버린 안 ← 이유. 남긴 안 파일은 `spec/ideation/<slug>/`에 함께 커밋한다.
- 3단계: prototype에 [o] 고른 변형 → 참고 브랜치, [x] 나머지 ← 이유.
- 기록 형식은 `vibe format --section ideation` 발췌를 따른다. ideation 문서·`spec/ideation/<slug>/`·STATE만 기획 커밋하고 `vibe plan-push`한다. 실패하면 다른 기기에서 이어 갈 수 없다고 보고한다.
