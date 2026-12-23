---
gusta-kind: sessions
---
# SESSIONS
> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.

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
- 261222 decided T035: T035: account-switch and sign-in events had no project while every notice needs one. Chosen: the event carries the project of the room whose session raised it, null only for the lobby session. Alternative: project-free account notices (needs a HYPER-4 change). No SSOT change.
- 261222 decided T034: T034 and later tasks: the test files their acceptance names are added to touches. Alternative: a separate test task.
- 261222 decided T038 T039: T038 and T039: the test files their acceptance names are added to touches. Alternative: a separate test task.
- 261222 decided T039: SERVICE.readyMs is 15000 ms, defined in src/hyper-service.mjs by T039. Alternative: define it in the shared contract.
- 261222 decided T035: Turn boundary for notices is the start frame the engine already sends before every turn. Alternative: add a turn id to every frame.
- 261222 decided T035 T046: T035: answer.error is stopped, run ended is done; alternative: a stopped state on run frames. T046: the lobby reads the newest usage from registered projects; alternative: a machine-wide usage store.
- 261222 decided T046: T046 also wires the account through the policy CLI, launchers, chat engine, receipt and the local event route. Alternative: a follow-up task after a foundation-only T046.
- 261222 decided T035 T046 T049: T035: the question watcher sends its first read even when empty. T046: lobby limits live in the hyper state folder and the default account keeps an owner-set profile path; alternative: memory only and strip all profile variables. T049: limit stops tell the room, a branch preview closes with its branch, a variant that never starts posts preview-failed.
- 261222 decided T041 T042: A report link opens the report read-only inside the room, from a paired-device route limited to spec/reports/*.md. Alternative: show the path as text only. The web also allows sending in a room that needs an answer or is stopped.
- 261222 decided T049: T049 also edits vibe-ab so a comparison variant that never becomes ready posts preview-failed. Alternative: a separate small task.
- 261223 decided HYPER-15 T051: 사이트의 서체·모서리·선 가운데 무엇을 가져오나 → 금색 선(--rule)과 sans·mono 서체 스택만 가져온다. serif·대문자 표제 서체, 모서리 모양, 전시장 연출(벽지·조명·액자·박 그라데이션·음악)은 가져오지 않는다 — 표제 서체는 웹폰트 내려받기가 필요하고 휴대폰 채팅 가독성을 해친다 (alt: 화면 제목에만 serif | 사이트 모서리 반경 적용)
- 261223 decided HYPER-15 T051: 금색 버튼 위 글자색·강조색·경고색 → 버튼 글자는 사이트 --ink #23160e(금색 위 10.24:1), 강조는 사이트 --gold #e0c283, 경고는 사이트에 없어 기존 #ffc3ad 유지. 글자 대비는 4.5:1 이상이고 비활성 버튼 라벨만 예외 (alt: VS Code Chat 강조색 #e7c68a | 경고를 금색 계열로)
- 261223 decided HYPER-15: 밝은 테마 → 넣지 않는다. 클라이언트는 dark 전용으로 둔다 (alt: 밝은 테마 추가)
- 261223 decided HYPER-15 HYPER-16 T051: 바탕·선 토큰 배치와 검사 범위 → 앱 바탕 --wall #2e231c, 페이지·메시지 바탕 --base #140e0a, 채움은 새 토큰 raised(--wall-lit #3b2e25)로 선(--rule)과 분리. 설치 화면·브라우저 바 색은 manifest·index.html에 복사하고 spec이 토큰과 같은지만 본다. 팔레트 값 자체는 테스트로 고정하지 않는다 — 소유자가 바꿀 수 있어야 한다 (alt: 앱 바탕 --wall-deep #1d1510 | 빌드 때 토큰에서 manifest 색 생성 | 사이트 CSS와 같은지 검사)
- 261223 parked HYPER-16: 소유자가 자기 서버에서 gusta로 모양을 바꾸는 경로가 아직 없다: npm 패키지는 빌드된 hyper/dist만 싣고 서버는 그 폴더만 제공하며, 패키지를 갱신하면 덮어쓴다. 제안: 서버 루트의 소유자 모양 파일(토큰 CSS 변수 덮어쓰기)을 제어 평면이 함께 제공하고 gusta가 그 파일을 쓴다 — 빌드 없이 바뀌고 갱신 뒤에도 남는다. 대안: GUSTA 저장소를 프로젝트로 추가해 클라이언트를 다시 빌드·교체. 정하려면 /gusta sketch로 HYPER를 개정한다
- 261223 parked ARCH-18 HYPER-6 T099: ARCH-18의 '프로젝트 세션은 권한 요청으로만 서버에 닿는다'가 HYPER-6(프로젝트 조정자가 미리보기를 시작)·HYPER-4와 ARCH-16(세션의 계정 전환·로그인 거절 알림)과 맞지 않는다. 지금은 세션이 둘 다 서버 전체 로컬 토큰으로 알리는데 프로젝트 사용자는 그 토큰을 읽을 수 없다. T099는 '프로젝트 채널이 권한 요청·자기 미리보기·자기 계정 이벤트만 연다'로 읽고 써 두었고 확인 전에는 시작하지 않는다(T073이 T099를 기다린다). 추천 문구: A project session reaches the server only through its project channel: its rights request, its previews and its account events (alt: 미리보기·계정 변화를 서버가 세션 밖에서 관찰한다). 이 읽기가 맞으면 이 줄을 해소하고, 다르면 /gusta sketch로 ARCH-18을 개정한다
- 261223 parked ARCH-18: ARCH-18의 '두 번째 사용자는 다른 프로젝트 폴더를 읽고 쓸 수 없다'는 프로젝트 사용자 하나로는 지킬 수 없다: 모든 프로젝트 clone을 같은 Unix 사용자가 갖는다. T066(탐색)이 프로젝트별 사용자와 세션별 마운트 격리를 재서 기록한다. T073은 이 부분을 빼고 만들었고 결과에 프로젝트 세션이 아직 닿는 범위를 적는다. 추천: 프로젝트마다 사용자 하나 (alt: 세션별 마운트 네임스페이스 / 문장을 서비스 사용자 파일과 소유자 폴더로 좁힌다). T066 기록을 본 뒤 /gusta sketch로 정한다
- 261223 parked ARCH-18 HYPER-7: ARCH-18의 '계정 프로필 폴더 말고는 두 사용자가 공유하지 않는다'와 HYPER-7(소유자의 Git 자격으로 clone)·프로젝트 세션의 브랜치 push가 맞지 않는다: 프로젝트 사용자에게 Git 호스트 자격이 없어 세션이 push하지 못한다. T066 질문 4가 선택지를 기록하고 T073은 이 부분을 뺐다. 추천: 프로젝트 사용자용 Git 호스트 자격을 첫 실행의 소유자 전용 단계로 더한다 (alt: 서비스 사용자의 자격을 공유 / push를 서버가 대신한다). 보안 정책이라 고르지 않았다. /gusta sketch로 ARCH-18을 개정한다
- 261223 decided HYPER-4 HYPER-18 T070: HYPER-4는 모델을 로비의 소유자 메시지에만 부른다고 하고 HYPER-18은 허용 뒤 관리자가 일한다고 한다(항상 허용 목록은 카드 없이) → T070은 소유자의 허용을 로비에 소유자 메시지로 전달하고, 허용 없이는 어떤 요청도 턴을 시작하지 않는다 (alt: 항상 허용도 매번 소유자가 확인). 추천 HYPER-4 문구: only for an owner message in the lobby, a screen action or an allowed rights request
- 261223 decided ARCH-19 ARCH-20 T084 T093: ARCH-19는 prod가 소유자 폴더의 커밋 하나를 읽는다고 하고 ARCH-20·HYPER-22는 같은 폴더의 기억이 다음 턴부터 쓰여야 한다 → 테마·화면·추가 목록만 커밋에서 읽어 승격·되돌리기 대상으로 두고, 기억·절차는 작업 트리에서 바로 읽어 승격·되돌리기 밖에 둔다 (alt: 기억을 저장할 때마다 prod 커밋을 옮긴다). ARCH-19에 이 구분을 적기를 추천
- 261223 decided HYPER-17 HYPER-21 T091: HYPER-17은 업그레이드가 모델 호출 없는 고정 명령이라 하고 HYPER-21은 관리자가 추가분을 이관한다고 한다 → 이관은 패키지에 든 결정론적 단계를 업그레이드 명령이 실행하고 추가분마다 결과를 보고한다. 관리자는 보고를 전하고, 불가로 보고된 추가분은 소유자가 요청하면 보통의 화면 변경으로 다시 쓴다 (alt: 관리자 모델이 직접 이관). HYPER-21의 주어를 The upgrade command로 바꾸기를 추천
- 261223 decided HYPER-15 T052: 번들 서체와 읽기 크기 → 본문 Pretendard(한글·라틴), 코드 JetBrains Mono. 둘 다 OFL 1.1이고 hyper의 devDependencies에서 빌드에 싣는다. 본문 1rem·줄 높이 1.6·글줄 68ch, 창 너비 768px부터 열 너비 760px이고 그 아래는 430px 그대로 (alt: Noto Sans KR + Noto Sans Mono / IBM Plex / 데스크톱도 430px). 가변 서체가 약 2MB라 늘어난 dist 크기를 결과에 적는다

## log
- 261223 gusta-create-task ARCH r8..r9 HYPER r3..r4: T052-T100 (49 tasks, 6 explore), plan 5c28d43
- 261223 gusta-create-task ARCH HYPER start
- 261223 ARCH r9 and HYPER r4: first run, administrator lobby, preview domain, own screens, learning
- 261223 sketch hyper-own-cloud start
- 261223 T051 done
- 261223 gusta-update-ssot HYPER r3 HYPER-15+ HYPER-16+ default look of the web client; gusta-create-task HYPER r3 → T051
- 261223 gusta-update-ssot HYPER start
- 261222 ARCH r8 records the hyper orchestrator host baseline
- 261222 T050 integrated
- 261222 T049 integrated
- 261222 T042 integrated
- 261222 T047 T048 integrated
- 261222 T035 integrated
- 261222 T040 T041 integrated
- 261222 T045 T046 integrated
- 261222 T043 T044 integrated
- 261222 T032 T033 integrated
- 261222 T038 T039 integrated
- 261222 T036 T037 integrated
- 261222 T034 integrated
