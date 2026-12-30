---
gusta-kind: sessions
---
# SESSIONS
> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.

## active
| tag | host | mode | since | at | doing | branch | commit | session |
|---|---|---|---|---|---|---|---|---|
| sklink | srv2304254 | autopilot | 2026-12-30T15:53Z | 2026-12-30T16:15Z | - | gusta-session-start-sklink-8a6526ee | 863672afccbe | 5e66c2bc8f124e9b5fe4db82 |

## inbox
- 261229 decided T805: T801 리뷰의 와이어프레임 임시 선택 연결을 T822에서 할까 → T805에서 한다: 고르는 쪽인 기획 에이전트 세션(T802)이 아직 없어 연결할 호출자가 없다. 대신 T805 완료기준에 그 경로의 확인을 더했다. 없는 선택지를 고르면 기록하지 않고 대화를 이어 간다. 대안: 지금 별도 명령 추가(기획 에이전트는 GUSTA 명령을 쓰지 못해 쓸 곳이 없음)
- 261229 decided ARCH-51: T803 기획 에이전트의 메시지와 소유자의 넘겨받기를 어떻게 처리할까 → (1) 기획 에이전트의 메시지는 기다리지 않고 부른 쪽에만 이유와 함께 거절한다(재시작 직전 포함, 실행 기록에 미전달로 남아 T805가 다시 보낸다). (2) 로비가 넘긴 요청도 소유자의 메시지로 보고 넘겨받는다. (3) 실행 기록을 읽지 못하면 그 프로젝트의 메시지를 모두 이유와 함께 거절한다. 대안: 대기 메시지로 두기, 로비 요청은 넘겨받지 않기, 읽지 못하면 실행이 없다고 보기. 이유: 대기로 두면 넘겨받은 뒤에 전달될 길이 생기고, 읽지 못한 실행은 계속 쓰고 있을 수 있다.
- 261229 decided ARCH-52 ARCH-16 WEB-38: 요청이 정하지 않은 자동 전환의 세부를 어떻게 할까 → (1) 옮겨 간 도구가 스스로 부족해지면 기본 도구에서 다시 고른다. (2) 한도나 정책의 전환 규칙으로 옮길 때는 부족하지 않은 도구, 하루 여유가 큰 도구, 정책 순서로 고른다. (3) 옮겨 간 도구는 서버가 도는 동안만 기억하고, 재시작하거나 자동으로 되돌리면 기본 도구에서 시작한다. (4) orchestrator가 정책 밖의 도구면 정책의 첫 로그인된 도구를 기본으로 쓴다. (5) 5시간 창이 90% 이상인 계정을 뒤로 미루는 순서는 도구를 직접 고른 대화와 터미널·에디터 Chat의 계정에도 쓴다. (6) 모델 묶음의 창은 지금처럼 한도와 전환 규칙에만 쓴다. (7) 30분 읽기는 서버를 켠 지 30분 뒤부터 하고, 다른 읽기가 도는 중이면 건너뛴다. 대안: 기억을 파일에 저장, 정책 밖의 설정도 그대로 사용, 계정 순서는 자동 대화에만 적용. 이유: 부족한 도구에 머물지 않고, 새 저장 상태 없이 같은 계산 하나를 쓴다.
- 261229 decided T826: 모든 계정이 전환 규칙을 넘었을 때 5시간 점유와 여유 순서를 적용할까 → 적용한다(fiveHour를 넘긴 코디네이터 호출에만). 대안: 지금처럼 첫 계정. 이유: ARCH-52의 쓸 계정 규칙과 orchestrator-tool의 계산이 같은 계정을 고른다.
- 261229 decided T834: T832의 웹 빌드 미실행 지적: 단위에서 빌드를 돌릴지, 마감 관문에 맡길지 → 마감 관문에 맡김. 단위 지시가 빌드를 마감으로 미루고, 마감의 npm run check가 vite build를 포함함. 빌드는 아직 실행되지 않음
- 261229 decided T802: run-next이 complete·empty·ask와 반복·형식 오류·사용량 한도에서 실행을 직접 끝낼까, 부른 쪽이 run-finish·run-stop을 부르게 할까 → run-next이 끝낸다. 대안: 결과만 돌려주고 부른 쪽이 끝내기. 이유: 실행 수명 주기를 한 곳에 두면 서버와 /gusta-yammy가 같은 규칙을 따른다. 조정자의 답은 --file로 받고 그 답이 직전 메시지의 전달 확인을 겸한다. 대화는 실행 기록 run.talk에 남긴다.
- 261229 decided T836: T836: 기획 에이전트 세션의 GUSTA 명령 금지를 프롬프트가 아니라 CLI가 강제하게 했다. 세션 환경에 GUSTA_ROLE=planner를 싣고 bin/gusta.mjs가 그 표시가 있으면 모든 명령을 거절한다(대안: Codex 셸 도구 자체를 끄기 — 프로젝트와 Git을 읽지 못하게 되어 버렸다). Codex는 MCP 서버·웹 검색·앱·플러그인·하위 에이전트를 끄고, 끌 수 없는 서버가 남으면 그 도구에서 기획 에이전트를 실행하지 않는다. 모델 목록을 못 읽은 도구는 coordinator 경로 전체(로비·방 포함)에서 자체 설정으로 마지막 순서에 실행된다(ARCH-15).
- 261229 decided T837: T837: Codex 기획 세션의 경계를 무엇으로 둘지 — 환경변수 표시 대신 Codex 샌드박스가 실제로 시작되고 쓰기를 거절하는지 세션 전에 확인하고, 확인되지 않으면 그 도구를 건너뛰도록 정했습니다. 대안은 셸 제거(읽기 불가)였습니다. 샌드박스가 시작되지 않는 호스트(이 서버 포함)에서는 Codex가 기획 에이전트로 쓰이지 않습니다.
- 261229 decided T805: 조정자의 턴이 사용량 한도로 실패하면 다른 허용된 계정이나 도구가 남아 있는 동안 Yammy 실행을 이어 가고, 남지 않으면 한도를 이유로 멈춥니다. 서버가 재시작하면 이 서버에서 시작한 실행만 이어 가고, 명령으로 다른 곳에서 시작한 실행은 건드리지 않습니다.
- 261229 decided T838: L4 record ¦ ARCH-51은 메시지의 작성자를 소유자와 기획 에이전트 둘로만 적고 있어, 서버의 지시를 누구의 것으로 저장할지 정해야 했다 ¦ Yammy 실행의 마지막 요청 지시가 기록과 화면에서 소유자의 말이 아니라 서버의 줄로 보인다 ¦ 질문: 서버 지시의 작성자. 고른 안: server를 새 작성자로 둔다. 다른 안: 기획 에이전트로 저장. 이유: 보낸 쪽이 틀리게 표시되지 않는다. 다음 기획에서 ARCH-51에 한 줄을 더하면 문서와 맞는다
- 261229 decided ARCH-51 ARCH-12 T839: L4 record ¦ 누구의 말로 세는지는 소유자의 규칙(ARCH-51)인데, T838이 규칙에 없던 server 작성자를 먼저 코드에 넣어 문서와 어긋나 있었다 ¦ 서버가 조정자에게 확인 요청문을 청하는 지시 하나만 서버의 말로 저장되고, 소유자의 말로도 기획 에이전트의 말로도 세지 않는다 ¦ 질문: 서버 지시의 작성자를 규칙에 둘까. 고른 안: ARCH-51과 ARCH-12에 server를 셋째 작성자로 적었다(ARCH r87). 쓰는 곳은 그 지시 하나로 한정했다. 다른 안: 기획 에이전트의 말로 저장하도록 코드를 되돌리기. 이유: 보낸 쪽이 틀리게 표시되지 않고 소유자의 말을 보호하는 규칙은 그대로다. T838의 같은 항목도 이 답으로 끝난다
- 261229 suggest ARCH-5: move task check `node --test test/agent-adapter.test.mjs test/chat-progress.test.mjs test/chat-work-folder-secrets.test.mjs test/chat.test.mjs test/chat-yammy.test.mjs test/command-spelling.test.mjs test/conversations.test.mjs test/coordinator-effort.test.mjs test/editor-chat-throttle.test.mjs test/editor-chat.test.mjs test/host-bridges.test.mjs test/host-launch.test.mjs test/host-promote.test.mjs test/host-rights.test.mjs test/host-runtime-rights.test.mjs test/host-tools-service.test.mjs test/host-upgrade.test.mjs test/message-author.test.mjs test/no-hyper-name.test.mjs test/own-model.test.mjs test/planner-turns.test.mjs test/publish-external-allow.test.mjs test/publish-live-hostnames.test.mjs test/publish-live.test.mjs test/surface-boundary.test.mjs test/tui-coordinator.test.mjs test/tui-conversations.test.mjs test/vscode-chat.test.mjs test/web-conversations.test.mjs test/web-conversations-start.test.mjs test/web-kit.test.mjs test/web-lobby.test.mjs test/web-notices.test.mjs test/web-progress.test.mjs test/web-project-channel.test.mjs test/web-rooms.test.mjs test/web-turns-answers.test.mjs test/web-turns-go-on.test.mjs test/web-workspaces.test.mjs test/work-monitor.test.mjs test/yammy-run.test.mjs test/yammy-pick.test.mjs test/context-budget.test.mjs` to the final gate (ARCH batch): it averaged 69s over 3 runs
- 261229 suggest ARCH-5: L3 speed ¦ 검사를 옮기면 ARCH의 검증 단계가 바뀌고, 그것은 기획 변경으로만 할 수 있습니다. ¦ 태스크가 더 빨리 끝나고, 그 검사는 최종 관문에서 한 번 돕니다. ¦ 태스크 검사 `node --test test/agent-adapter.test.mjs test/branch-serve-prune.test.mjs test/branch-serve.test.mjs test/chat-progress.test.mjs test/chat-work-folder-secrets.test.mjs test/command-spelling.test.mjs test/coordinator-effort.test.mjs test/editor-chat-throttle.test.mjs test/editor-chat.test.mjs test/host-bridges.test.mjs test/host-launch.test.mjs test/host-promote.test.mjs test/host-runtime-rights.test.mjs test/no-hyper-name.test.mjs test/own-model.test.mjs test/planner-turns.test.mjs test/process-identity.test.mjs test/prompt-cache.test.mjs test/publish-previews.test.mjs test/surface-boundary.test.mjs test/tui-coordinator.test.mjs test/turn-plan.test.mjs test/vibe-loop-turn.test.mjs test/web-conversations-start.test.mjs test/web-e2e.test.mjs test/web-lobby.test.mjs test/web-rooms.test.mjs test/work-run-turn.test.mjs`를 최종 관문(ARCH batch)으로 옮긴다: 3번 도는 동안 평균 77초 걸렸다
- 261229 suggest ARCH-5: L3 speed ¦ 검사를 옮기면 ARCH의 검증 단계가 바뀌고, 그것은 기획 변경으로만 할 수 있습니다. ¦ 태스크가 더 빨리 끝나고, 그 검사는 최종 관문에서 한 번 돕니다. ¦ 태스크 검사 `node --test test/chat-progress.test.mjs test/tui-coordinator.test.mjs test/editor-chat.test.mjs test/web-turns-go-on.test.mjs test/vibe-loop-turn.test.mjs test/turn-plan.test.mjs test/work-run-turn.test.mjs test/host-launch.test.mjs test/web-rooms.test.mjs test/vibe-yammy.test.mjs test/chat-work-folder-secrets.test.mjs`를 최종 관문(ARCH batch)으로 옮긴다: 2번 도는 동안 평균 96초 걸렸다
- 261229 decided T811: L4 record ¦ 서버 없는 /gusta-yammy에는 기획 에이전트의 임시 선택을 기록할 코드가 없었고, 고칠 파일이 태스크 범위 밖이었습니다. ¦ 서버가 없어도 기획 에이전트가 고른 안이 임시 선택으로 남고, 소유자의 선택과 섞이지 않습니다. ¦ 질문: 임시 선택을 누가 기록할까. 고른 안: run-next --file이 조정자의 답을 받을 때 그 실행의 비교에 옵션이 있는지 확인하고 기록한다(src/yammy-planner.mjs). 대화 id가 없는 터미널에서는 스킬이 GUSTA_CONVERSATION을 정해 붙인다. 다른 안: 스킬이 선택 명령을 부르기. 이유: 태스크가 스킬은 선택 명령을 부르지 않는다고 정했고, 메시지를 받은 뒤에만 기록된다.
- 261229 decided T865: L3 quality ¦ 서버 없는 /gusta-yammy 대화에서 마지막 제안이 채팅에 보이는 모습은 아직 아무도 관찰하지 않았고, 이 확인 없이 마감할지는 소유자가 바꿀 수 있습니다. ¦ 승인하면 확인되지 않은 채로 마감이 진행되고, 관찰은 T865-AC1로 남아 새 터미널 세션에서 언제든 할 수 있습니다. ¦ 질문은 이 관찰을 마감의 필수 조건으로 둘지입니다. 고른 안은 필수가 아닌 검사로 호스트에 넘기는 것입니다. 다른 안은 필수로 두고 관찰할 때까지 마감을 멈추는 것입니다. 이유: 단위 세션은 다른 에이전트 세션을 띄울 수 없고, 알려진 결함이 없으며, ARCH-5는 alpha에서 가능성이 높고 심각한 결함만 통합을 막게 합니다.
- 261229 decided T847: L3 quality ¦ 작업 묶음의 마지막 리뷰 지적을 고칠지 정해야 했습니다. ¦ 드문 경우의 한계로 남기고 지금 동작을 유지합니다. ¦ 원격에 연결되지 않는 동안 배정만 되고 아직 시작하지 않은 태스크는, 다른 기기가 같은 파일을 고치고 있어도 시작할 수 있습니다. 세 조건이 겹쳐야 하고 ARCH-53은 기록을 읽지 못하는 묶음이 계속 일하게 합니다. 대안: 연결이 돌아온 뒤 한 번 더 확인하고 대기시키기.
- 261229 decided T846: L3 quality ¦ 구현 실행의 마지막 리뷰 지적 두 건 가운데 무엇을 고칠지 정해야 했습니다. ¦ 마감을 막을 수 있는 문제만 고치고, 멈춘 이유의 이름이 달라지는 드문 경우는 그대로 둡니다. ¦ 반영할 브랜치를 정하지 않은 프로젝트에서 다른 세션을 기다리다 끝난 실행이 held-by-others 대신 integration-waiting으로 표시될 수 있습니다. 소유자가 대화에서 고른 안입니다. 대안: 두 지적을 모두 고치기.
- 261229 decided T869: L4 record ¦ 고를 것은 없습니다. 태스크를 다른 도구나 모델로 옮겼다는 기록입니다. ¦ 새 도구나 모델로 태스크를 이어 갑니다. ¦ T869 배정을 claude[claude2]/opus@high에서 agy/gemini-4-neon@high(으)로 바꿨다: 앞 배정의 마지막 단위가 커밋도 새로 체크한 acceptance도 없이 끝내지 못했다 (대안: 같은 배정으로 다시)
- 261229 decided T872: L3 quality ¦ 사용량이 적은 계정을 빼는 규칙과 일에 맞는 모델 등급을 지키는 규칙이 부딪칠 때 무엇이 먼저인지 문서에 없었습니다. ¦ 리뷰와 복구 작업은 남은 사용량이 적어도 필요한 등급의 모델이 맡고, 나머지 작업은 여유가 있는 도구의 가장 가까운 모델로 넘어갑니다. ¦ 질문: 하루 여유가 최소보다 적은 계정만 필요한 등급의 모델을 가질 때 누가 맡는가. 선택: 리뷰어와 회복 단위는 등급이 먼저이고, 그 밖의 역할은 계정을 뺀 뒤 가장 가까운 등급이 돈다. 빈손으로 끝난 뒤에는 다른 도구가 같은 도구의 높은 에포트보다 먼저다. 대안: 모든 역할에서 등급을 먼저 지키거나, 모든 역할에서 여유를 먼저 본다. 이유: ARCH-15는 작은 등급의 리뷰를 막고, ARCH-52는 여유 없는 계정을 먼저 뺀다.
- 261229 decided T873: L3 upkeep ¦ 비교의 첫 세션이 점수로 조합을 정하려면 공용 배정 함수(sessionRoute)를 고쳐야 했는데, 그 파일은 T873의 touches에 없고 뒤 태스크 T877의 것이었다. ¦ 비교와 loop가 같은 점수 규칙으로 도구를 고른다. T877은 이미 들어간 부분 위에서 탐색과 작업 묶음만 이어 붙인다. ¦ T873의 touches에 src/work-providers.mjs, src/vibe.mjs, src/repair-task.mjs, src/agent-adapter.mjs와 새 파일 src/route-score.mjs를 더했다. 대안: T877을 먼저 하기, 비교에 따로 배정 함수를 만들기. 이유: T877이 T873에 기대므로 순서를 바꿀 수 없고, 배정 함수가 둘이면 규칙이 갈라진다.
- 261230 suggest ARCH-52: L4 record ¦ 일의 종류와 점수 안내 중 T876의 범위 밖에 남은 곳이 있습니다. ¦ 승인하면 모든 안내가 점수로 도구를 고른다고 같게 말하고, 비교를 맡길 때도 일의 종류를 정합니다. ¦ docs/autopilot.md와 docs/parallel-work.md는 아직 태스크 run:의 도구를 그대로 쓰고 run:이 없으면 정책의 첫 도구를 쓴다고 적습니다. skills/gusta-sketch/references/prototype.md는 --kind를 안내하지 않아 코드 방식의 비교도 screen으로 점수를 매깁니다. 선택: 세 파일을 고치는 태스크를 만든다. 대안: 그대로 둔다.
- 261230 suggest ARCH-52: L4 record ¦ T883의 범위 밖에 옛 배정 규칙을 말하는 안내가 남아 있습니다. ¦ 승인하면 남은 안내도 점수로 도구를 고른다고 같게 말합니다. ¦ docs/workflow.md의 태스크 안내는 아직 `run:`대로 배정하고 agents가 미정이면 loop가 `needs-init`으로 멈춘다고 적습니다. docs/design-notes.md의 맡김 실행과 조정자 대화 절에도 `run:`이 도구를 정한다는 문장이 있습니다. 선택: 두 문서를 고치는 태스크를 만든다. 대안: 그대로 둔다.
- 261230 decided ARCH-52: L3 quality ¦ plan·write가 한 계열 위의 모델도 견주게 하면서 스펙이 정하지 않은 세부를 정했습니다. 어떤 모델이 도는지가 달라집니다. ¦ --provider로 도구만 고정한 기획·글 작업도 그 도구의 한 계열 위 모델을 점수로 견줍니다. 모델 없이 도구만 선호하면 두 계열 모두 1.1배를 받습니다. ¦ 질문: 도구만 이름을 적었을 때 계열도 고정할까. 선택: 모델을 적었을 때만 고정한다. 핀이나 선호가 있으면 결과의 source는 그 이름을 유지한다. 대안: 도구만 적어도 필요한 계열에 고정. 이유: ARCH-52는 이름을 적은 모델만 예외로 둔다.
- 261230 decided T891: L3 quality ¦ T889 리뷰의 마지막 지적을 고칠지 정해야 했습니다. ¦ 드문 구성의 한계로 남기고 지금 동작을 유지합니다. ¦ 로비와 작업방이 다른 사용자로 도는 서버에서 Claude와 Codex의 설치 여부를 로비 쪽 사용자로만 확인한다. 로비 쪽에만 있으면 작업방이 자동으로 설치하고, 작업방 쪽에만 있으면 자동 선택에서 빠진다. 소유자가 대화에서 고른 안이다. 대안: 작업방 사용자의 설치 상태도 확인하기.
- 261230 suggest ARCH-52: L3 quality ¦ 남은 사용량이 거의 없을 때 쓰던 도구를 지킬지는 점수 규칙(ARCH-52)을 바꾸는 일입니다. ¦ 모든 도구의 사용량이 거의 바닥나도 대화가 도구 사이를 오가지 않고 쓰던 도구를 이어 씁니다. ¦ T874 리뷰(claude/opus)의 P2. 모든 계정이 점수에서 빠지면 하루 여유만으로 순서를 정해 유지 가점(1.1)이 빠진다. 점수 함수만 실행한 결과 두 도구가 메시지마다 번갈아 뽑혔다. 추천: 마지막 순서에도 유지 가점을 곱한다. 대안: 그대로 둔다.
- 261230 decided T897: L3 quality ¦ 리뷰 판정이 없는 마감 수리를 어떻게 둘지 정해야 했습니다. 기다리면 다른 세션이 마감 관문에 막힙니다. ¦ 판정 없는 수리는 반영되지 않고 마감이 끝나 관문이 비며, 다음 실행이 먼저 리뷰한 뒤 다시 마감합니다. ¦ 질문: 리뷰가 보류한 마감 수리를 어떻게 처리하나. 선택: 마감을 반영 없이 끝낸다(unreviewed). 대안: 관문을 마감 시각까지 쥐고 기다리거나 마감 창에서도 리뷰를 돌린다. 이유: 마감 창에는 리뷰할 시간이 없고 다른 세션이 그 관문을 기다린다.
- 261230 suggest ARCH-55: L3 quality ¦ 리뷰를 켠 실행에서 리뷰를 건너뛴 태스크가 합쳐질 수 있어, 고칠지 정해야 한다. ¦ 승인하면 태스크를 닫은 직후 시간 상한으로 끊긴 단위의 작업도 다음 태스크보다 먼저 마감 판정과 리뷰를 받는다. ¦ 단위가 태스크를 닫고 커밋한 뒤 결과를 돌려주기 전에 시간 상한에 걸리면, 호스트가 그 마감을 판정하지 않고 다음 태스크로 넘어간다. 가짜 단위로 재현했다. 추천: 종료 신호로 끊긴 단위에 쓰는 settleCut을 결과 없이 끝난 단위에도 적용한다. 대안: 드문 경우로 보고 그대로 둔다.
- 261230 suggest ARCH-5: L3 speed ¦ 검사를 옮기면 ARCH의 검증 단계가 바뀌고, 그것은 기획 변경으로만 할 수 있습니다. ¦ 태스크가 더 빨리 끝나고, 그 검사는 최종 관문에서 한 번 돕니다. ¦ 태스크 검사 `env -u GUSTA_VIBE_UNIT -u GUSTA_CHAT_TASK -u GUSTA_GLOBAL_SETTINGS node --test test/context-budget.test.mjs test/inbox-answer.test.mjs test/inbox-level.test.mjs test/integration-acceptance.test.mjs test/integration-branch.test.mjs test/integration-closing.test.mjs test/integration-flow.test.mjs test/integration-gate.test.mjs test/loop-secret-guard.test.mjs test/skill-rules.test.mjs test/surface-boundary.test.mjs test/vibe-loop-continuation.test.mjs test/vibe-loop-control.test.mjs test/vibe-loop-coord.test.mjs test/vibe-loop-gate-repair.test.mjs test/vibe-loop-holds.test.mjs test/vibe-loop-host.test.mjs test/vibe-loop-landing.test.mjs test/vibe-loop-limits.test.mjs test/vibe-loop-ownership.test.mjs test/vibe-loop-phase.test.mjs test/vibe-loop-recovery.test.mjs test/vibe-loop-reliability.test.mjs test/vibe-loop-remote.test.mjs test/vibe-loop-review-meddle.test.mjs test/vibe-loop-review-parts.test.mjs test/vibe-loop-review-route.test.mjs test/vibe-loop-review.test.mjs test/vibe-loop-route.test.mjs test/vibe-loop-task-check-holds.test.mjs test/vibe-loop-task-check-older.test.mjs test/vibe-loop-task-check-publish.test.mjs test/vibe-loop-task-check-records.test.mjs test/vibe-loop-task-checks.test.mjs test/vibe-loop-turn.test.mjs test/vibe-loop-verification.test.mjs test/vibe-loop.test.mjs`를 최종 관문(ARCH batch)으로 옮긴다: 2번 도는 동안 평균 274초 걸렸다
- 261230 suggest T903 WEB-2 WEB-17: L4 record ¦ spec/ssot/WEB.md의 WEB constraints와 CLAUDE.md:42에 로비가 프로젝트 파일을 읽지 않고 넘기기만 한다는 이전 문구가 남아 있으나 T903 touches 밖입니다. ¦ WEB constraints와 CLAUDE.md의 gusta-lobby 역할 설명도 로비가 프로젝트 사용자로 파일을 읽어 질문에 답하고 변경만 방에 넘긴다는 WEB-2·WEB-17과 일치합니다. ¦ spec/ssot/WEB.md WEB constraints의 never reads 문구와 CLAUDE.md:42의 역할 한 줄을 WEB-2·WEB-17(r106)에 맞게 갱신합니다.
- 261230 decided T913: L3 quality ¦ T913이 프로젝트당 실행을 하나로 줄이자 T914 범위의 서버 테스트 3개가 깨졌고, 그대로 두면 T914 전까지 통합 브랜치가 빨간 상태가 된다 ¦ 승인하면 통합 브랜치의 서버 테스트는 통과 상태를 지키고, 이전 버전 파일에 남은 실행 둘의 서버 동작은 재시작 뒤 이어 가기만 테스트로 남는다 ¦ 질문: T913 범위 밖인 test/web-yammy.test.mjs를 지금 고칠까. 고른 안: 두 실행을 새로 시작하던 테스트 둘을 한 실행 거절 테스트와 이전 버전 파일의 재시작 테스트로 바꾸고, 거절 이유 focus를 working으로 고쳤다. 빠진 시나리오(두 실행 중 하나의 멈춤·넘겨받기·방 잠금)는 T914가 그 파일을 고칠 때 볼 수 있다. 대안: 깨진 채 T914에 맡기기. src/web-yammy.mjs는 고치지 않아, T914 전까지 서버의 working 거절 문구는 실행 두 개라고 말한다
- 261230 suggest T919: L2 experience ¦ 외부 세션 화면은 스케치를 못 연 이유를 받지 못해, T921 뒤에는 계속 여는 중으로 보입니다 ¦ 외부 세션의 Sketch 뷰에도 못 연 이유가 보입니다 ¦ src/publish-external-allow.mjs의 roomExhibits 주제 필드 목록에 unserved를 더합니다(WEB-6, WEB-32). T919·T921의 touches 밖이라 남깁니다.
- 261230 suggest T919: L2 experience ¦ 서버가 연 스케치는 프로젝트 폴더에서 서빙합니다. 작업 폴더의 세션이 같은 스케치를 serve하면 거절되고, 저장본이 폴더에 아직 없으면 그림 대신 이유가 보입니다 ¦ 세션이 다시 그릴 때 거절 없이 이어받고, 다른 곳에서 저장한 스케치도 바로 열립니다 ¦ 거절 때는 vibe sketch stop <slug> 뒤 다시 serve하면 됩니다. 대안: 서버가 연 기록은 세션의 serve가 교체하게 하고(src/vibe-sketch.mjs), 폴더에 없으면 기획 브랜치에서 와이어프레임을 읽습니다(src/choice-catalog.mjs). 둘 다 T919 touches 밖입니다.

