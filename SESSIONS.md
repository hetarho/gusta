---
gusta-kind: sessions
---
# SESSIONS
> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.

## active
| tag | host | mode | since | at | doing | branch | commit | session |
|---|---|---|---|---|---|---|---|---|
| chat1222 | hq-dev1-pve2-vm2 | autopilot | 2026-12-22T10:39Z | 2026-12-22T10:49Z | - | gusta-session-start-chat1222-e5d64837 | 18a6d4e172a2 | 05dfc94ecfc9929e10ea8321 |

## inbox
- 261222 suggest T014: After a global save, compare the setup result with the saved values: a project line (even agents: ?) still wins, so the sheet should say so instead of resending and being held again.
- 261222 decided T014: chat-session-agents 구상은 T013·T014를 대체한다고 적었지만 T014를 그대로 구현했다. 이유: ARCH-9·10이 아직 유효하고, T013만 있으면 보류된 Yammy 요청이 화면 표시 없이 멈춘다. 대안: T013·T014 커밋을 반영에서 빼고 새 계획으로 바로 간다.
- 261222 decided T015: gusta agents policy --set에서 --switch를 생략하면? 추천안: 사용량 전환 없음(-)으로 저장. 대안: 기본 90%. 이유: 소유자가 쓰지 않은 규칙을 만들지 않고, 저장 결과에 전환 없음이 표시됨
- 261222 decided T016: gusta agents 텍스트 출력은 touches 밖 bin/gusta.mjs에 있다. 추천안: touches에 더하고 도구 줄에 사용량 %·모름을 표시한다. 대안: --json에만 싣는다. 이유: goal이 gusta agents 표시를 요구한다
- 261222 suggest T020: test/editor-chat.test.mjs 3개가 base 9926fd7a에서도 실패한다. T015로 agents 미정이 없어진 뒤 Chat의 보류·설정 제안이 옛 값 ?를 기대한다. T020에서 함께 고치지 않으면 최종 관문이 실패한다
- 261222 decided T017: 정책이 제외한 도구를 --provider로 지정하면? → not-in-policy로 거절 (대안: 지금처럼 실행). 이유: ARCH-15는 명시 지정도 해석 안에서 적용한다. 정책 대신 도구 목록을 넘기는 T018 전 호출자는 그대로다
- 261222 decided T017: 다른 도구 리뷰어가 전환 사용량 이상이면? → 기준 아래 도구가 리뷰, 작성자와 같은 도구도 허용 (대안: 다른 도구 우선). 이유: 기준을 넘은 도구는 아래 도구들 뒤에 시도한다. 워커 능력 하한은 사용량보다 먼저다
- 261222 suggest T017: ARCH-15의 stale 정책 경고가 A/B 변형·work scout 출력에는 없다. src/vibe-ab.mjs와 src/work-scout.mjs는 남은 태스크 touches에 없다
- 261222 suggest T018: docs/parallel-work.md and docs/workflow.md still say an unset agents ends with needs-init; no task touches them, so add them to T026
- 261222 decided T027: 게이트에서 5초를 넘긴 설치 잠금 테스트와 T015 뒤 깨진 editor-chat 테스트 3건을 어떻게 고칠까? → 잠금은 번호를 내려놓은 뒤 두 배씩 늘어나는 무작위 대기(최대 256ms)로 원인을 고치고, editor-chat은 코드를 두고 테스트만 현재 기본 정책에 맞췄다 (대안: 테스트 제한 시간 상향, holdYammy를 지금 제거). 이유: 설치 6개가 서로 번호를 내려놓으며 13,173번까지 오르는 것이 원인이라 시간을 늘려도 남는다. holdYammy 제거와 agents 저장 거절은 T023 완료기준이다
- 261222 suggest T025: src/work-cli.mjs help (line 23) still says unset agents returns needs-init; fix it with T019, which already touches that file
- 261222 decided T020: 대화 저장소가 / 로 시작하는 요청을 거절해 Yammy 교환을 저장할 수 없음: src/conversations.mjs를 T020 touches에 추가하고 슬래시 없이 command 표시로 저장(대안: 검증기 완화 — 이전 버전 클라이언트가 저장소 전체를 못 읽게 돼 제외)
- 261222 decided T022: 질문: 마감 시각이 지났는데 close되지 않은 Yammy 실행도 Chat을 잠그나 / 선택: 잠그고 Stop으로 푼다 / 대안: 만료면 끝난 것으로 본다 / 이유: ARCH-13이 열린 동안 잠그라고 정했다
- 261222 suggest T022: Chat 잠금: 턴이 detach한 work run이 끝나도 Yammy 실행이 열려 있으면 Stop 전까지 잠겨 남은 후보를 검토·저장할 메시지를 못 보냅니다. work run이 끝나면 조정자에게 이어 맡길지, Yammy 턴이 close 전에 끝나지 않게 할지 ARCH-13에서 정해 주세요
- 261222 decided T023: 시트의 도구 available 판정 → CLI 호환 + 로그아웃이라고 답하지 않음(로그인 불명은 사용 가능). 대안: 로그인 확인된 것만. 이유: 읽지 못한 로그인은 추측하지 않는다. 함께: 제안 값이 자유 문장이라 touches 밖 chat-progress 비밀 검사에 값 추가
- 261222 suggest T024: 다음 배포에서 vscode minimumCli를 새 setup 형태의 CLI 버전으로 올리기: 옛 CLI는 설정 시트가 업데이트 안내만 내고, 보류한 Yammy 요청의 held는 host가 더 전달하지 않아 입력창이 대기 상태로 남을 수 있음
- 261222 suggest T024: 정책 변경과 함께 이어지는 /gusta-yammy 요청은 일반 메시지로 가서 Yammy 턴(askYammy)이 아님: 조정자에게 보낼 때 Yammy 턴으로 잇거나 템플릿을 바꿀지 검토
- 261222 suggest ARCH-5: move task check `node --test test/chat-yammy.test.mjs test/conversations.test.mjs test/chat.test.mjs test/chat-progress.test.mjs test/editor-chat.test.mjs && node ./bin/gusta.mjs lint` to the final gate (ARCH batch): it averaged 108s over 2 runs
- 261222 suggest T028: 최종 관문 수리 태스크(T027·T028)가 둘 다 Failed tests: [] 로 만들어졌다 — 로그에는 Node 테스트 러너의 '✖ <이름>' 줄이 있었지만 src/vibe-check.mjs의 실패 줄 인식이 FAIL·✕·×·not ok만 보고 ✖(U+2716)를 보지 않는다. 추천안: ✖ 줄을 실패 이름으로 인식하고 회귀 테스트를 더한다(수리 단위가 로그를 다시 뒤지지 않고, timeout 재실행도 이름을 받는다). 대안: npm test 리포터를 TAP으로 바꾼다. T028 범위 밖이라 고치지 않았다.

