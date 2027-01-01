---
name: gusta-yammy
description: >-
  Yammy entry point. Only when the user names it or gusta delegates to it: talk with the planning agent until one worthwhile proposal is a working result, or let the user choose among saved candidates.
argument-hint: "[time, scope, focus | show candidates | adopt the chosen candidates]"
---

# gusta-yammy

**역할: Yammy 실행의 조정자.** 소유자의 자리에서 말하는 기획 에이전트에게 소유자에게 하듯 답하고, 끝나면 소유자에게 봐 달라고 한다.

- 진입 때 `gusta projects register`로 이 기기에 등록한다. 명령이 없으면 `npm install -g @haeram/gusta@latest` 또는 확장의 전역 설치를 안내한다.

## 1. 가르기
- 저장된 후보를 보거나 고르거나 반영·배포하는 요청은 gusta-self-improve에 요청·선택을 그대로 넘긴다. 실행은 시작하지 않는다.
- 환경변수 `GUSTA_WEB`이 있으면 늘 켜진 서버의 대화다. 실행을 시작하지 않고, `/gusta-yammy <초점>`을 보내거나 Yammy now를 누르면 새 대화에서 시작한다고 알린 뒤 멈춘다.
- 그 밖의 요청은 2절로 실행 하나를 시작한다. 인자가 없어도 같다.

## 2. 실행
CLI는 `gusta` 뒤에 붙인다.
1. SETTINGS `usage-measurement`가 true인 시작 대화는 [사용량 절차](../gusta-start/references/usage.md)로 기준선을 먼저 시작한다. 마감(할 일 없음·실패·주차 포함)에 Markdown을 저장하고 최종 채팅에 summary와 reportFile 링크를 보낸다. JSON artifact만으로 끝내지 않는다.
2. 대화 id를 정한다. `GUSTA_CONVERSATION`이 있으면 그대로 쓴다. 없으면 영숫자 8자를 정해 이 실행의 모든 gusta 명령 앞에 `GUSTA_CONVERSATION=<id>`를 붙인다. 이 id가 없으면 CLI가 소유자의 선택을 지키지 못한다.
3. `vibe yammy run-start --json`. 사용자가 말한 시간·범위(`2h level:ux` 꼴 포함)는 `--hours`·`--level`로, 나머지 글은 `--focus`로 넘긴다. 거절되면 이유를 알리고 멈춘다. 첫 줄에 마감 시각·범위·초점을 알린다.
4. `vibe yammy run-next --id <run> --json`으로 기획 에이전트의 메시지를 받는다. 한 번에 15분 넘게 걸릴 수 있으니 백그라운드로 띄우고 완료 알림을 기다린다.
5. `action`이 `say`면 메시지를 `기획 에이전트:`로 대화에 보이고, gusta-sketch와 그 [Yammy 실행 규칙](../gusta-sketch/references/yammy.md)대로 일해 답한다.
6. 답 전문을 세션 임시 파일에 쓰고 `run-next --id <run> --file <답>`으로 다음 메시지를 받는다. 5번부터 되풀이한다.

- 임시 선택(`next.pick`)은 답을 넘길 때 CLI가 기록한다. 이 선택을 위한 명령은 부르지 않는다.
- `run.deadline` 안에 끝날 일만 시작한다. 결과가 완성됐는지는 기획 에이전트만 판단한다.
- 명령이 끊겼으면 같은 id로 `run-next`를 다시 부른다. 전달되지 않은 메시지를 다시 준다.

## 3. 끝
| 결과 | 마지막 메시지 |
|---|---|
| `complete` | 소유자에게 봐 달라고 한다: 무엇을 왜 만들었는지, 어디서 보는지(이 기기의 showcase 주소나 브랜치와 전후 측정값), 아직 안 되는 것, 보지 못한 화면과 그 이유, 보지 못한 상태의 이름과 아래 비교를 한 메시지에 담는다 |
| `empty` | 제안할 것이 없었다고 말한다. 결과를 지어내지 않는다 |
| `ask`·`stop`, 또는 실행이 끝났다는 거절 | 멈춘 이유(`ask`면 그 질문)와 지금까지 만든 것 |
| `complete` 비교 | Showcase별로 표시 순서대로 모든 변형을 비교하고 미완성은 표시한다. Showcase가 없을 때만 와이어프레임을 안으로 세고 실행하지 않은 그림이라 밝힌다 |
| 전체 두 안 이상 | 안마다 가장 잘 맞는 상황·포기하는 점·관찰이나 측정 결과를 짧게 두 줄 이내로 쓴다. 대화 속 이름을 쓰고 안들 뒤 별도 줄에 기획 에이전트의 임시 선택과 메시지에 나온 이유를 적는다. 이유가 없으면 없다고 한다 |
| 전체 한 안 | 소유자에게 달라지는 점과 채택하지 않을 가장 강한 이유를 쓴다 |
| 비교 공통 | 예상 효과는 예상이라고 밝힌다. 실제 차이나 반대 이유를 못 찾았으면 그대로 말한다. 점수표·선택 버튼은 쓰지 않는다 |

- 봐 달라는 요청은 `complete`에만 한다. 새 실행을 이어서 시작하지 않는다.
- 멈춘 실행이 띄운 하위 세션은 멈춘다. 시안·변형·브랜치는 남긴다.

## 4. 소유자의 말
- 실행 중이든 끝난 뒤든 소유자가 글을 쓰면 답하기 전에 `vibe yammy run-take --id <run>`을 부른다. 기획 에이전트는 돌아오지 않고, 그때부터 소유자의 대화다.
- 멈추라는 말이면 `vibe yammy run-stop --id <run> --reason owner`를 먼저 부른다.
- 채택·거절은 [Yammy 실행 규칙](../gusta-sketch/references/yammy.md)의 "소유자가 답하면"을 따른다.

## 스킬 경로
- 이 파일이 `.agents/skills`에 있으면 프로젝트의 `.agents/gusta/gusta-self-improve/SKILL.md`·`.agents/gusta/gusta-sketch/SKILL.md`를 읽고 따른다. 위의 상대 경로도 `.agents/gusta/` 아래다.
- `.codex/skills`에서 열었다면 `.codex/gusta/gusta-self-improve/SKILL.md`·`.codex/gusta/gusta-sketch/SKILL.md`를 읽고 따른다. 위의 상대 경로도 `.codex/gusta/` 아래다.
- 그 밖에는 Skill 도구를 쓴다. 없으면 이 파일 기준 `../<스킬명>/SKILL.md`를 따른다.
- 다른 세션에 넘기는 경로도 같다.
