---
gusta-kind: releases
---
# RELEASES

## waiting
- T611 와이어프레임이 없는 기획은 더 이상 선택 목록에 아이디어를 선택지로 올리지 않고, 기획에서 이미 정해진 Sketch와 Showcase는 다시 묻지 않고 지난 선택으로만 보여 줍니다.
- T612 비교에서 변형을 남기거나(keep) 비교를 지우면(stop --remove) 그 선택이 바로 기록되어, 고른 뒤에도 쇼케이스가 선택을 기다리는 일이 없고 지난 선택 목록에서 볼 수 있습니다
- T617 역할별 에포트 설정 agents-efforts가 생겼습니다(예: reviewer:high,coordinator:medium). 값은 저장되며, 세션에 실제로 적용되는 것은 뒤따르는 변경부터입니다.
- T618 vibe loop의 --effort가 리뷰어에도 적용되고, --reviewer-effort로 리뷰어만 따로 정할 수 있으며, 옵션이 없으면 agents-efforts 설정의 worker·reviewer 값을 따릅니다.
- T619 work run에 --reviewer-effort가 생겨 리뷰어만 다른 에포트로 돌릴 수 있고, 옵션이 없으면 work 워커·리뷰어·탐색·비교 세션이 설정 agents-efforts의 역할별 에포트로 돈다.
- T620 설정 agents-efforts의 coordinator 값이 로비, 방과 에디터·터미널의 Chat, 터미널 조정자에 적용된다. 로비는 전역 설정을, 나머지는 프로젝트 설정을 읽고 다음 턴부터 그 에포트로 답한다.
- T621 연결이 끊긴 채 keep하거나, 다른 기기에서 이미 keep한 비교를 stop --remove로 정리하거나, 올리지 못한 run이 있는 채 keep해도 고른 선택이 그대로 남고 비교가 다시 대기 목록에 뜨지 않습니다.
- T622 도구를 고정해 실행할 때(--provider) agents-efforts에 정한 역할 에포트를 그 도구의 어느 모델도 받지 않으면, 실행이 실패하는 대신 경고와 함께 에포트 없이 돕니다.
- T626 조정자 에포트: 방은 모델 목록을 프로젝트 폴더 밖에서 읽고, 터미널의 Claude 조정자는 기존 CLAUDE_CODE_EFFORT_LEVEL 대신 설정한 에포트로 시작하며, 터미널 대화는 에포트가 빠질 때 경고를 보여 줍니다.
- T627 설정 화면에서 역할별 노력 수준(agents-efforts) 설정이 이름과 설명과 함께 보인다.

## 0.27.3 | 261227
- -