## unlanded
| id | tag | branch | commit | at |
|---|---|---|---|---|
| T015 | chat1222 | gusta-session-start-chat1222-e5d64837 | 565914e4a5bb | 2026-12-22T08:09Z |
| T016 | chat1222 | gusta-session-start-chat1222-e5d64837 | 9be5620e0639 | 2026-12-22T08:28Z |
| T017 | chat1222 | gusta-session-start-chat1222-e5d64837 | 6ffe56c72031 | 2026-12-22T08:46Z |
| T018 | chat1222 | gusta-session-start-chat1222-e5d64837 | 58848777c8c9 | 2026-12-22T09:02Z |
| T027 | chat1222 | gusta-session-start-chat1222-e5d64837 | 622b4ab66c58 | 2026-12-22T09:12Z |
| T025 | chat1222 | gusta-session-start-chat1222-e5d64837 | 493b3d162f7e | 2026-12-22T09:21Z |
| T019 | chat1222 | gusta-session-start-chat1222-e5d64837 | 1459f33def72 | 2026-12-22T09:29Z |
| T020 | chat1222 | gusta-session-start-chat1222-e5d64837 | 75e1528e4766 | 2026-12-22T09:38Z |
| T021 | chat1222 | gusta-session-start-chat1222-e5d64837 | a39e4204d4bd | 2026-12-22T09:43Z |
| T022 | chat1222 | gusta-session-start-chat1222-e5d64837 | 91f936ce7d35 | 2026-12-22T10:05Z |
| T023 | chat1222 | gusta-session-start-chat1222-e5d64837 | de4af76a111d | 2026-12-22T10:14Z |
| T024 | chat1222 | gusta-session-start-chat1222-e5d64837 | 807346e4f8f7 | 2026-12-22T10:21Z |
| T026 | chat1222 | gusta-session-start-chat1222-e5d64837 | ce7da04a8dc3 | 2026-12-22T10:23Z |
| T028 | chat1222 | gusta-session-start-chat1222-e5d64837 | 9be3d5e07fb5 | 2026-12-22T10:48Z |

## log
- 261222 T028 done
- 261222 T026 done
- 261222 T024 done
- 261222 T023 done
- 261222 T022 done
- 261222 T021 done
- 261222 T020 done
- 261222 T019 done
- 261222 T025 done
- 261222 T027 done
- 261222 T018 done
- 261222 T017 done
- 261222 T016 done
- 261222 T015 done
- 261222 plan-push chat-session-agents: ARCH r5 + T015-T026 on origin/main ddb2e34
- 261222 sketch chat-session-agents done: ARCH r5, T015-T026; plan-push blocked (origin/main behind local main)
- 261222 gusta-create-task ARCH r5 → T015-T026
- 261222 gusta-create-task ARCH start
- 261222 ideation chat-session-agents converted
- 261222 gusta-update-ssot ARCH start