## requests
- 261230 approve 31c6709c: - 261229 suggest ARCH-51: L2 experience ¦ 터미널 대화는 응답이 도는 동안 글을 받지 않고, /gusta-yammy 응답은 도중 입력을 읽지 않아 ARCH-13·ARCH-51의 규칙과 다릅니다. ¦ 승인하면 터미널 대화에서도 실행 중에 글을 써서 넘겨받고, Yammy 응답이 도는 중에 보낸 글을 바로 읽습니다. ¦ T866에서 코드로 확인했고 실제 실행은 하지 않았습니다. VS Code 대화는 보내는 즉시 넘겨받습니다(test/chat.test.mjs). 6ca8dc22의 "대화 id가 달라 넘겨받지 못한다"는 코드와 다릅니다: 채팅의 대화 id가 GUSTA_CONVERSATION으로 전달됩니다(src/tui-coordinator.mjs). 남은 곳은 src/tui.mjs의 입력과 askYammy의 도중 입력입니다. 안내는 지금 동작대로 고쳤습니다. 대안: 안내만 두기.

## reserved
| tag | at | lanes | tasks |
|---|---|---|---|
| sklink | 2026-12-30T15:53Z | - | T919 T920 T921 T922 |

## unlanded
| id | tag | branch | commit | at |
|---|---|---|---|---|
| T919 | sklink | gusta-session-start-sklink-8a6526ee | dc24eeabc09f | 2026-12-30T15:59Z |
| T920 | sklink | gusta-session-start-sklink-8a6526ee | 5ebf5e82b374 | 2026-12-30T16:06Z |
| T921 | sklink | gusta-session-start-sklink-8a6526ee | 8543b5e42dd5 | 2026-12-30T16:11Z |
| T922 | sklink | gusta-session-start-sklink-8a6526ee | 863672afccbe | 2026-12-30T16:15Z |

## log
- 261230 T922 done
- 261230 T921 done
- 261230 T920 done
- 261230 T919 done
- 261230 gusta-update-ssot WEB r111, gusta-create-task T919 T920 T921 T922
- 261230 ideation project-family converted
- 261230 sketch project-family start
- 261230 ended the reservation of yamseq at 2026-12-30T14:55Z
- 261230 T917 done
- 261230 T916 done
- 261230 T915 done
- 261230 T914 done
- 261230 T913 done
- 261230 T693 done
- 261230 inbox approve: decided T853 ARCH-8 선택: 끊긴 턴의 진행 폴더를 지우지 않고 이어진 턴이 그대로 넘겨받는다(이름에 대화 ID를 넣고 소유자·권한을 확인). 이미 도는 loop를 바꾸지 않아도 되기 때문이다. 대안: 대화별 기록을 따로 두고 읽기 — 도는 명령이 두 번째 위치를 알아야 해서 고르지 않았다. 영향: 소유자가 Stop
- 261230 inbox reject: suggest ARCH-8 이번 태스크는 재시작 뒤 이어진 턴만 다룬다. 보통의 다음 턴은 새 폴더로 시작하므로 앞 턴의 loop 진행이 보이지 않는다. 하려면 ARCH-8의 '진행은 한 턴의 것' 규칙을 바꾸고, 지난 계획과 도는 작업을 나누고, 폴더를 지우는 시점을 새로 정해야 한다. 추천: 이번 수정을 써 본 뒤 따로 기획한다
- 261230 inbox approve: decided ARCH-11 T862 질문은 버튼이 코드를 가리지 않게 하는 방법과 성공·실패 표시다. 고른 안은 오른쪽에 버튼 폭만큼 자리를 비우고, "복사됨"만 잠깐 코드 위에 겹치게 한 것이다. 실패하면 버튼은 그대로이고 따로 알리지 않는다. 다른 안은 코드 위에 버튼 줄을 따로 두기(블록마다 높아진다), 버튼을 코드 위에
- 261230 inbox reject: suggest ARCH-51 T814에서 코드로 확인: Yammy 턴은 도중 입력을 받지 않고(src/tui-coordinator.mjs), 스킬이 정한 GUSTA_CONVERSATION이 채팅의 대화 id와 달라 메시지 도착만으로는 실행을 넘겨받지 못합니다. 실제 실행으로 재현하지는 않았습니다. 안내에는 응답을 먼저 중단하고 쓰라
- 261230 inbox approve: decided ARCH-52 질문: 쓰던 도구를 어디에 기억하고 언제 지울까. 선택: (1) 대화별 도구를 서버의 conversation-tools.json에 저장한다. (2) 도구나 자동을 새로 고르면 지운다. (3) 점수가 같으면 쓰던 도구를 유지한다. (4) 방은 새 메시지마다 쓰던 도구의 로그인을 확인한다. (5) 모델을
- 261230 sketch yammy-one-after-another converted: ARCH@103 WEB@110, T913 to T917
