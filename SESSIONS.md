---
gusta-kind: sessions
---
# SESSIONS
> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.

## active
| tag | host | mode | since | at | doing | branch | commit | session |
|---|---|---|---|---|---|---|---|---|
| gateflow | srv2304254 | autopilot | 2026-12-24T14:53Z | 2026-12-24T19:24Z | - | gusta-session-start-gateflow-79bae76b | 17dd1297036f | 31bfeac155b0639d35e2e353 |
| hypsess | srv2304254 | autopilot | 2026-12-24T19:28Z | 2026-12-24T19:38Z | - | gusta-session-start-hypsess-731b15a1 | b2c37aef842a | 28a4dbe4b574e504c0885a14 |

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
- 261223 decided HYPER-4 HYPER-18 T070: HYPER-4는 모델을 로비의 소유자 메시지에만 부른다고 하고 HYPER-18은 허용 뒤 관리자가 일한다고 한다(항상 허용 목록은 카드 없이) → T070은 소유자의 허용을 로비에 소유자 메시지로 전달하고, 허용 없이는 어떤 요청도 턴을 시작하지 않는다 (alt: 항상 허용도 매번 소유자가 확인). 추천 HYPER-4 문구: only for an owner message in the lobby, a screen action or an allowed rights request
- 261223 decided ARCH-19 ARCH-20 T084 T093: ARCH-19는 prod가 소유자 폴더의 커밋 하나를 읽는다고 하고 ARCH-20·HYPER-22는 같은 폴더의 기억이 다음 턴부터 쓰여야 한다 → 테마·화면·추가 목록만 커밋에서 읽어 승격·되돌리기 대상으로 두고, 기억·절차는 작업 트리에서 바로 읽어 승격·되돌리기 밖에 둔다 (alt: 기억을 저장할 때마다 prod 커밋을 옮긴다). ARCH-19에 이 구분을 적기를 추천
- 261223 decided HYPER-17 HYPER-21 T091: HYPER-17은 업그레이드가 모델 호출 없는 고정 명령이라 하고 HYPER-21은 관리자가 추가분을 이관한다고 한다 → 이관은 패키지에 든 결정론적 단계를 업그레이드 명령이 실행하고 추가분마다 결과를 보고한다. 관리자는 보고를 전하고, 불가로 보고된 추가분은 소유자가 요청하면 보통의 화면 변경으로 다시 쓴다 (alt: 관리자 모델이 직접 이관). HYPER-21의 주어를 The upgrade command로 바꾸기를 추천
- 261223 decided HYPER-15 T052: 번들 서체와 읽기 크기 → 본문 Pretendard(한글·라틴), 코드 JetBrains Mono. 둘 다 OFL 1.1이고 hyper의 devDependencies에서 빌드에 싣는다. 본문 1rem·줄 높이 1.6·글줄 68ch, 창 너비 768px부터 열 너비 760px이고 그 아래는 430px 그대로 (alt: Noto Sans KR + Noto Sans Mono / IBM Plex / 데스크톱도 430px). 가변 서체가 약 2MB라 늘어난 dist 크기를 결과에 적는다
- 261223 decided ARCH-18 HYPER-9 T057 T064: 서비스·프로젝트 사용자 이름과 프로젝트 루트 → gusta, gusta-work, /srv/gusta (alt: 서비스 사용자 홈 아래 / 설정으로 바꿀 수 있게). 이전 버전에서 소유자 계정으로 돌리던 서버는 옮기지 않는다: gusta hyper가 전용 사용자 아래에서 프로젝트·기기·계정을 다시 설정한다고 알리고 계속할지 묻는다 (alt: 자동 이관)
- 261223 decided HYPER-8 T056 T065: 첫 실행의 Git 호스트 단계 → gh가 있으면 gh auth login을 터미널에 넘기고 건너뛸 수 있다. 준비 판정은 gh auth status 성공 또는 SSH 공개 키 존재 (alt: SSH 키를 만들고 등록 링크를 안내). 로그인한 에이전트에게 주는 준비 지시문은 src/hyper-prepare.mjs의 영어 상수 (alt: 스킬 reference 파일). 대기 중 상태 확인은 3초마다이고 모델을 부르지 않는다
- 261223 decided HYPER-5 HYPER-8 T098: 사설망 HTTPS → Tailscale의 serve를 고정 명령으로 실행하고 hyper-hosts를 자동 저장한다. 공개 노출 하위 명령은 명령 조립기가 거절한다 (alt: 소유자가 직접 설정). serve 플래그는 클라이언트 버전마다 달라 구현 때 공개 문서 기준으로 표에 고정한다. 이 기기에는 클라이언트가 없어 재지 못했다
- 261223 decided HYPER-17 T070: 로비 세션의 권한 방식 → permission-mode 설정과 무관하게 항상 bypass로 연다. 이유: 관리자는 명령으로 설치·설정하고 권한 창은 휴대폰에서 답할 수 없다. 방의 프로젝트 세션은 설정을 그대로 따른다 (alt: 로비도 permission-mode를 따른다). 보안에 닿는 선택이라 확인이 필요하다
- 261223 decided HYPER-18 T100 T068: gusta hyper request의 대기 → 90초 기다리고 끝나지 않으면 종료 코드 75로 끝내 세션이 턴을 마치며, 답은 방 메시지로 돌아온다 (alt: 답이 올 때까지 막는다 / 세션이 폴링한다). 요청 종류는 containers·system-package·network-port·other, 답은 once·always·refuse. 사유와 소유자 말은 500자, 끝난 요청은 프로젝트마다 50개 보관
- 261223 decided ARCH-18 T075: 프로젝트 사용자의 컨테이너 런타임 → rootless Docker (alt: Podman). 이유: 프로젝트가 docker 명령과 compose 파일을 그대로 쓴다. T066 기록이 런처로 시작한 세션에서 닿지 않는다고 재면 그 기록의 런타임으로 바꾼다
- 261223 decided ARCH-21 HYPER-6 T077 T079: 미리보기 도메인을 연결할 때 소유자가 넣는 값 → 미리보기 기준 호스트 이름 자체와 토큰이고 zone은 토큰에서 찾는다 (alt: 도메인만 넣고 preview 하위 이름으로 고정). zone을 둘 이상 보는 토큰은 거절하고 zone 한정 토큰 만드는 법을 안내한다. 손으로 만든 와일드카드 레코드는 지우지 않고 충돌로 보고한다. 토큰은 서비스 사용자만 읽는 0600 파일에만 두고 로비 에이전트에게 주지 않는다
- 261223 decided ARCH-17 HYPER-19 T083: 화면 카탈로그 1판 → 부품 column·row·card·heading·text·badge·divider·list·button·link, 데이터 출처는 rooms 하나, 링크 대상은 lobby·room·screen·accounts·settings (alt: 입력 부품·출처를 더 넣는다). 정의 형식은 A2UI 모델을 따르되 전송 호환은 요구하지 않는다. 대비가 낮은 소유자 테마 값은 거절이 아니라 경고 (alt: 거절). 내장 화면 id와 같은 정의는 거절한다
- 261223 decided ARCH-19 HYPER-20 T084 T088 T089 T085: 소유자 폴더와 dev 인스턴스 → 폴더는 서비스 사용자의 XDG 데이터 폴더 아래 Git 저장소(0700)이고 prod 커밋은 refs/gusta/prod, 되돌릴 지점은 refs/gusta/previous. dev는 후보를 확인하는 동안에만 돈다 (alt: 항상 켜 둔다). 승격 뒤 시작 검사는 60초이고 실패하면 스스로 되돌린 뒤 로비에 알린다. 소유자 테마는 페어링 전에도 /owner/theme.css로 제공한다 (alt: 페어링 뒤에만). 브라우저 바·설치 화면 색은 기본 토큰 그대로다
- 261223 decided HYPER-13 HYPER-22 T060 T063 T093 T090: 계정·기기·기억의 웹 경로 → 로그인 중계 화면은 메모리에서 폴링하고 저널에 쓰지 않는다 (alt: 이벤트 스트림). 기기 목록·해제는 관리자가 요청받아 실행하는 CLI로 두고 웹에는 페어링 코드 발급만 더한다 (alt: 웹 설정 화면에서 해제). 기억의 from은 그 턴을 연 로비 메시지의 저널 id이고 소유자가 연 턴 밖에서는 저장하지 않는다. 기억 한 건은 제목 120자·본문 8KB. 새 버전 확인은 6시간마다
- 261223 decided T053 T066 T073: 태스크 구성 → 계약 이름을 먼저 고정하는 T053 하나를 두고 나머지가 이름만 가져다 쓴다 (alt: 태스크마다 계약 추가). 탐색 6개(T054 T055 T066 T067 T076 T081)의 기록은 docs/design-notes.md에 둔다 (alt: spec/ 아래 문서). run은 전부 claude이고 sonnet@medium·sonnet@high·opus@medium, 권한 경계인 T066·T073만 opus@high (alt: 도구를 섞는다)
- 261223 decided HYPER-22 HYPER-4 T093 T070: 허용된 권한 요청을 처리하는 로비 턴에서 기억·절차를 저장하나 → 저장하지 않는다. 그 턴은 프로젝트가 쓴 글로 서버가 시작해서 HYPER-22의 소유자가 시작한 턴으로 보지 않았다. 소유자 메시지와 소유자 화면의 버튼으로 시작한 턴에서만 저장한다 (alt: 허용도 소유자의 행위로 보고 그 턴에서도 저장)
- 261223 decided ARCH-18 HYPER-7 T056 T057 T065 T073: 프로젝트 사용자의 Git 호스트 로그인 방법 → 첫 실행이 gh 로그인을 프로젝트 사용자로 실행하고(터미널을 넘기며 서버에 브라우저가 필요 없는 형태) 건너뛸 수 있다. 건너뛴 뒤에는 gusta hyper doctor의 git-auth 줄이 프로젝트 사용자로 로그인하는 명령을 보여 준다 (alt: 웹 클라이언트에 Git 호스트 로그인 중계 화면을 더한다). 준비 판정은 프로젝트 사용자로 실행한 gh auth status 성공 또는 그 사용자의 SSH 공개 키. 이런 일회성 명령은 T057의 asProjectUser로 실행한다
- 261223 decided T053: 서버가 서비스에 instance 'prod'를 기본으로 넘기는 변경을 어느 태스크가 맡나 → T053이 맡는다: touches에 src/hyper-server.mjs와 그 테스트, 가짜 transport 5개 파일을 더함 (alt: T085로 미룸). 이유: 계약이 약속한 기본값은 계약 태스크가 닫는다
- 261223 decided ARCH-21 T077: DNS 토큰의 다른 권한을 서버가 확인할 수 없다 → 권한 제한은 소유자가 토큰을 만들 때 지키고, 서버는 zone 수와 DNS 편집만 검사하며 확인 못 하는 범위를 화면과 명령에 알린다 (alt: 초과 권한 탐지 조회 추가 / 토큰 권한 읽기를 요구). ARCH r11
- 261223 decided T057 T056: 리뷰 지적 처리(hyper-setup): 다른 사용자가 입력한 gusta hyper pair·devices·projects·add·remove·rooms·handover를 서비스 사용자로 다시 실행하는 연결을 어느 태스크가 맡나 → T057이 맡는다: touches에 src/hyper-cli.mjs와 그 테스트를 더함 (alt: T064로 미룸). 소유자가 직접 입력하는 명령은 sudo가 암호를 물을 수 있게 하고 자동 검사만 sudo -n. hyper-hosts를 손으로 둔 서버는 사설망 클라이언트 없이 private-network를 ready로 본다(ARCH-1의 직접 설정) (alt: missing으로 두고 start만 허용)
- 261223 decided T063 T062 T080: 새 경로 때문에 touches 밖 test/hyper-server.test.mjs 한 건이 실패하고, 설정 화면의 새 동작을 App.tsx 밖에서 setLanguage prop에 실어 넘김 → T063 touches에 그 테스트와 hyper/src/App.tsx를 더하고, T062·T080 touches에도 App.tsx를 더해 화면 동작을 전용 prop으로 넘긴다 (alt: 테스트 한 줄만 고치고 prop은 그대로 / 최종 관문 수리 단위에서 고침). 이유: 한 prop에 다른 동작을 싣지 않는다
- 261223 decided T083 T086: 화면 정의가 목록을 펼쳐 그리는 부품 총량의 한도 → SCREEN과 카탈로그 limits에 maxDrawn 2000을 더하고 넘으면 정의 전체를 거절한다. 검사는 data 목록을 길이로, 출처 목록(rooms)을 한 줄로 세고, 클라이언트(T086)가 실제 방 수로 다시 세어 넘으면 화면을 그리지 않고 알린다 (alt: 500 / 숫자 한도 없이 중첩 규칙만). 2000은 측정값이 아니라 제안값
- 261223 decided T068 T070 T071: 리뷰 지적으로 권한 요청 계약을 보탬 → 프로젝트를 제거하면 항상 허용 목록과 열린 요청이 끝나고 같은 경로의 새 폴더는 물려받지 않는다(T068). 허용된 요청은 관리자에게 한 번만 전달하고 그 턴이 실패하거나 서버가 멈추면 failed로 끝낸다(T070, alt: 자동 재전달). 항상 허용 목록이 통과시킨 요청은 answer를 null로 기록해 소유자의 답과 구별한다(T068, alt: auto 필드 추가 / 기기별 표시로 한계 수용). T071은 T068 뒤에 통합한다
- 261223 decided T054: Split the exploration by tool: T054 covers claude, T101 codex, and T102 agy; consumers wait for all three instead of one oversized exploration.
- 261223 decided ARCH-16: 웹 터미널 래퍼 선택 → util-linux script (alt: python3 pty | socat | unbuffer); 기본 에코와 종료 전파 범위는 구현에서 검증
- 261223 decided T066: Which launcher design? → propose sudo to a transient systemd service under the project user, with a clean allowlisted environment and separately managed detached work (alt: sudo plus process groups | direct setpriv). Real cross-user pipes, cgroup termination and restart are not measured and remain implementation prerequisites.
- 261223 suggest T073: The exploration found cross-user progress/report access and server-side preview Git/stop handling outside T073 touches. Assign those changes to their owning tasks before enabling the project channel; do not run a project-supplied preview stop command as the service user. Cross-user launch, ownership and clone remain unmeasured, so T073 must follow its stated blocking condition.
- 261223 decided T076: Select Caddy download service with Cloudflare module for exploration (alternatives: package add-package and xcaddy); verify provenance and module before installation, and use loopback TLS readiness. Real domain, 443 and trusted digest remain unmeasured.
- 261223 decided T056: 사설망 클라이언트 없이 hyper-hosts만 있을 때 준비 판정 → 이름 하나가 이 서버의 주소로 풀리면 ready, 아니면 owner-only로 두고 이름 확인을 안내한다. owner-only는 start를 막지 않는다 (alt: 값이 있으면 ready / 직접 설정을 밝히는 새 설정). 이유: 예전에 남은 이름을 ready로 보지 않는다
- 261223 decided ARCH-19 T088 T089 T090: 새 dev가 prod의 방과 이력을 안전하게 읽고 실패 승격을 복구하는 방법 → dev는 허용된 읽기를 prod에 전달하고 독립 사용자 unit이 승격을 감시·복귀한다 (alt: prod 파일을 직접 추적 | lobby 자식이 직접 감시). 기존 journal·기기 목록은 프로세스별 캐시이고 별도 unit은 prod 재시작에서 살아남았다. 다른 출시 버전의 호환성과 실제 사설망은 아직 측정하지 못했다.
- 261223 decided ARCH-18 T057 T073: 전용 사용자가 없는 Linux에서 일반 계정의 gusta hyper serve → 기본은 거절하고 gusta hyper를 안내한다. GUSTA_HYPER_DEV=1로 개발 실행임을 밝힌 경우에만 그 계정 권한으로 시작하고, root는 어느 경우에도 거절한다 (alt: 지금처럼 시작 / 관리자 권한이 있는 계정만 거절). 보안에 닿는 선택이다: 소유자가 정한 프로젝트 세션은 권한이 없다는 규칙을 따라 더 좁은 쪽을 골랐다. ARCH r12
- 261223 suggest T058: T054 실측: ANTHROPIC_API_KEY·CLAUDE_CODE_OAUTH_TOKEN이 있으면 claude는 프로필의 로그인 대신 그 값을 쓰고 식별자를 보고하지 않는데 accountEnvironment는 라벨 계정에서 두 변수를 지우지 않는다. 라벨 계정의 실행 환경에서 두 변수를 지우기를 추천 (docs/design-notes.md claude note 4)
- 261223 suggest T058: T101 실측: codex는 CODEX_ACCESS_TOKEN이 있으면 프로필의 로그인을 무시하고, CODEX_API_KEY는 빈 프로필의 codex exec가 그 값을 쓴다. accountEnvironment는 라벨 계정에서 두 변수를 지우지 않는다. 라벨 계정의 실행 환경에서 두 변수를 지우기를 추천 (docs/design-notes.md codex note 4)
- 261223 decided T084: T084 removeAddition: an addition's file that another entry still lists is kept whole and returned in kept; only files no other entry lists are deleted. Alternatives: per-token ownership in theme.json (worker's recommendation), exclusive file ownership, refusing removal of a sharing addition. Chosen as the smallest rule that never loses another addition's values at alpha.
- 261223 suggest T058: agy selects a profile by the hidden flag --gemini_dir=<folder>, not a variable: T058 touches also need the agy launchers (src/agent-adapter.mjs, src/agy.mjs cleanup and models), and labeled agy accounts need AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1
- 261223 decided T058: T058 touches gained src/agent-adapter.mjs, src/agy.mjs and their tests: agy selects its profile at launch and at conversation cleanup, outside the task's files. Alternative: a separate task before T058. Chosen to keep registration, launch and cleanup checked together; no other task touches those files.
- 261223 decided T058: T058 touches also gained src/tui-coordinator.mjs, src/vibe.mjs, src/orchestrator.mjs, their tests and docs/design-notes.md: a labelled agy account launched from chat or the worker probe ran as the default account (review P1, ARCH-16). Alternative: a follow-up task with T058 narrowed to headless runs. Chosen because the fix passes one argument at each launch point and T073, the only other task on tui-coordinator, runs after T058.
- 261223 decided T088: Regrouped the remaining tasks to finish sooner: lanes hyper-dev (T088-T091), hyper-skill (T092 T095) and hyper-first-run (T064 T065) get one review each; T092 no longer waits for T089 and T091 because its command names come from the contract, and T096 waits for T091 instead; T099 puts its server cases in a new test file so it runs beside the dev instance work. Alternative: one unit per task as planned, about seven serial review rounds.
- 261223 decided T074: T074 owner decision 261223: the owner signs in once per account and only the sign-in is shared between the service user and the project user (id-mapped mount, option 1 of the T067 record); settings, hooks and history stay per user. agy cannot keep its sign-in apart yet, so it serves the lobby only on a two-user server (coordinator's reading of the owner's rules). ARCH-18 wording follows at the end of the run.
- 261223 decided T088: T088 compatibility of a prod and a dev of different versions is one protocol number: dev reads prod only when it supports prod's number and refuses an unknown one before any read. Alternative: versioned schemas per HTTP answer and SSE event. Chosen as the smallest rule that refuses safely at alpha.
- 261223 parked ARCH-18: ARCH-18 account sharing, revisit after the first run on a real server (owner 261223): keep the shared sign-in for now; if the id-mapped mount fails there or agy is wanted in project rooms, switch to a separate sign-in per user (two per account). That change touches the sign-in runner, the account lists (CLI, web, terminal), the first run, T074 and T073.
- 261223 decided T096: T096 no longer waits for T073 and T075: the guide is written beside them from their task files, to finish the run sooner. Alternative: keep the guide last.
- 261223 decided T074: T074 touches gained src/hyper-first-run.mjs, src/hyper-service.mjs and their tests, with one acceptance line: a first run on a server where the sign-in cannot be shared still reaches start and pairing and shows the reason. Alternative: a follow-up task, leaving the first run stopped at prepare on such a server meanwhile.
- 261223 decided T088: T088 touches gained src/hyper-previews.mjs, its test and test/hyper-e2e.test.mjs, as the worker asked: the review found the dev port could be registered as a preview and that the new port check broke the server test settings.
- 261223 decided T075: T075 is the prepare command, its status and the check row only; connecting a project session to the rootless socket waits for a measurement on a real server. Alternative: measure launcher isolation and the socket first, then finish the task.
- 261223 parked HYPER-18: HYPER-18 containers, follow-up after the first run on a real server: measure that a project session started through the launcher reaches the rootless Docker socket of the project user and stays isolated, then add that environment to the launcher (T066 record, T075 result). Until then prepare and status exist but no session is connected by GUSTA.
- 261223 decided T073: T073 launch design settled from a real-server measurement (2026-12-23; record in docs/design-notes.md 'Real-server measurements'): launcher = sudo -n systemd-run --uid=<project user> with KillMode=process, UMask=0027, an environment file (0600, service user's) carrying every value incl. the project token, --expand-environment=no; stop ends the tool's process only so preview servers and detached runs outlive the turn (chosen over ending the whole control group; acceptance reworded); the server makes each project folder (project user owner, service group, 2750) and the project user clones into it; Git and unreadable files inside a project go through the project user, no safe.directory; progress folder handed to the project user (2770); previews read and signal project processes through the project user, never root; touches widened (chat-progress, hyper-previews, hyper-users, tests, design-notes). Not measured: an agent tool through the launcher, restart, sign-in refresh through the mount, rootless Docker, Git host credentials.
- 261223 decided T096: T096 touches gain README.ko.md: the Korean README mirrors the hyper section the task rewrites in README.md, and the review asked for both to agree.
- 261223 decided T073: T073 touches gain editor-chat, embedded-chat, workspace and four test files: the review found the launcher did not reach every coordinator call, Git refused project folders owned by the project user, and sign-in and model probes ran inside the project folder; the fixes live in those files.
- 261223 parked T073: On a server with the two users, saving settings from a project room cannot write spec/SETTINGS.md (the server runs as the service user and the folder is the project user's). Read from code, not run. Fix after the first real run: write through the project user.
- 261223 decided HYPER-8: Who installs the GitHub client on a first run → the signed-in first-run agent, from the system package, together with the other missing requirements (alt: the first-run CLI runs the install command itself). Reason: Git, the private network client and the container runtime already go this way, and the CLI keeps no install commands per distribution.
- 261223 decided HYPER-8: Does a missing GitHub client or Git host sign-in stop the server from starting → no: the step can be skipped, and a project user with an SSH key is ready without the client (alt: refuse the start until the client is installed). Reason: an installation that failed must not keep the server down, and projects are added later.
- 261223 decided ARCH-1: Which Git hosts the first run's sign-in supports → GitHub alone, as before, now written into the support scope of ARCH-1; another Git host is set up by hand with an SSH key (alt: add clients of other Git hosts | leave the Git host out of ARCH-1). Reason: the code signs in through the GitHub client only, and support scope lives in ARCH-1.
- 261223 decided T103 HYPER-8: What the Git host step shows when the GitHub client is still missing → one question that says the client is missing, with Check again and Skip for now; a re-check that still finds no client ends the step as skipped, with the check's text left on screen (alt: no question, skip by itself with the same text | install the client from that screen through the first-run CLI). Reason: the owner can install the client in another terminal and sign in within the same run, and no screen repeats.
- 261223 decided T103: sudo가 암호를 요구해 프로젝트 사용자로 gh --version을 못 돌릴 때 → 호출자로 확인한다 (alt: missing으로 보고). 이유: gh는 시스템 패키지라 호출자도 보며, 설치된 클라이언트를 없다고 하면 안 된다
- 261223 decided T103: 배포판 gh가 2.45·2.46일 때 → 에이전트 지시문이 GitHub 공식 저장소를 쓰게 한다 (alt: 시스템 패키지 그대로). 이유: GitHub 설치 문서(cli/cli docs/install_linux.md, 2026-12-23)가 Debian·Ubuntu 커뮤니티 2.45·2.46은 동작하지 않는다고 적었다
- 261223 decided ARCH-21 T105: 미리보기 프록시 실행 파일을 두는 곳·빌드 시점·대상·권한 → 이 저장소의 GitHub release 자산, 고정 파일이 바뀐 push와 수동 실행, linux x64·arm64, 저장소 기본 토큰의 release 쓰기 권한만 (alt: 별도 npm 패키지 / x64만). 이유: 새 비밀 값과 새 배포 경로가 없고, release 태그는 기존 CI·배포 workflow를 시작하지 않는다
- 261223 decided ARCH-21 T104 T105: 프록시 버전·SHA-256을 적는 자리 → src/hyper-proxy-artifact.json 한 파일(버전·Go·release 태그·구조별 SHA-256). 같은 release가 이미 있으면 workflow는 올리지 않고 SHA-256만 대조한다 (alt: 버전 파일과 해시 파일을 나눔). 이유: SHA-256 기록이 값 두 개만 바꾸는 커밋이 되고, 그 커밋이 workflow를 다시 돌려도 재현성 검사로만 끝난다
- 261223 decided HYPER-8 T106: 첫 실행 끝 화면의 남은 할 일을 만드는 방법 → 설치 단계는 설치한 것만 보이고, 끝 목록은 그 시점의 점검(gusta hyper doctor와 같은 판정)에서 만든다. containers 행은 상태 owner-only를 유지하고 '아직 때가 아님' 표시를 단다 (alt: 에이전트 지시문만 고침 / 점검에 네 번째 상태 추가). 이유: 에이전트 글에 기대지 않고, 점검의 세 상태 계약을 바꾸지 않는다
- 261223 decided HYPER-15 HYPER-10 T107: 웹 클라이언트 기본 크기 → 본문 14 CSS px·줄 높이 1.5, 보조 글 12, 머리줄 제목 16·높이 44, 말풍선 여백 8×12. 터치 영역 최소는 모든 컨트롤에서 44 → 36 CSS px (alt: 본문 15 / 입력 상자의 아이콘만 36이고 나머지는 44). 이유: 소유자가 화면 전체가 크다고 했고, 규칙·토큰을 하나로 둔다
- 261223 decided HYPER-23 T108: 입력 상자의 세부 → 아이콘 그림 18·누르는 영역 36·간격 4 CSS px, 빈 상자 높이 96 이하, 입력칸 최대 6줄 뒤 안에서 스크롤, 터치 기기는 Enter 줄바꿈·버튼 전송이고 키보드는 Enter 전송·Shift+Enter 줄바꿈, 아이콘은 내장 SVG (alt: 누르는 영역 40). 이유: 요청문의 추천안 그대로이며 새 런타임 의존성이 없다
- 261223 decided HYPER-23 HYPER-12 T109: 음성 모드의 상태와 도구가 꺼진 이유를 보이는 자리 → 도구 줄 가운데의 한 줄(높이를 더하지 않음). 그 줄을 누르면 보내기 전 취소·읽기 중단 (alt: 상자 위에 상태 줄 / 누를 때만 이유 표시). 이유: 도구가 생겼다 없어졌다 하지 않고, HYPER-12의 듣는 중 표시·취소·중단·이유 표시를 그대로 지킨다
- 261223 decided HYPER-19 HYPER-16 T110: 소유자가 자기 서버에서 바꾸는 크기 값의 한계 → 카탈로그가 토큰마다 범위를 두고(기본의 0.75~1.5배, 글자 0.75rem·터치 영역 1.5rem 하한) 범위 밖은 거절한다 (alt: 범위 없이 어떤 값이든 허용). 이유: 값 하나로 로비와 승인 카드에 닿지 못하게 되면 안 된다
- 261223 decided HYPER-21 T111: 업데이트 버튼 한 번으로 어디까지 가나 → 추가분이 없거나 모두 그대로 유지되면 dev가 새 버전으로 뜬 뒤 묻지 않고 prod로 넘기고, 바뀜·불가가 있으면 보고를 보이고 keep·drop을 기다린다. 말로 시작한 업그레이드도 같은 명령이라 같은 규칙이다 (alt: 늘 keep을 기다림 / 버튼으로 시작한 때만 자동). 이유: 소유자는 누르면 업데이트되기를 원하고, prod가 못 뜨면 스스로 되돌아가는 장치는 그대로다
- 261223 decided HYPER-21 T112 T113: 새 버전 알림 닫기와 업그레이드 중 화면 → 알림은 그 버전·그 기기에서 닫히고 버전 표시 옆의 업데이트 버튼은 남는다. 서버가 다시 뜨는 동안 끊겼다가 스스로 붙어 결과를 보이며, 결과는 서버의 상태 기록 파일에서 읽는다 (alt: 닫기 없음 / 결과를 로비 메시지로만). 이유: 재시작 뒤에도 성공·실패와 이유가 남아야 한다
- 261223 suggest ARCH-21: 이미 받은 미리보기 프록시 실행 파일을 새로 고정한 버전으로 바꾸기(업그레이드 때 교체·프록시 재시작)는 이번 범위 밖이다. 지금은 서버에 있는 실행 파일을 그대로 쓴다. 고정 버전을 올릴 때 /gusta sketch로 정한다
- 261223 decided T105: T105 마지막 완료기준(첫 workflow 실행에서 자산 4개 게시·해시 기록)은 push 뒤에만 볼 수 있다 → 시작 대화로의 post-land 인계로 고쳐 쓰고 태스크를 마감, 관찰은 통과로 치지 않는다 (alt: 태스크를 parked로 열어 둠). 이유: 이 기기에 Go와 GitHub 로그인이 없고 게시는 소유자 push 확인이 필요하다
- 261223 decided HYPER-24: earlier lobby conversation when a new one starts → kept in the server's saved history, only the current one shown (alt: delete it | list earlier conversations in the client)
- 261223 decided HYPER-24 T116: place of the new-conversation button → an icon at the right end of the lobby's header (alt: the settings screen)
- 261223 decided HYPER-24: where a new conversation can start → the lobby only (alt: project rooms too, which need rules for the run lock, open questions and approvals first)
- 261223 decided HYPER-24 T116: how a button that is off gives its reason on a phone → dimmed with aria-disabled, and a press shows the reason in the sheet (alt: reason text in the header's second line | plain disabled with an accessible description only)
- 261223 decided HYPER-24 T115: server contract of a new lobby conversation → its own control route POST /api/lobby/conversation, and the lobby appends ready and an empty history frame itself (alt: a client frame on the lobby frame route | reopening the engine at once, which needs a signed-in account)
- 261223 decided HYPER-26 HYPER-15 T117: sign-in state colours → signed in takes a new positive token, a calm green #a9c99a, and signed out the existing warning token (alt: the gold accent for signed in)
- 261223 decided HYPER-26 T117: sign-in state shape and weight → a filled mark against an outlined mark, both semibold, unknown as plain muted text, the same mark in the agents sheet (alt: a leading dot or icon)
- 261223 parked HYPER-25: data retention of earlier lobby conversations: the saved history keeps the newest 40 conversations of a folder, so the 41st new lobby conversation drops the oldest. T115 leaves that limit as it is. Needs the owner's choice: keep every one | keep the limit | let the owner delete them
- 261223 suggest HYPER-24: a list of earlier lobby conversations that reopens one, and a new conversation in a project room
- 261223 decided T113: 터미널로 시작한 업그레이드의 진행을 로비가 어떻게 아나 → 명령이 상태 기록을 쓴 뒤 로컬 경로 /local/upgrade로 서버에 알려 바로 이벤트를 낸다 (alt: 기록만 쓰고 다음 GET 때 이벤트). 이유: 웹 클라이언트는 이벤트로만 진행을 따라가서 알림이 없으면 화면이 멈춘 것처럼 보인다
- 261223 decided T106: HYPER-8: 점검 행에 없는 소유자 할 일(로그인 뒤 Git 연결 실패 명령)을 끝 화면 어디에 둘까 → Still to do 목록에 함께 둔다 (alt: 목록 밖에 따로 출력). 이유: 남은 소유자 할 일은 제목 하나 아래에 모은다
- 261223 decided T107: 기기 글자 크기를 기본보다 작게 둔 경우의 터치 영역 → rem 토큰 그대로 함께 줄인다(기본 36 CSS px, 배율 0.85면 약 31px). 완료기준이 컨트롤 높이의 px 하한을 금지한다. HYPER-10의 36 CSS px는 기본 설정 기준으로 읽었다 (alt: 36px 하한을 두고 HYPER-10을 모든 설정에 적용)
- 261223 decided T109: 작업 실행(run)이 입력 상자를 가릴 때 음성 모드를 어떻게 할지 → 음성 모드를 끈다. 듣는 중 표시 없이 마이크가 열려 있지 않게 한다(HYPER-12). 답을 기다리던 중이면 그 답은 읽지 않는다 (alt: 실행 띠 아래에 표시를 남김 / 듣기만 멈췄다가 다시 시작). 보내기 전 대기 문구는 눌러 취소한다는 말이 보이게 바꿨다
- 261223 suggest T110: skills/gusta-hyper/references/screens.md says only colours and typefaces change through theme values; HYPER-19 and T110 add sizes: say colours, typefaces and sizes there so that the administrator does not refuse a size request
- 261223 decided T117: HYPER-16 T117: the catalog pairing on-accent/positive never warned, because the contrast check drew no positive fill. Added src/hyper-screens.mjs to touches and draw the positive fill like the accent fill (alt: list the pairing without a warning)
- 261223 decided T112: HYPER-21 T112: 알림과 결과 카드가 겹칠 때 → 더 새 버전이 나오면 지난 done·failed 결과 대신 새 알림을 보인다. 업그레이드가 실제로 돌면 그 기기의 닫은 기록을 지워 결과가 다시 보인다. keep·drop 대기 카드는 닫을 수 없고 헤더 업데이트 버튼은 남아 누르면 거절 이유를 보인다 (alt: 대기 카드도 닫기 / 대기 중 버튼 숨김)
- 261223 decided ARCH-21 T118: How the proxy tells the private network's addresses apart and where that is injected → ask the private network client for its own addresses (no administrator rights), injected through hyper-domain deps and passed to configure as a list (alt: interface name tailscale0 | address ranges 100.64.0.0/10 and fd7a:115c:a1e0::/48) ← other networks and providers use the same ranges and an interface can be renamed; a client that reports nothing leaves today's listen-on-every-address behaviour
- 261223 decided ARCH-21 T120: When the listening addresses are worked out again after the server's addresses change → at domain connect and at each server start, rewriting and restarting only on a difference (alt: a timer that watches the interfaces | only at connect, the owner reconnects) ← no background watcher and no administrator command while nothing changed; an address that changes while the server runs is picked up at the next start
- 261223 decided ARCH-21 T118: A server with no public address of its own (behind NAT) → no special case: the proxy listens on every own address outside the private network, loopback included, and the DNS record step still refuses a server without a public interface address as today (alt: listen on public addresses only | add a way to enter the outside address) ← keeps today's behaviour and the request asks for no change there
- 261223 decided HYPER-6 T119: What the port-in-use reason carries and how it is collected → listening addresses on port 443 from ss without sudo, with the program name only where ss shows it unprivileged, at most 6 entries; a failed connect run shows only the failing step's own notice so the firewall notice is dropped (alt: sudo ss for every program name | name the private network client by guess | suppress the firewall notice for this one error only) ← no administrator diagnosis, and no connect failure is caused by the provider firewall since issuance is by DNS and the probe is loopback
- 261223 suggest ARCH-21: T120: the server can start before the private network client reports its addresses (the hyper unit does not wait for it). The refresh then sets the proxy to every address, as for a server that has not joined, until the next start. Decide whether a start should keep the written addresses when a client is installed but reports none.
- 261223 decided ARCH-21: T121: at server start, should a private-network client that reports no address widen the proxy to every address? Chosen: no, keep the written configuration; only connecting a domain widens it (ARCH r18). Alternative: widen after N silent starts or on a confirmed not-joined status. Reason: the client often answers late after a boot, and widening takes port 443 of the control address (HYPER-5); a server that really left reconnects the domain.
- 261223 decided T122: T122 gate repair: how does the suite stay off the accounts of the hyper server it runs on? Chosen: accounts.mjs reads the shared sign-in location from GUSTA_SHARED_SIGN_INS when set, and the test preload names a missing one. Alternatives: inject a place into every caller (child CLIs cannot take it), or patch fs in a preload (hides the boundary). The variable grants no rights: folder owners still decide. Revert by removing the variable.
- 261223 decided ARCH-18: 업그레이드 뒤 프로젝트 사용자가 읽을 GUSTA 사본을 어디에 둘까 → 선택: 기존 root 소유 사본(/opt/gusta-hyper)을 서버가 시작할 때마다 실행 버전으로 갱신하고 invoke·세션이 그 사본만 쓴다(T123). 대안: 업그레이드 명령이 설치 때 복사(이미 설치된 0.25.1의 업그레이드 명령은 못 고침), 버전별 사본 여러 개. 이유: 기존 보안 규칙(root만 바꿀 수 있는 사본) 안에서 해결되고 되돌림에도 같은 경로가 동작한다.
- 261223 parked ARCH-18: 서비스 사용자 홈(.local/share/gusta/versions)의 권한을 넓혀 프로젝트 사용자가 읽게 하는 방법은 보안 정책 변경이라 적용하지 않았다. T123은 권한을 넓히지 않고 root 소유 사본으로 해결한다. 홈 권한을 바꾸려면 /gusta sketch에서 정한다.
- 261223 decided ARCH-19: 프로젝트 사용자가 새 버전을 못 읽는 승격을 어떻게 막을까 → 선택: prod 시작 검사에 프로젝트 사용자로 실행 버전을 한 번 부르는 호출을 넣어 실패하면 기존 자동 되돌림을 탄다(T124). 대안: doctor 경고만. 이유: 방이 실행 상태를 못 읽고 Stop이 실패하는 상태로 남지 않는다.
- 261223 decided ARCH-13: 작업 중(턴 진행 중) 보낸 메시지 전달 시점 → 선택: 즉시 대화에 '대기'로 보이고 현재 턴이 끝나면 보낸 순서대로 한 번에 다음 턴으로 전달, 전달 전 철회 가능, Stop해도 유지(T125). 대안: 진행 중인 세션에 바로 주입. 이유: 턴 중간 입력을 받는 도구가 일부뿐이라 도구마다 동작이 달라진다.
- 261223 decided ARCH-13: 백그라운드 실행(Yammy·work run) 중 보낸 메시지 → 선택: 바로 턴을 시작하되 실행의 현재 상태와 '아직 실행 중·결과 없음'을 함께 실어 주고, 조정자는 두 번째 실행을 시작하지 않으며 요청하면 실행을 멈춘다. 승인(/approve)은 실행 중 계속 거절(T126). 대안: 실행이 끝날 때까지 대기열(몇 시간 잠김과 같아 요청과 어긋남). 이유: 기존 잠금의 이유(결과 없이 행동)를 상태 전달로 지킨다.
- 261223 decided ARCH-13: 실행 상태를 읽지 못하는 방 → 선택: 띠에 상태 대신 이유를 보이고 계속 읽으며, Stop 실패도 이유를 말하고, 소유자가 그 띠를 닫을 수 있다(닫아도 아무것도 멈추지 않고 대화에서 그 실행만 뗀다)(T126). 대안: 일정 횟수 실패 뒤 자동 해제. 이유: 실행이 실제로 돌고 있을 수 있어 자동으로 떼지 않는다.
- 261223 decided HYPER-2: 로비의 넘김(hand-over)이 작업 중인 방에 올 때 → 선택: 지금처럼 보내지 않고 로비가 방 상태를 알린다(이유 문장만 개정). 대안: 소유자 메시지처럼 대기·전달. 이유: 요청은 소유자가 방에서 직접 보내는 채팅이고, 로비 넘김까지 바꾸면 요청 밖의 큰 변화다.
- 261223 decided HYPER-23: 작업 중에도 보내기를 쓰려면 Stop 위치 → 선택: 보내기 버튼 옆에 Stop을 항상 두고 턴이 없으면 흐리게(T128), 실행 띠는 입력 상자 위. 대안: 보내기 자리에 Stop을 두고 길게 눌러 전환. 이유: '도구는 상태에 따라 나타나거나 움직이지 않는다'는 기존 규칙.
- 261223 decided ARCH-16: 사용량이 안 나오는 계정 → 선택: 도구가 자격 증명을 읽지 않고도 주는 수치(세션 이벤트·도구 자체 명령)를 모든 도구·계정에 기록하고, 수치가 없으면 이유 둘 중 하나(로그인 뒤 보고 없음 / 도구가 수치를 안 줌)를 글로 보인다. 사용량만 읽으려고 세션을 돌리지 않는다. 출처는 T130이 측정하고 T131·T132가 구현. 대안: 계정마다 최소 세션을 돌려 읽기(쿼터 소비), 자격 증명으로 사용량 API 호출(ARCH-16 금지).
- 261223 decided ARCH-15: '하위 에이전트' 해석 → 선택: Chat 조정자가 CLI로 맡기는 세션(work scout·work run·리뷰어·loop 단위). T133이 실제 위임 여부를 재고 프롬프트·스킬의 걸림돌을 고치며 조정자가 띄운 세션을 답에 밝히게 한다. 대안: 도구 자체 subagent를 직접 띄우게 허용(agents 라우팅·사용량 기록을 우회해 채택 안 함).
- 261223 decided ARCH-15: '모델도 고를 수 있게' → 선택: 도구마다 맡김 세션용 모델 하나를 설정 agents-models로 고른다(시트 또는 대화에서 요청). 명시적 --model이 우선, 그다음 이 선택, 그다음 태스크 run:. 조정자 자신의 모델·probe·Yammy는 그대로(T134-T137). 대안: 역할별(워커/리뷰어/스카우트) 모델, 등급 상한만 지정.
- 261223 decided T123 ARCH-18 ARCH-19: 시작 때 갱신하는 root 소유 사본을 어디에 둘까 → 선택: 서버 자신의 첫 사본(/opt/gusta-hyper)은 그대로 두고, 다른 곳에서 도는 버전의 사본 하나를 /opt/gusta-hyper-running에 둔다. 대안: 계획대로 /opt/gusta-hyper를 덮어쓴다. 이유: 첫 설치의 prod unit은 /opt/gusta-hyper에서 직접 돌아, 덮어쓰면 승격 실패·undo 때 돌아갈 이전 버전이 사라진다. 갱신은 같은 복사 스크립트를 쓴다.
- 261223 decided T124: 시작 검사가 프로젝트 사용자 호출의 무엇을 통과로 볼까, doctor의 새 줄이 서버 시작을 막을까 → 선택: 사본이 돌려준 버전이 시작하는 버전과 같아야 통과하고(옛 사본이 남은 경우를 잡는다), project-runtime 줄은 시작을 막지 않는다. 대안: 호출 성공만 확인, 시작 차단. 이유: 서버 시작이 사본을 갱신하므로 막으면 갱신 기회가 없다.
- 261223 suggest T124: test/hyper-doctor.test.mjs의 첫 테스트(status probes)는 이 서버에서 T124 이전 커밋 38b10df3에서도 실패한다(claude auth status --json 탐색이 한 번 더 나온다). 최종 관문 전에 테스트가 기기의 계정 상태를 읽지 않게 격리하기를 추천.
- 261223 decided T133 ARCH-15: Chat 조정자가 탐색을 맡기지 않는다(대화 5개·요청 턴 10개에서 work scout 0회, 직접 소스를 읽은 턴 3개) → 선택: 읽기 전용 탐색 하나는 승인 없이 띄우고, 둘 이상의 탐색·구현·리뷰는 지금처럼 범위를 밝히고 승인을 기다린다. 이유: ARCH-15의 '필요할 때 띄운다'와 맞고 비용은 세션 하나로 묶인다. 대안: 모든 탐색에 승인 유지, 구현까지 승인 없이 시작.
- 261223 suggest T133: skills/gusta-start/references/session.md 19행과 src/loop-control.mjs LAUNCH_WAIT가 loop를 도구의 백그라운드 명령으로 띄우게 하고 --detach는 알림이 올 때만 쓰게 한다. Chat 턴의 도구 프로세스가 끝나면 그렇게 띄운 loop도 죽는다. 측정: Chat에서 시작한 loop 4회 중 --detach 없는 3회에서 1회가 시작 80초 뒤 supervisor exited로 끝나 다음 대화가 다시 시작했다. 제안: Chat 조정자(GUSTA_CHAT_PROGRESS가 있는 턴)는 loop를 항상 --detach로 띄우게 한다.
- 261223 suggest T133: 서버에 프로젝트를 추가할 때(src/hyper-projects.mjs) 프로젝트 사용자의 Git 사용자 정보를 확인하지 않아, 맡기기 직전에 막힌다. 측정: 일을 맡긴 대화 4개 중 2개가 user.name·user.email 없이 시작했다. 하나는 vibe session open이 거절돼 답을 한 번 더 기다렸고(구현 시작이 한 턴 늦어짐), 다른 하나는 조정자가 임시 작성자 이름을 만들어 썼다. 제안: 프로젝트 추가나 방을 열 때 작성자 정보를 확인하고 소유자에게 한 번 묻는다.
- 261223 decided T134 ARCH-15: T134: 맡김 세션 모델 선택을 어디에 적용할지 → 선택: 라우터를 부르는 loop·work run·일회성 세션 호출부 3곳까지 touches를 넓혀 도구를 고정한 실행에도 적용하고, 고른 도구 순서는 바꾸지 않는다. 지원 에포트가 모두 run:보다 높으면 가장 낮은 것을 쓴다. 대안: 라우터만 고치고 호출부는 후속 태스크로 분리(도구를 고정한 실행에서 설정이 무시됨).
- 261223 suggest T137: T137 touches와 T136 touches가 모델 선택 값을 나르는 파일을 빠뜨렸다: VS Code는 vscode/chat/host.cjs(setup 결과·saveSetup 프레임이 models·model을 버린다)와 view/setup.js, 웹은 hyper/src/app/store.ts(saveSetup 프레임)와 chat/reduce.ts(타입). 착수 전에 touches를 넓힌다. 필드 계약은 T135 result.
- 261223 decided ARCH-13: 턴 진행 중 보낸 슬래시 명령(/gusta-yammy·/share 포함) 처리 → 선택: 대기시키지 않고 이유를 알림으로 말하며 거절, 일반 메시지만 대기한다. 승인 대기 중인 제안이 있으면 대기 메시지는 결정 뒤에 전달한다(T125). 대안: 명령만 따로 순서대로 실행. 이유: 대기 메시지는 한 메시지로 합쳐 전달하므로 합치면 명령으로 인식되지 않는다.
- 261223 decided ARCH-13: 실행 중 열린 제안 처리 → 선택: 승인만 거절하고 취소는 받는다. Stop이 실패한 실행에도 띠 닫기를 허용하며 run 프레임에 stopFailed로 알린다. 턴 중 새 실행이 보고되면 기존 실행이 끝났는지 다시 읽고, 아직 실행 중이면 기존 것을 유지하고 알린다(T126). 대안: 취소도 거절. 이유: 열린 제안은 모든 메시지를 막아 대화가 다시 잠긴다.
- 261223 decided HYPER-23: T128: 중지가 흐린 이유를 어디에 보이나 → 도구 줄 가운데 한 줄에 "중지할 응답이 없습니다", 음성 상태·음성 불가 이유가 있을 때는 그것이 우선하고 중지 이유는 버튼 설명(스크린리더)으로만 남긴다 (alt: 이유를 화면에 보이지 않고 접근성 설명만 | 누를 때만 표시). 이유: HYPER-23이 꺼진 이유를 그 줄에 두고 줄은 하나다
- 261223 decided T137: T137 touches를 넓혔다(setup.js, style.css, host.cjs, view·chat 테스트): 시트 코드와 모델 필드 전달이 거기 있어 main.js·index.html만으로는 완료기준을 못 채운다. 대안: 별도 태스크로 분리
- 261223 suggest T137: 시트에서 모든 프로젝트에 모델만 저장해도 saveSetup이 yammyLevel을 필수로 받아 현재 프로젝트 값이 전역에 쓰인다. yammyLevel을 선택 값으로 바꾸는 후속 태스크 후보(src/chat-setup.mjs, host.cjs, setup.js, 웹 T136).
- 261223 decided T130: T130: claude -p /usage 를 사용량 출처로 볼지 → 선택: 모델을 부르지 않고 세션 파일을 남기지 않으므로(측정) ARCH-16의 도구 명령으로 보고 T131 후보로 기록, 이 확인을 위해 몇 번 실행. 대안: 세션 이벤트만 쓰기(두 번째 계정은 배정 전까지 수치 없음).
- 261223 suggest T132: T131 후속(touches 밖이라 남김): (1) T132의 에이전트 시트가 이유를 보이려면 src/chat-setup.mjs readSetup이 tools[].usageReason을 넘겨야 한다. T132 touches에 추가 권장. (2) gusta agents 글 출력(bin/gusta.mjs)의 '모름'을 이유로 바꾸고 docs/cli.md 표에 usageAt·usageReason을 적는다. (3) ARCH-16의 '모든 세션이 기록'과 달리 preflight probe·터미널 대화형 세션·command 어댑터는 사용량을 기록하지 않는다. (4) /usage 명령으로 읽은 수치는 로비 기록에만 남아 프로젝트 loop 라우팅에는 닿지 않는다.
- 261223 decided T132: 시트에 이유를 보이려면 src/chat-setup.mjs가 usageReason을 넘겨야 함 → touches에 chat-setup.mjs·sheet.ts·테스트 2개를 추가 (alt: 시트는 이유 없이 두고 주차)
- 261223 suggest T136: saveSetup 는 yammy-level 을 항상 쓴다. 방에서 모델만 저장해도 현재 값이 프로젝트에 고정되고, 모든 프로젝트를 고르면 프로젝트 값이 전역에 덮인다. 바뀐 때만 쓰도록 src/chat-setup.mjs 와 두 sheet 에서 yammyLevel 을 선택 필드로 바꾸는 태스크를 권한다
- 261223 decided HYPER-27: 룸의 새 세션은 로비의 "새 대화"와 같은 것으로 읽었다: 같은 아이콘·자리(헤더 오른쪽 끝)·확인 시트, 페어링된 기기면 누구나, 턴·실행 중에는 흐리게 두고 서버가 거절. 이전 대화는 지우지 않고 보존하되 화면에 목록·되돌아가기는 두지 않았다. 대안: 룸에 이전 대화 목록과 전환을 둔다(시작 대화가 보여 준 해석의 "오갈 수 있게"). 이유: 요청은 로비에 있는 기능을 프로젝트에도 달라는 것이고, HYPER-24가 로비에 대화 목록을 두지 않기로 했으며, 목록·전환은 새 공개 계약(라우트 2개)과 보존 기간(HYPER-25 미정, 이번에 룸 대화까지 포함)에 걸린다. 바꾸려면 /gusta sketch.
- 261223 decided HYPER-28: Yammy 버튼의 "계층"은 SETTINGS yammy-level의 누적 범위 다섯 단계로 읽었다. 고른 시간·범위는 그 실행에만 적용하고 프로젝트 설정은 바꾸지 않는다(저장된 값보다 넓은 범위도 고를 수 있다). 대안: 고른 값을 설정에 저장 / 저장된 범위 이하만 고르게 한다. 이유: 설정은 시트의 Save나 소유자의 요청으로만 바뀐다(ARCH-9·ARCH-14), 범위는 실험 상한일 뿐이고 후보는 여전히 소유자가 골라야 반영된다. 이를 위해 vibe yammy open에 --level을 더한다(T143).
- 261223 decided HYPER-28: Yammy 버튼의 시간은 1·2·4·8시간 중 고르고 프로젝트의 yammy-hours를 먼저 선택해 둔다(네 값에 없으면 선택지로 더한다). 마감은 시작 시각+그 시간이다. 대안: 숫자 직접 입력 / 다른 간격. 이유: 폰에서 한 번 눌러 고르기 쉽고, 기존 --hours가 실행별 마감을 이미 정한다.
- 261223 decided HYPER-28: Yammy 버튼은 룸 헤더의 새 대화 아이콘 바로 앞 "Yammy" 글자 버튼으로 두고, 확인하면 시간·범위·텍스트를 담은 /gusta-yammy 메시지 하나를 소유자 메시지로 룸에 보낸다(새 서버 라우트 없음). 텍스트는 Yammy가 볼 초점이고 비워도 시작한다. 턴·실행 중에는 흐리게 두고 이유를 보여 주며 보내지 않는다. 권한은 메시지를 보낼 수 있는 페어링된 기기 전부다. 로비에는 버튼이 없고, 직접 /gusta-yammy를 입력하는 경로는 그대로다. 대안: 전용 서버 라우트로 실행을 직접 연다. 이유: 한 대화=한 세션(ARCH-12)이라 실행이 대화에 남아야 하고, 띠·중단·요약 카드(ARCH-13)를 그대로 쓴다.
- 261223 decided HYPER-27: 새 대화 뒤에도 답하지 않은 작업 묶음 질문은 프로젝트 상태라서, 다음 메시지로 엔진이 열리면 작업방에 다시 보인다 → 선택: 그대로 둔다(T141). 대안: 새 대화에서는 숨긴다. 이유: 숨기면 그 답을 기다리는 작업이 조용히 멈춘다.
- 261223 suggest ARCH-5: test/editor-chat.test.mjs 8개와 test/vibe-yammy.test.mjs의 headless scout 1개가 이 프로젝트 세션 환경에서 base b9826702의 깨끗한 사본에서도 실패한다. 최종 관문에서 다시 보고, 남으면 실행 환경 의존을 고치는 태스크를 만든다
- 261223 decided HYPER-28: T144: setup 응답이 안 올 때와 작업 중 판정 → 선택: 60초 뒤 시트에 실패 이유를 보임, 작업 중 판정은 T142와 같은 isWorking (대안: 무한 대기 / isSendBlocked). 이유: 완료기준이 미도착 이유 표시를 요구하고, isSendBlocked는 대기 메시지를 받는 서버에서 꺼지지 않는다
- 261223 decided T145: 방 알림 표시 방식(HYPER-29@r12, T145): 요청은 "바텀시트나 모달"까지만 정함 → 바텀시트로 정함(대안: 가운데 모달). 이유: 웹 클라이언트가 이미 쓰는 시트 부품(새 대화 확인, Yammy)과 같고 한 손 사용에 맞으며 부품을 새로 만들지 않음. 여는 방법: 로비 대화 위 한 줄(알림 수 표시)을 누르면 열림, 스스로 열리지 않음(대안: 알림이 오면 자동으로 열기, 로비 들어올 때 펼친 채 두기). 이유: 자동으로 뜨면 대화와 입력창을 가림. 닫기: 닫기 버튼, 바깥 누르기, Escape. 방, 보고서, 계정 링크는 그 화면을 열고 시트를 닫으며 미리보기 링크는 시트를 둠. 알림이 많으면 시트 안에서 스크롤. 업데이트 알림(HYPER-21)은 시트에 넣지 않고 로비에 그대로 둠. 바꾸려면 /gusta sketch.
- 261223 decided T145: 업그레이드 보고 목록·항상 허용 목록도 같은 24dvh 상한을 써서 긴 항목이 잘릴 수 있음 → 상한을 50dvh로 올림, 시트로 옮기지는 않음 (대안: 상한 제거, 그대로 둠). 이유: 상한을 없애면 긴 보고가 로비 대화와 입력창을 밀어냄. 브라우저로는 확인하지 않음
- 261223 decided HYPER-20: 턴이 시작한 업그레이드가 서버를 재시작하면 답이 사라지는 문제의 방식: 서버를 재시작하는 이동(버전 승격·되돌리기)은 로비가 답하는 동안 기다렸다가 답이 끝나면 시작한다(추천, 소유자 승인). 대안: 턴에서는 업그레이드를 거절하고 버튼으로 안내 / 끊긴 턴을 재시작 뒤 표시만. 이유: 턴이 답을 마치고 결과는 재시작 뒤 로비가 보여 준다
- 261223 decided HYPER-20: 기다림 상한: 로비 답을 최대 10분 기다린 뒤 이동하고 그 턴은 끊긴 것으로 끝낸다. 대안: 상한 없이 기다림 / 더 짧게(2분). 이유: 끝나지 않는 턴이 버전을 영영 막으면 안 되고, 관리 작업 한 턴은 대개 10분 안에 끝난다
- 261223 decided HYPER-20: 방(프로젝트) 턴은 이동을 막지 않고 재시작 때 끊긴 것으로 끝낸다. 프로젝트 실행(Yammy·작업 묶음·loop)은 기존 HYPER-9대로 계속된다. 대안: 모든 방의 턴도 기다림. 이유: 방은 동시 작업 수 제한이 없어(HYPER-14) 기다리면 이동이 무기한 밀리고, 방은 업그레이드를 시작할 권한이 없다
- 261223 decided HYPER-20: 기다림 대상은 누가 시작했는지와 무관하게 로비가 답하는 중인 모든 재시작 이동이다(업그레이드 버튼·keep·되돌리기 포함). 로비가 답하지 않으면 버튼 동작은 그대로 즉시 이동. 대안: 그 턴이 시작한 이동만 기다림. 이유: 명령이 어느 턴에서 왔는지 가리지 않아도 되고, 버튼을 누른 순간 답하던 로비 턴도 보호된다
- 261223 decided HYPER-9: 서버 정지·재시작 때 열려 있던 로비·방 턴은 에이전트 프로세스와 함께 끝내고, 다음 시작 뒤 끊긴 것으로(이유와 함께) 보여 준다. 대안: 재시작 뒤 턴을 이어서 다시 실행. 이유: 관리 명령을 두 번 실행할 위험이 없고 소유자가 다음 메시지로 이어 갈 수 있다
- 261223 decided T146 HYPER-9: 서버가 멈출 때 로비 턴의 남은 프로세스를 어떻게 끝낼까 → 선택: 서버가 턴의 도구 종료를 기다리고, prod unit을 KillMode=mixed(정지 제한 30초)로 바꿔 죽은 서버의 것까지 끝낸다. dev·watcher unit은 그대로다. 대안: KillMode=process를 두고 정지 때만 끝낸다(서버가 강제 종료되면 남는다). 이유: 방의 턴과 실행은 별도 시스템 unit이라 영향이 없다. 로비가 서비스 없이 뒤에 띄운 프로세스는 서버와 함께 끝난다.
- 261224 suggest T147: gusta-hyper references/screens.md의 업그레이드 3번과 주인의 답에 새 출력 Not yet(로비 답이 끝나면 prod 이동)을 추가한다 → 관리자는 이동을 기다리거나 다시 실행하지 말고 답을 마친다. T147 touches 밖이라 고치지 않았다
- 261224 decided HYPER-33 T151: 외부 세션이 명령한 방의 '항상 허용' 정지는 언제 끝나나? → 신뢰 기기가 그 방에서 새 대화를 시작할 때만 끝난다. 외부 세션 종료와 서버 재시작 뒤에도 남는다 (대안: 그 턴과 run이 끝나면 해제). 이유: 요청문이 출처가 섞이면 안전한 쪽으로 정했고 대화 맥락에 외부 입력이 남는다. 프로젝트 세션은 한 채널·한 사용자라 요청 출처를 가릴 수 없어 표시는 방 단위다
- 261224 decided HYPER-32 T150: 범위 밖 방을 외부 로비에 보일까? → 보이지 않는다. 목록·알림·preview·이벤트 어디에도 없다. '전체'는 승인 시점에 등록된 프로젝트이고 뒤에 추가된 프로젝트는 범위 밖이다 (대안: 범위 밖 방도 이름과 상태만 표시). 이유: 허용 목록 밖은 닫는다는 요청 원칙, 프로젝트 이름 노출 방지
- 261224 decided HYPER-32 T150: 외부 세션에 보일 알림 종류는? → 범위 안 방의 완료·질문·중지·preview 실패·권한 요청만 (대안: 계정 전환·로그인 만료·서버 알림도 표시). 이유: 계정과 서버는 요청문이 외부에서 막은 영역이다
- 261224 decided HYPER-32 T150 T158: 외부에서 preview 열기·닫기와 소유자 테마·화면을 허용할까? → preview는 주소 목록만 보고, 테마와 소유자 화면은 제공하지 않아 기본 모습으로 보인다 (대안: 열기·닫기 허용, 테마 제공). 이유: 요청문은 Preview 확인만 허용했고 화면 동작은 막았다
- 261224 decided HYPER-31 T149: 외부 코드 입력 빈도 제한의 값과 기준은? → 서버 전체 분당 10회, 넘으면 비교 없이 거절 (대안: 접속 주소별 제한). 이유: 외부 리스너는 프록시 뒤 loopback이라 주소별 제한은 전달 헤더를 믿어야 한다
- 261224 decided HYPER-31 T149: 확인번호 형식과 승인 대기 시간은? → 서버가 따로 만든 무작위 6자리, 승인 대기 2분 (대안: 코드에서 유도한 번호, 대기 무제한). 이유: 코드와 무관해야 먼저 입력한 타인의 화면과 구분되고, 코드 만료와 같은 길이가 이해하기 쉽다
- 261224 decided HYPER-31 T149 T155: 외부 코드 발급 화면의 기본값은? → 범위는 선택 없음, 로비 대화 열람 꺼짐, 시간 30분. 새 코드를 발급하면 이전 코드는 폐기된다 (대안: 전체 프로젝트·1시간 기본). 이유: 가장 좁은 쪽을 기본으로 둔다
- 261224 decided HYPER-31 T152 T157: 미사용 15분에서 사용으로 치는 것은? → 허용된 명령, 보고서 열기, 실제 터치·키 입력 때 분당 1회 보내는 touch 요청 (대안: 명령만 인정). 이유: 읽기만 해도 사용이다. 타이머·이벤트 스트림·재연결·페이지가 스스로 보내는 요청은 연장하지 않는다
- 261224 decided HYPER-31 T158: 외부 기기에 무엇을 남기나? → 세션 쿠키만 남긴다. 초안 저장·오프라인 사본·홈 화면 설치가 없다 (대안: 초안 저장 유지). 이유: 남의 기기일 수 있는 임시 세션이다
- 261224 decided ARCH-22 T153 T154: 외부 호스트의 DNS 토큰과 인증서는? → 자체 토큰 파일과 그 호스트 이름만 담은 인증서 (대안: preview 토큰 공유, 상위 도메인 와일드카드). 이유: 요청문이 preview와 독립된 연결·해제를 정했고 와일드카드는 서버가 쓰지 않는 이름까지 인증한다. 한계: 호스트 이름이 인증서 공개 로그에 남는다
- 261224 decided ARCH-22 T154: 외부 호스트 연결 방법은? → 고정 명령 gusta hyper external connect·disconnect·status와 Settings 화면, 수동은 hyper-external-host 설정과 소유자 프록시 (대안: 도메인 명령에 옵션 추가). 이유: preview와 독립이다. preview base 아래 이름과 hyper-hosts 이름은 외부 호스트로 거절한다
- 261224 decided ARCH-22 T149 T152: 외부 페이지 구분과 세션 목록 알림 방식은? → 같은 빌드가 /api/session의 plane 값으로 외부 페이지를 구분하고, 세션 목록은 데이터 없는 external 이벤트 뒤 다시 읽는다 (대안: 별도 빌드, 이벤트에 세션 정보). 이유: 빌드 하나를 유지하고 저널 파일에 세션 정보를 남기지 않는다
- 261224 decided HYPER-31 T149: 승인 전 요청이 남은 채 새 코드를 발급하거나 코드를 취소하면? → 그 요청도 함께 끝낸다. 대기 중에는 외부 페이지에서 나가도 끝난다 (대안: 요청은 2분 만료까지 남긴다). 이유: 요청은 이전 코드에 속하고, 소유자가 버린 코드로 세션이 열리면 안 된다
- 261224 suggest HYPER-5 T152: 미리보기로 열 수 없는 서버 자신의 포트 목록(src/hyper-previews.mjs의 isOwnPort)에 hyper-external-port가 없다. T149 touches 밖이라 고치지 않았다. 외부 리스너가 생기는 T152에서 키 하나를 더하기를 추천
- 261224 decided HYPER-32 T150: 외부 세션의 decision 프레임은 무엇까지 통과하나? → 방에 대기 중인 제안이 reply(작업자 질문의 답)나 stop(계획 실행 중단)일 때만. 프레임에는 id와 예/아니오뿐이라 대기 중인 제안을 함께 받아 판단하고, 없거나 모르는 제안은 거절한다. 빈 id의 거절 프레임은 클라이언트가 남은 첨부 이미지를 버리는 용도라 통과시킨다 (대안: stop 제외, 빈 id도 거절). 이유: 엔진의 제안은 이 두 가지뿐이고 중지는 HYPER-32가 허용한다. 빈 id를 막으면 이미지 재전송이 실패한다
- 261224 decided HYPER-32 T150: 외부 세션이 채팅에 입력하는 명령과 방 프레임의 필드도 거를까? → 거른다. /config·/agents와 모르는 명령은 거절하고, 방·로비 프레임은 이름을 적은 종류와 필드만 보낸다. 계정 이름·도구·모델·권한 모드·설정 제안·설정 창 응답은 빠진다 (대안: 프레임 종류와 방 범위만 검사). 이유: /config는 외부 호스트와 preview 도메인을 출력하고, 실패한 응답 프레임에는 계정 이름이 실린다. 둘 다 HYPER-32가 막은 정보다
- 261224 decided HYPER-33 T151: 표시가 바뀔 때 화면은 어떻게 아나? → 요청 없는 rights 이벤트 {project, external}를 한 번 보낸다 (대안: 다음 요청 때까지 기다린다). 프로젝트 폴더가 바뀌면 허용 목록은 지우고 표시는 남긴다. 이유: 방의 대화가 이어져 외부 입력이 남는다
- 261224 suggest T152 HYPER-33: 외부 메시지가 방이 열리기를 기다리는 동안 신뢰 기기가 새 대화를 시작하면 표시가 지워진 새 대화에 그 메시지가 들어갈 수 있다. T152는 방이 메시지를 엔진에 넘기기 직전에도 markExternal을 부르는 편이 안전하다
- 261224 decided T152 HYPER-31: 승인 전 로그아웃과 외부 세션의 상태 답에 무엇을 담나? → 대기 중인 쿠키의 로그아웃은 받아 요청을 끝낸다(쿠키가 없거나 죽었으면 401). /api/session은 범위를 프로젝트 이름과 함께, 길이를 분으로 답한다 (대안: 대기 중 로그아웃도 401, 범위를 id로만). 이유: 대기 중 나가면 요청도 끝난다는 T149 결정과, 외부 페이지가 범위와 길이를 보여야 한다는 HYPER-31을 따른다
- 261224 decided T154: 손으로 정한 외부 호스트 이름이 있을 때 connect·disconnect는? → 둘 다 거절하고 해제 명령을 알린다 (대안: 도메인처럼 --replace로 바꾸기). 이유: 손으로 만든 채널은 소유자 것이고 실패 때 설정이 항상 비워진다. 해제 때 설정은 리스너를 닫은 직후 비운다 (대안: 맨 끝). 이유: 도중에 멈춰도 다음 시작에 다시 열리지 않는다
- 261224 suggest SITE-7: 하이퍼 장소 사진(T164)은 화면 문구가 영어(클라이언트 기본 언어)이고 mock 대화가 한국어라 두 페이지 모두 두 언어가 섞입니다. 영어 대화 데이터를 hyper/src/mock에 더하고 다시 찍는 후속 태스크를 만들 수 있습니다.
- 261224 decided T165: README 네 번째 장소 이름: 웹사이트 패널 제목은 Hyper server·하이퍼 서버, 탭은 Hyper. 완료기준에 적힌 Hyper·하이퍼를 따름(대안: 패널 제목과 일치)
- 261224 decided T157: T157: 로그아웃 요청이 서버에 닿지 않으면? → 코드 화면으로 넘기지 않고 세션 화면에 남긴다(store.logout()이 false, 버튼과 실패 표시는 T158) (대안: 화면만 비우고 로그아웃한 것처럼 보이기). 이유: 남의 기기에서 세션 쿠키가 살아 있는데 나간 것으로 보이면 안 된다
- 261224 decided HYPER-28: T158: 외부 세션의 Yammy 시트는 서버가 setup 프레임을 거절해 프로젝트 설정을 읽지 않는다 → 다섯 범위를 모두 보이고 가장 좁은 performance·1시간을 선택해 둔다 (대안: 서버가 외부에 yammy 설정만 답하게 넓힌다). 이유: HYPER-32는 외부에 설정을 주지 않는다
- 261224 suggest T160: README.ko.md의 hyper 절은 아직 두 평면만 적고 외부 접속을 언급하지 않는다. T160 touches 밖이라 고치지 않았다. README.md의 Three planes 불릿과 같은 문장으로 맞추기를 추천
- 261224 decided ARCH-23: 선택지를 조정자가 어떻게 넘기나 → 답 끝의 표시된 텍스트 블록(모든 도구·읽기 전용·로비에서 동작) (alt: 턴 진행 폴더의 파일 | 도구의 질문 기능)
- 261224 decided ARCH-23: 선택 버튼의 범위 → 하나만 고르기, 선택지 2~6개·각 80자, 마지막 메시지일 때만 누름, 답한 뒤 고른 값 표시, /로 시작하는 선택지는 버튼으로 만들지 않음 (alt: 여러 개 고르기 | 상한 없음)
- 261224 decided ARCH-23: 터미널 Chat의 선택지 → 번호 목록으로 보이고 직접 입력 (alt: 키로 고르는 메뉴)
- 261224 decided ARCH-13: 실행 중 입력을 받는 도구 → Claude만(2.1.357 실측). Codex·agy는 이 서버에 없어 재지 못했고 공개 문서도 이번에 열람하지 못해 지금처럼 대기 (alt: Codex app-server 연동을 새로 만들기)
- 261224 decided ARCH-13: 바로 전달된 메시지의 표시 → 전달함, 세션이 읽으면 읽음. 철회 불가, 읽기 전에 턴이 멈추면 대기로 돌아감 (alt: 표시 없음 | 전달 전 유예 시간)
- 261224 decided ARCH-13: /gusta-yammy 턴 중 메시지 → 지금처럼 대기, 턴이 끝난 뒤 실행 중에는 지금처럼 바로 새 턴 (alt: Yammy 턴에도 바로 전달)
- 261224 parked HYPER-6: 미리보기 serve 명령이 127.0.0.1 밖(0.0.0.0 등)에 바인드하면 start가 거절할지 경고할지는 보안 정책이라 소유자 결정이 필요. 지금은 안내 문장만 넣음. 추천: 거절
- 261224 suggest ARCH-23 HYPER-10: 방의 마지막 답에 선택 버튼이 있으면 방 목록에서 답이 필요한 방으로 올리기. 지금은 방 상태를 바꾸지 않음
- 261224 suggest ARCH-13: Codex와 agy가 설치된 기기에서 실행 중 입력이 되는지 재고, 되면 바로 전달에 포함하기
- 261224 suggest T168: hyper 프로젝트 세션 안에서는 tui-coordinator(agy 계정 1건)·hyper-lobby(계정 선택 8건, 파일 제한시간까지 대기) 테스트가 변경 전 base에서도 실패함 → 테스트가 세션의 GUSTA_* 환경과 프로젝트 역할을 격리하도록 고치는 태스크 추천
- 261224 decided ARCH-13: /share 턴 중 보낸 메시지 → 선택: 바로 전달하지 않고 대기(T169). 대안: 바로 전달. 이유: /share 턴은 대화 기록에 저장되지 않아 전달한 메시지와 답이 기록에서 사라진다.
- 261224 decided ARCH-13: 턴의 메시지 합이 24,000자를 넘게 되는 턴 중 메시지 → 선택: 넘기지 않고 지금처럼 대기, 대기 합계 한도와 알림은 그대로. 비밀 값이 든 메시지는 알림으로 거절(T170). 대안: 넘는 메시지를 바로 거절. 이유: 지금도 긴 턴 중의 메시지는 대기하므로 거절하면 보낼 수 있던 메시지를 잃는다.
- 261224 suggest ARCH-13: 웹의 보내기 전 24,000자 검사(hyper/src/app/store.ts)가 아직 읽지 않은 전달 메시지도 합산하게 하기 (지금은 그 경계에서 엔진이 거절하고 입력칸은 이미 비워짐)
- 261224 suggest T182: T182 follow-up (ARCH-25): sessions that start outside a repository command still get no GUSTA author where Git has none — a TUI session in another folder than the one gusta started in (including right after gusta new), editor chat for another folder, the lobby and rooms of a development run. The lookup belongs at the session launch: src/orchestrator.mjs terminalSession and src/tui-coordinator.mjs direct spawn. Also: a TUI or editor chat started in a repository without an author keeps GUSTA's variables when it moves to a project that configures its own.
- 261224 decided T183: T183: 터미널 내장 대화(cliCoordinator 로컬 경로)는 GUSTA 작성자를 턴마다 채우되 알림은 내지 않는다. 대안: stderr 알림(전체 화면 TUI를 깨뜨림), TUI 종료 후 알림(배선 추가). hyper 방과 같은 동작이라 무알림을 택함. 알림이 필요하면 대화 프레임으로 내는 태스크를 /gusta sketch에서 만든다.
- 261224 decided ARCH-15 T184: `run:` 없는 맡김 세션의 난이도를 무엇으로 정하나 → 선택: 역할별 고정 시작점. 탐색은 중간 계열 medium, 비교 변형과 scaffold는 중간 계열 high, loop 단위(기획·수리)와 맞출 워커가 없는 리뷰어는 한 계열 위 high. 대안: 모두 중간 계열 high. 이유: 기획 단위가 놓친 것은 뒤의 모든 단위가 물려받고, 단순 탐색은 비싼 모델이 필요 없다.
- 261224 decided ARCH-15 T185: 조정자가 난이도를 어떻게 넘기나 → 선택: `--difficulty simple·normal·hard`(work scout, vibe ab). 대안: 모델·에포트를 직접 지정, 숫자 점수. 이유: 조정자는 질문의 난이도는 알지만 도구별 모델 이름은 몰라도 된다.
- 261224 decided ARCH-15 T185: 탐색이 빈손으로 끝나면 → 선택: 기존 상향 규칙(avoid)으로 다른 도구나 한 단계 위에서 한 번만 다시 돌린다. 중단·시간 초과·직접 고정한 도구는 제외. 대안: 실패만 알린다, 될 때까지 반복. 이유: 한 번은 싸고, 반복은 사용량을 끝없이 쓴다.
- 261224 decided ARCH-15 T186: 비교 도중 그 조합을 못 쓰게 되면 → 선택: 첫 세션의 도구·모델·에포트를 비교에 저장하고, 같은 도구의 다른 계정까지만 넘긴 뒤 이유와 리셋 시각을 알리고 멈춘다. 대안: 다른 도구로 이어 간다. 이유: 모델이 다른 변형끼리는 비교가 되지 않는다.
- 261224 decided HYPER-38 T188: 선택을 어디에 두나 → 선택: 서버에 로비 하나와 작업방마다 하나, 도구별로 따로 기억한다. 재시작·새 대화 뒤에도 남고 프로젝트를 지우면 사라진다. 대안: 기기별 저장, 프로젝트 SETTINGS, 도구 구분 없이 하나. 이유: 모든 기기가 같은 값을 보고, 한도로 도구가 바뀌었다 돌아와도 선택이 살아 있다.
- 261224 decided HYPER-38 T187: 모델을 바꾸면 세션은 → 선택: 같은 네이티브 세션을 새 모델로 이어 간다. 세 도구 모두 되는 것을 짧은 실행으로 확인했다(Claude Code 2.1.357, codex-cli 0.179.0, agy 1.6.4). 대안: 저장된 기록으로 새 세션. 이유: 저장된 기록은 최근 6턴뿐이라 맥락을 잃는다.
- 261224 decided HYPER-38 T187: 자동으로 되돌리면 어느 모델로 도나 → 선택: 도구 자신의 설정 모델을 모델 호출 없이 읽어 넘기고, 못 읽으면 마지막 모델로 계속하며 대화에 알린다. 대안: 모델을 안 넘긴다(Claude·Codex는 마지막 모델에 머문다), 새 세션을 연다(맥락을 잃는다).
- 261224 decided HYPER-38 T200: 모델 선택을 화면 어디에 두나 → 선택: 머리줄 제목 아래 줄에 지금 모델을 적고, 누르면 시트에서 고른다. 자동이면 마지막 턴의 모델도 도구가 알려 줄 때 함께 적는다. 대안: 머리줄에 버튼 추가, 머리줄 아래 새 줄, 입력창 도구 줄. 이유: 휴대폰 폭에서 자리를 더 쓰지 않고 Yammy 버튼을 옮길 여지를 남긴다.
- 261224 decided T189: <progress>를 hyper/src에 남기지 않는 완료기준 → touches 밖의 계정 사용량·업그레이드 알림도 공용 ProgressBar로 바꿨다 (alt: 두 곳은 남기고 완료기준을 계획 카드로 좁힘). 이유: 완료기준이 명시했고 바 모양이 하나로 모인다
- 261224 parked HYPER-37: T190 반영 뒤 소유자 확인: 휴대폰에서 새 대화·Yammy·설정 시트를 열고 닫을 때 부드러운지, 버튼을 누를 때 반응이 보이는지 확인한다. 세션에서는 브라우저를 띄우지 않아 관찰하지 못했다.
- 261224 decided ARCH-22 T208: 외부 페이지는 소유자의 누름·키 입력을 서버에 언제 알리나? → 처음은 바로, 그 뒤는 10초에 한 번, 마지막 조작은 늦어도 10초 안에(화면이 숨으면 바로) 알린다. 이유: 지금은 60초 안의 다음 조작을 버려 마지막 사용보다 최대 1분 일찍 끊긴다. 결과로 종료가 최대 10초 늦을 수 있다. 대안: 조작마다 전송(요청이 많음), 조작 시각을 함께 전송(정확하지만 복잡). 사용으로 세는 조작은 지금 구분 그대로라 마우스 휠로 읽기만 하는 것은 세지 않는다.
- 261224 decided HYPER-31 T209: 외부 세션의 끝을 어떻게 보여 주나? → 종료 시각 대신 "마지막 사용 후 30분이 지나면 끝납니다"처럼 규칙으로 보여 주고, 신뢰 기기 목록에는 시작 시각과 이 규칙을 둔다. 이유: 쓸 때마다 끝이 밀려 시각 표시는 곧 틀린다. 대안: 시각을 계속 갱신(주기적 조회나 이벤트가 늘어남).
- 261224 decided HYPER-34: 열린 턴 없이 엔진이 실패하면(방을 여는 중 등) 기기 알림을 보낼까? → 보내지 않고 로비 알림만 남긴다 (대안: 모든 엔진 실패에 보낸다). 이유: HYPER-34는 방의 턴이 실패할 때만 정했다. 알림은 절전 중인 휴대폰에도 바로 닿도록 긴급도 high로 보낸다
- 261224 decided T208: T208 full hyper check is assigned to the shared final gate; this unit runs affected deterministic tests and type checking (alternative: repeat the full suite here). This avoids duplicate integration work.
- 261224 decided T184: T184: 완료기준 밖 테스트 vibe-loop-limits·work-autopilot도 run: 없는 단위가 도구 기본 설정으로 돈다고 기대함 → 선택: 조합 이름만 새 기본값으로 고침(한도 흐름 기대는 그대로). 대안: 그 테스트의 태스크에 run:을 넣는다. 이유: 이번 결정이 바꾸는 같은 종류의 기대다. 함께 정함: --provider로 지정한 도구는 한도·로그인 기록과 상관없이 전처럼 돌고 모델·에포트만 채운다.
- 261224 suggest ARCH-15: ARCH-15 후속: 기본 정책에서 vibe loop --provider와 work run 도구 고정은 카탈로그를 읽지 않아 run: 없는 단위가 아직 도구 기본 설정으로 돈다(src/vibe-loop.mjs·src/work-runner.mjs의 loadCatalog). docs/autopilot.md와 src/vibe-cli.mjs 도움말의 옛 기본값 설명도 고쳐야 한다. 추천: 태스크 하나로 묶어 고친다.
- 261224 decided T201: 병합 기준점에 이미 보관된 태스크가 한쪽에만 열려 있으면 어떻게 할까? 추천안: Git 병합 결과를 그대로 둔다. 대안: 항상 보관본으로 되돌린다. 이유: 아직 land에 반영되지 않은 완료가 기획 발행만으로 land에서 완료로 바뀌는 것을 막는다.
- 261224 decided T181: 반영 뒤 Android 확인이 done을 막는다 → 완료기준을 소유자 post-land 인계로 고쳐 씀, 확인은 미실행: 설치한 클라이언트를 닫은 Android 휴대폰에서 방의 질문이 알림을 띄우고 누르면 그 방이 열리는지 본다 (대안: parked로 남김). 이유: 이 세션은 실기기를 볼 수 없다
- 261224 decided ARCH-15: T185: 한도로 실패한 탐색을 다시 돌릴 때 → 선택: 한도만 기록하고 avoid 없이 배정해 같은 도구의 다음 계정이 같은 모델을 받게 한다(ARCH-16). 대안: 항상 실패 조합을 피해 상향. 그 밖의 실패에서 위 조합이 없으면 기존 규칙대로 같은 조합을 한 번 더 돌린다.
- 261224 decided T186: T186: 다른 기기 재개에 필요한 기록 필드 목록이 touches 밖(src/vibe-ab-remote.mjs)에 있음 → 선택: touches에 추가해 route·difficulty를 올린다. 대안: prep 안에 끼워 넣기(뜻이 흐려짐). 이유: 수용 기준(다른 기기에서도 같은 조합)에 필요하다.
- 261224 suggest ARCH-15: ARCH-15 후속: vibe ab start·run이 --difficulty를 받지만 gusta-sketch(references/prototype.md)에는 안내가 없어 조정자가 비교에는 난이도를 붙이지 않는다. 추천: work scout 안내처럼 한 줄을 더한다.
- 261224 decided T191: T191 runs on codex/gpt-6.1-terra@high instead of claude/sonnet@high: the last unit there ended it unfinished with no commit or newly checked acceptance (alt: the same route again)
- 261224 suggest ARCH-4: A session that takes a finished task back out of its branch cannot release its unlanded row: no vibe command does it and every other session is refused the task. Add an owner command that names the task and the reason.
- 261224 suggest T214: vibe ab bench fails with ENOENT on its log file when no session, setup or server ran in the comparison before it: benchRun (src/vibe-ab.mjs) opens the log without creating the comparison's runtime folder. Found in T214, outside its finding. Recommendation: create the folder first, as headless does
- 261224 decided T205: With --solo the ready line is this session alone (its candidate holds nobody else), and a later ready session is left out too, so overlap never blocks. Alternative: earliest ready time of all ready sessions, which would skip the overlap check for sessions begun before this one was ready.
- 261224 decided HYPER-29 T193: 알림의 미리보기 링크를 연 뒤 그 카드를 어떻게 둘까 → 읽음으로 표시하되 넘길 때까지 맨 위에 둔다 (alt: 바로 다음 카드로 넘김). 이유: 미리보기가 여럿일 수 있고 패널도 열린 채로 남는다
- 261224 parked HYPER-29: T193 반영 뒤 소유자 확인: 휴대폰에서 알림 패널이 위에서 부드럽게 내려오고 올라가는지, 손잡이를 위로 밀면 닫히는지, 작은 화면과 가장 큰 글자에서 잘리는 곳이 없는지 본다. 세션에서는 브라우저를 띄우지 않아 관찰하지 못했다.
- 261224 decided T215: 턴 시작 시점의 모델 선택을 어떻게 고정할지: modelChoice()가 턴 시작 때 도구별 선택 전체를 한 번에 돌려주게 계약을 바꿈. 대안은 도구 하나씩 묻는 기존 modelChoice(tool) 유지. 도구는 라우팅 뒤에 정해져 시작 시점에 물을 수 없어서 택하지 않음. T188 메모도 맞춤.
- 261224 decided HYPER-29: T194: 넘기기 버튼은 카드를 어느 쪽으로 보낼까, 방향키를 누르고 있으면 어떻게 할까 → 버튼은 왼쪽, 누르고 있는 키의 반복은 무시 (alt: 오른쪽 / 반복마다 한 장). 이유: 왼쪽 밀기가 다음으로 넘기는 익숙한 방향이고, 키를 오래 눌러 읽지 않은 알림이 모두 사라지면 안 된다
- 261224 parked HYPER-37: T194 반영 뒤 소유자 확인: 휴대폰에서 알림 카드를 양쪽으로 밀어 넘길 때 부드러운지, 페이지 뒤로 가기가 일어나지 않는지, 긴 카드 안에서 세로로 잘 넘어가는지 본다. 세션에서는 브라우저를 띄우지 않아 관찰하지 못했다.
- 261224 suggest ARCH-5: Tests run inside a unit session inherit GUSTA_VIBE_UNIT, GUSTA_DIFF_BASE and CLAUDE_CODE_EFFORT_LEVEL and fail falsely (about 40 loop and work tests in T202). Have the test run or its fixtures clear these variables.
- 261224 suggest HYPER-32: 외부 세션이 받는 start 프레임의 speaker에 도구 이름(claude 등)이 그대로 보인다. T216 이전부터 있던 동작이라 고치지 않았다. 도구 이름도 HYPER-32의 비공개 설정에 드는지 정하고, 든다면 외부 필터에서 speaker를 뺀다.
- 261224 parked HYPER-38: T200 반영 뒤 소유자 확인: Android 휴대폰에서 제목 아래 줄이 엄지로 눌리는지, 머리줄이 버튼들 옆에 잘 들어가는지, 모델을 바꾼 다음 메시지에 그 모델이 대화를 알고 답하는지 본다. 세션에서는 브라우저를 띄우지 않아 관찰하지 못했다.
- 261224 suggest T198: Proposal pending state needs hyper/src/chat/Chat.tsx in T198 touches: its decide callback discards the postFrame result needed to restore buttons on refusal. Expand the task scope before implementing this acceptance.
- 261224 decided T198: Expand T198 touches to Chat.tsx so proposal decisions retain postFrame failure results; alternative leaving recovery for later would leave the assigned acceptance incomplete.
- 261224 decided T218: T218: 코드가 아직 land에 없는 태스크의 완료 커밋을 plan-push할 때 거절할지, 완료만 빼고 올릴지 → 완료만 빼고 올린다(leftOpen으로 알림). 대안: 커밋 전체 거절. 이유: ARCH-28이 land에서 열린 채로 둔다고 정했고, 같은 커밋의 새 기획은 막지 않는다.
- 261224 suggest T199: T199 sign-in start is implemented in hyper/src/screens/Accounts.tsx, outside its touches; extend task scope before implementing that control and its row state.
- 261224 decided T199: Extend T199 touches to the accounts and memory screens: the required sign-in and pending rows live there (alternative: defer these acceptance requirements); this completes the existing task scope.
- 261224 decided T234: T234: 부모 커밋에도 기획 브랜치에도 없는 태스크의 보관본을 새로 담은 기획 커밋을 plan-push가 어떻게 할지 → 거절하고 코드가 land에 반영된 뒤 올리게 함. 대안: T218처럼 그대로 발행. 이유: ARCH-28은 코드 없이 land에 완료로 보이는 것을 막는다.
- 261224 decided T219: 기획 병합 커밋의 서명이 실패하면? → 반영하지 않고 sign-failed로 알리며 verified 관문을 남긴다(서명을 고친 뒤 finish를 다시 하면 재검수 없이 반영) (대안: 서명 없이 반영 | 관문을 놓고 새 후보 검수). 이유: 서명 없는 병합은 서명을 요구하는 land가 거절하고, 새 후보의 병합도 같은 서명에서 막힌다.
- 261224 decided T232: T232 runs on codex instead of claude: the last unit there ended it unfinished with no commit or newly checked acceptance (alt: the same route again)
- 261224 decided T204: T204 runs on codex/gpt-6.1-terra@max instead of claude/opus@medium: the last unit there ended it unfinished with no commit or newly checked acceptance (alt: the same route again)
- 261224 suggest ARCH-4: Cleanup removed the worktree of a landed session (taskid) while the loop of another session still ran its CLI from there, and that loop could not start a unit. Recommendation: skip a worktree that a live loop runs its CLI from and name that loop. Alternative: the loop runs from its own copy of the CLI.
- 261224 decided T204: The acceptance names regression files omitted from touches: update only those named test files and record the scope mismatch (alt: leave obsolete freeze expectations for a separate task).
- 261224 decided T204: Who runs the real Git and batch regressions? The shared final gate runs them with all original scenarios retained (alt: run integration or the batch in this unit, contrary to the unit contract).
- 261224 decided HYPER-2 T254: 넘겨받은 요청은 방의 어느 대화로 가나 → 마지막에 쓴 대화. 그 대화가 일하거나 답을 기다릴 때만 보내지 않는다. 이유: 이어지는 요청이 맥락을 잃지 않고 기존 HYPER-2 규칙이 유지된다 (alt: 넘길 때마다 새 대화 | 일하는 중이면 새 대화)
- 261224 decided HYPER-41 T255: 같은 프로젝트의 대화들이 파일을 덮어쓰나 → 그렇다. 조정자가 프로젝트 폴더에서 직접 고치고 브랜치를 바꾼다. 첫 대화는 프로젝트 폴더를 쓰고 그다음 대화마다 land 브랜치에서 시작한 자기 worktree를 쓴다. 작업 공간은 서버가 지우지 않는다 (alt: 모든 대화가 worktree | 폴더는 함께 쓰고 지시문으로만 막기 | 반영된 작업 공간 자동 정리)
- 261224 decided HYPER-41 T255: 커밋이 하나도 없는 프로젝트의 두 번째 대화 → worktree를 만들 수 없으므로 메시지를 이유와 함께 거절한다 (alt: 프로젝트 폴더를 함께 쓴다)
- 261224 decided HYPER-33 T257: 외부 접속 표시는 언제 풀리나 → 신뢰 기기가 새 대화를 시작하고, 표시된 대화가 모두 닫혀 있고 일하지 않을 때만. 표시된 대화를 다시 열면 다시 붙는다. 이유: 이전 대화가 새 대화 옆에서 계속 돌므로 지금 규칙대로 풀면 권리가 늘어난다. 지금보다 엄격한 쪽만 골랐다 (alt: 새 대화만으로 풀기는 보안이 약해져 제외)
- 261224 decided HYPER-32 T259: 외부 세션이 할 수 있는 일 → 범위 안 방의 열린 대화와 지난 대화를 읽고 메시지를 보낸다. 탭 닫기와 /clear는 거절한다. /clear는 지금 허용돼 있지만 지난 대화까지 지울 수 있게 되므로 뺐다. 로비 읽기가 허용돼도 열린 로비 대화만 본다 (alt: /clear 유지 | 로비의 지난 대화도 보임)
- 261224 decided HYPER-25 T250 T251: 실패·중단·끊긴 턴도 저장하나 → 소유자의 메시지와 어떻게 끝났는지를 남긴다. 지금은 저장되지 않아 첫 답이 실패한 대화가 사라진다. 사진은 지금처럼 이름표만 남는다 (alt: 성공한 턴만 저장 | 사진 원본도 저장)
- 261224 decided HYPER-25 T250: 저장 형식 → 대화마다 이어 쓰는 파일 하나와 목록 파일. 이전 파일은 그대로 두고 읽어 들인다. VS Code와 터미널 Chat에 보이는 양은 지금과 같다 (alt: 한 파일에서 상한만 없애기 | 이전 파일에도 계속 같이 쓰기). 이전 버전으로 되돌리면 그 뒤의 대화는 다시 올릴 때까지 보이지 않는다
- 261224 decided HYPER-38 T253: 새 대화의 모델 → 같은 로비나 방에서 마지막에 고른 모델로 시작하고 그 뒤에는 대화마다 따로 (alt: 항상 자동으로 시작)
- 261224 decided HYPER-39 T252 T262: 탭의 순서와 빈 대화 → 연 순서대로 새 탭이 끝에 온다. 빈 대화가 열려 있으면 새 대화 버튼은 그 대화로 간다. 마지막 탭을 닫으면 빈 대화가 열린다. 보고 있던 탭과 읽음 표시는 기기마다 따로다 (alt: 급한 순서로 정렬 | 새 탭을 앞에 | 읽음도 서버에 저장)
- 261224 decided HYPER-40 T263: 지난 대화 버튼의 자리 → 탭 줄 끝에 고정하고, 닫은 대화가 답을 기다리거나 읽지 않은 결과가 있으면 표시를 단다 (alt: 헤더에 버튼 추가 | 답이 필요하면 닫은 탭을 다시 열기)
- 261224 decided T261: 웹 태스크 T261~T265의 선행에 T194 T196 T197 T199를 걸었다: 끝났지만 main에 아직 없다(unlanded). hyuiend 세션이 반영하기 전에는 시작하지 못하고, 이 실행이 그 태스크를 다시 구현하지 않는다 (alt: 그 브랜치를 먼저 병합해 시작)
- 261224 decided T270: T204 리뷰 수정에서 land 변화 판정의 비교 기준: 공통 조상 하나(리뷰 제안) 대신 가장 가까운 공통 조상 전부와 트리를 비교하도록 정함. 이유: 후보가 원격 기획을 이미 합친 경우 조상이 둘이라 하나만 보면 새 회귀 테스트가 3번 중 1번 실패함. 코드가 달라지는 병합은 spec/ 밖 비교가 따로 막음.
- 261224 suggest T250: docs/terminal.md 15행과 docs/parallel-work.md 20행이 아직 대화 40개·문답 80개·192 KiB까지만 보관한다고 적는다. T250부터는 모두 보관하고 VS Code·터미널 Chat에 보이는 양만 그 한도다. 두 문서를 고치는 태스크가 없다
- 261224 suggest T220: test/vibe-loop-remote.test.mjs의 두 테스트(다른 기기에서 이어 가기, prune의 landed 세션 정리)가 T220 이전 커밋 d31cb190에서도 실패한다. 첫째는 delivery에 half.txt가 없고, 둘째는 세션이 공동 통합 참여자(ready)로 남아 지워지지 않는다. 최종 관문 전에 원인을 정하고 테스트나 구현을 고칠 태스크가 필요하다.
- 261224 suggest T251: T271 already saves whole answers for every client (chat.mjs exchange, store check on the shown text). The first acceptance of T251 only needs its editor-chat test; the rest of T251 is open.
- 261224 decided T273: T271 리뷰의 index.json 잠금 경합: 추천안대로 버전 간 잠금을 더하지 않고 근거로 답함. 그 잠금은 미배포 커밋 76e7ef58에만 있음. 대안: 지우기 때 index.json도 잠그기
- 261224 decided T272: 보관된 태스크의 단위를 푸는 절차를 무엇으로 줄까: work sync에 --merge-remote를 더해 발행된 묶음 브랜치를 보관 규칙대로 합치고, 해제는 work release로 명시하게 했다. 대안은 일반 sync가 늘 원격을 합치기(기존 동작이 바뀜), 통합 거절 때 자동 병합·자동 해제(T220이 받아들인 동작과 다름). 되돌리기 쉽다.
- 261224 parked T250: T250: review findings remain after 2 fix rounds (P1 src/conversations.mjs:100); decide how to proceed
- 261224 decided HYPER-25 T251 T253: 실패·중단된 턴을 모든 Chat에 저장하나 → whole로 연 대화(하이퍼 서버)에만 저장한다. 목록의 제목과 시각이 저장된 모든 턴에서 나와 VS Code에도 저장하면 그 프레임이 달라진다. 서버가 멈추며 dispose()로 끝난 턴은 엔진이 저장하지 않으니 T253이 cut으로 저장한다 (alt: 모든 Chat에 저장하고 VS Code 목록의 제목·시각 변화를 받아들이기)
- 261224 suggest T255: T255: 작업 공간의 대화에서 /gusta-yammy는 설정을 조정자 폴더에서 읽는다(src/tui-coordinator.mjs yammyPlan). HYPER-41은 설정을 프로젝트 폴더의 것으로 정하므로 T255가 그 파일을 고칠 때 project를 넘겨 읽게 한다.
- 261224 parked T220: T220: review findings remain after 2 fix rounds (P2 T274 · src/git-merge.mjs:96–97, 156–167 / src/work-groups.mjs:402); decide how to proceed
- 261224 decided T276: 취향 폴더 0700 확인 범위 → 선택: replace()의 비공개 모드는 그대로 두고 파일 0600만 테스트. 대안: 런타임·전역 폴더를 0700으로 강제. 이유: 잠금이 폴더를 먼저 만들어 이전 코드에서도 umask를 따르며(0027에서 0750), 공유 런타임 폴더를 좁히면 서버의 group 읽기가 깨질 수 있다
- 261224 suggest T280: 리뷰어가 샌드박스 실패로 커밋을 읽지 못해도 changes_requested와 P2로 답해 loop가 고칠 것 없는 수리 태스크를 만든다(T277 → T279 → T280). 리뷰 결과에 검토 못 함을 뜻하는 값을 두고 src/vibe-loop.mjs가 이를 not-run으로 기록하게 하자. 대안: 그때 다른 도구로 한 번 더 리뷰한다. T277과 T279는 아직 다른 도구의 리뷰를 받지 못했다
- 261224 parked T277: T277: review findings remain after 2 fix rounds (P2 T280 — 1a971930c9bbe12ed49fe66b4e6204a6bc59cdda); decide how to proceed
- 261224 suggest HYPER-18: T278: gusta hyper request가 대기 중에 끝을 받으면 방 메시지가 없어 끝난 카드가 대화 어디에도 남지 않는다(T278 완료기준대로) → 그때도 방에 끝을 남길지 /gusta sketch에서 검토
- 261224 decided T236: Remote away while a session opens: chose to open from the commit of the checkout and report the reason (alternative: refuse to open), because a later task boundary takes the branch in. An auto name that another setting uses is refused only at opening, so existing projects keep valid settings.
- 261224 parked T278: T278: review findings remain after 2 fix rounds (P2 T282 — 커밋 b1e6b638c217eec0e27b018cb8787c9c631c0a9b 및 작업자 테스트 증거); decide how to proceed
- 261224 parked T236: T236: review findings remain after 2 fix rounds (P2 T284 — review evidence); decide how to proceed
- 261224 decided T275: 작업 사본에서 도는 대화의 에이전트 설정을 어디서 읽고 쓰나? 추천안: 에이전트 실행 키(agents, agents-route, agents-models, yammy-level, yammy-hours, permission-mode, headless-mcp)만 프로젝트 폴더에서 읽고 쓰고 나머지 키는 브랜치를 따름. 대안: 모든 키를 프로젝트에서 읽기, 또는 조정자에게 --target을 안내만 하기. 이유: 안내는 빠질 수 있고, 모든 키를 옮기면 브랜치의 설정 커밋이 깨짐
- 261224 decided T239: What counts as finished for a merge into the integration branch → a loop merges after a unit that completed a task and passed its spec gate, never while a task is doing or waits for its recovery; commits of a parked or waiting task go along with the next finished one (alt: hold every later task until the parked one is done, which would stop all sharing for hours)
- 261224 decided T239: Which spec errors stop a merge → only those the integration branch does not have already, the rule the check of a task close uses (alt: any error, which lets one old error stop the merges of every session)
- 261224 parked T275: T275: review findings remain after 2 fix rounds (P2 T286 — 검토 근거); decide how to proceed
- 261224 decided T287: Whose open review repair or open findings hold a merge into the integration branch → only a session whose reviewed work neither the integration branch nor land holds yet; work a final gate already landed holds nobody (alt: hold every session until the repair is done, which stops all sharing for work already on land)
- 261224 parked T239: T239: review findings remain after 2 fix rounds (P2 T288 검토 근거); decide how to proceed
- 261224 suggest T253: openConversation(src/conversations.mjs)은 저장소에 없는 id를 받으면 새 id를 만든다. T252의 create()가 준 탭 id가 첫 메시지에서 바뀌므로, T253 touches에 src/conversations.mjs·src/editor-chat.mjs를 더해 서버가 만든 UUID를 그대로 쓰게 하는 옵션이 필요하다 (T254도 같다)
- 261224 suggest T254: T253·T254는 services.conversations를 쓴다: 메시지 때 used(), 상태 변화 때 setState(), 밖에서 온 id는 resolve(), 새 대화는 create()의 기록을 답한다. 방의 모든 프레임(tell 포함)은 journal.append의 네 번째 인자로 대화 id를 넘긴다
- 261224 decided T252: 대화 페이지에 무엇을 싣나 → 저장된 턴과 그 뒤 프레임에 더해 아직 유효한 프레임(standing: 계획·질문·실행·대기 메시지·마지막 답)을 싣는다 (alt: 저장된 턴과 그 뒤 프레임만). 선택 버튼과 제안은 저장소에 없어 그것만으로는 화면에서 사라진다
- 261224 decided T241: T241: 마감 관문이 반영될 때 목록에 있지만 아직 일하는 세션(--now)을 landed로 적을까? 선택: 기록을 그대로 둠. 대안: 모두 landed로 적기. 이유: landed로 적으면 일하는 세션으로 세지 않아, 다른 세션이 자기가 마지막이라고 잘못 판단한다. 끝난 세션은 모두 landed가 된다.
- 261224 suggest ARCH-27 T242: ARCH-27은 session-push나 coord-push가 꺼지면 통합 브랜치를 이 기기 세션끼리만 쓰게 하지만, 통합 기록은 아직 원격 하나를 쓴다: 원격이 있고 coord-push: false면 endMerged·closeNow가 coordination-unknown으로 끝나고, session-push: false면 다른 기기의 마감이 이 기기의 마감을 막는다. T242~T247 어디에도 없으니 T242 전에 태스크로 추가할지 정한다.
- 261224 parked T252: T252: review findings remain after 2 fix rounds (P2 T291 review evidence); decide how to proceed
- 261224 parked T241: T241: review findings remain after 2 fix rounds (P2 T292 — commit 85b97cb2cedafb5ae2879e9dc134ca8d86932faf); decide how to proceed
- 261224 decided T253: 대화별 도구 경로와 새 탭 id를 어떻게 두나 → 마지막 턴의 도구는 대화마다 따로 두고(모델 선택에 따라 달라진다), 서버가 만든 탭 id는 openConversation의 keepId로 그대로 쓴다. 모델을 바꾸면 자기 선택이 없던 다른 대화에는 그때까지의 값을 고정한다 (alt: 도구 경로를 로비 전체가 공유 / 엔진이 새 id를 만들고 탭을 옮기기)
- 261224 decided T293: T253 리뷰가 샌드박스 오류로 diff를 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 diff 전체를 직접 검토하고 테스트 249개를 다시 돌려 증거로 답함 (대안: 독립 리뷰어 재배정). 이유: 지적에 구체적 결함이 없고 되돌릴 수 있음
- 261224 decided T242 ARCH-30: T242: how a run that ends with an unfinished task closes, and which finishes keep the old cohort. Chosen: the run lands what it merged before when nobody else works, and the open task stays on its own branch (alternative: land nothing until the task is done, which leaves finished work with nobody to close it). --solo and improvement sessions keep the old claim until T246, because they stay outside the integration branch. A last session that changed nothing itself also closes the merged work of others.
- 261224 decided T297: T293 리뷰도 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 spec만 바뀐 것을 확인하고 T293의 근거(소스, 테스트 249개)를 다시 확인해 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없다. T253 → T293 → T297로 같은 일이 되풀이되니 T280의 제안(검토 못 함을 not-run으로 기록)을 먼저 채택하기를 권한다
- 261224 parked T253: T253: review findings remain after 2 fix rounds (P2 T297 · commit 66b445dfd49205e44689d1aad73f4b6818cf9a36); decide how to proceed
- 261224 suggest ARCH-13: 끝나지 않는 백그라운드 작업(예: 개발 서버)을 띄운 Claude 턴은 이제 Stop을 누를 때까지 열려 있고 답변도 그때 저장된다(T294). 답변이 나올 때마다 대화 기록에 먼저 저장하는 것을 검토하기
- 261224 decided T254 T257 HYPER-33: 신뢰 기기의 새 대화가 방의 외부 표시를 끝내던 것 → 선택: T257 전까지 어떤 새 대화도 표시를 끝내지 않는다. 대안: 지금처럼 끝낸다. 이유: 표시된 대화가 이제 새 대화 옆에서 계속 일하므로 끝내면 밖에서 입력한 글이 항상 허용으로 관리자 권한에 닿는다. T257이 끝내는 조건을 넣기 전에 반영하면 표시가 남아 매번 카드로 묻는다
- 261224 suggest T257 HYPER-18: 권한 요청의 끝을 알리는 tell은 방 전체가 idle이 되는 rooms 이벤트에서만 다시 시도한다. 방의 다른 대화가 일하면 그 대화가 비어도 늦어지므로 대화별 상태(conversations 이벤트)를 듣게 한다. rooms.flag·send·tell은 마지막 인자로 대화 id를 받는다
- 261224 decided T299: T294 리뷰가 샌드박스 오류로 diff를 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 diff 전체와 호출부를 직접 검토하고 관련 테스트를 다시 돌려 증거로 답함 (대안: 독립 리뷰어 재배정). 이유: 지적에 구체적 결함이 없고 되돌릴 수 있음
- 261224 suggest T294: 끝나지 않는 백그라운드 작업(예: 개발 서버)을 띄운 Claude 턴은 Stop으로만 끝나고, 이때 이미 화면에 나온 답변이 저장 기록에 남지 않는다. 중단한 턴도 완료된 result까지는 저장하는 태스크를 제안
- 261224 decided T301: T299 리뷰도 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 spec만 바뀐 것을 확인하고 T294 소스 diff와 테스트 265개를 다시 확인해 증거로 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없고 되돌릴 수 있음. T280의 제안(검토 못 함을 not-run으로 기록) 채택을 권한다
- 261224 parked T294: T294: review findings remain after 2 fix rounds (P2 T301 · 검토 근거); decide how to proceed
- 261224 parked T242: T242: review findings remain after 2 fix rounds (P2 T298 — commit 93de5b85139eb1ad2e80e92e2634721c74cfdd6c); decide how to proceed
- 261224 suggest HYPER-39: 방 엔진의 계정 전환 알림(announceAccountSwitch → switched → rooms.routed)에 대화 ID가 없어, 계정과 대화가 여럿이면 마지막에 쓴 대화의 계정으로 기록된다. 로그인 거절 알림이 잘못 풀리거나 남을 수 있다. 추천: T256이 GUSTA_HYPER_CONVERSATION을 방 엔진 환경에 넣은 뒤 이 알림에도 실어 routed에 넘긴다(T300 검토).
- 261224 decided ARCH-13: 턴 한도(24,000자)에 걸려 대기 중인 메시지 뒤에 온 짧은 메시지 → 선택: 보낸 순서를 지켜 함께 대기하고, 앞의 긴 메시지를 철회하면 바로 전달(T295). 대안: 짧은 메시지를 먼저 전달. 이유: ARCH-13이 앞선 대기 메시지를 순서대로 전달한 뒤에 전달하라고 정했다.
- 261224 parked T295: T295: review findings remain after 2 fix rounds (P2 T303 review evidence); decide how to proceed
- 261224 decided T304: T300 리뷰도 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 spec만 바뀐 것을 확인하고 T300의 근거(T254 소스, 테스트 171개, 로비 실패 14개의 전후 비교)를 다시 확인해 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없고 되돌릴 수 있음. T254와 T300은 다른 도구의 리뷰를 받지 못했다. T280의 제안(검토 못 함을 not-run으로 기록) 채택을 권한다
- 261224 parked T254: T254: review findings remain after 2 fix rounds (P2 T304 — 검토 환경); decide how to proceed
- 261224 decided T255 HYPER-41: 새 작업 공간의 prepare 명령이 실패하면 메시지를 막을까 → 막지 않고 대화에 명령과 종료 코드만 알린다 (alt: 메시지 거절). 이유: 작업 공간은 이미 있고 조정자가 스스로 고칠 수 있다. 출력은 비밀 값이 섞일 수 있어 싣지 않는다
- 261224 suggest T255: test/hyper-e2e.test.mjs의 첫 테스트(a paired device works in a room)가 T255 이전 커밋 6931d601에서도 실패한다: 방 스트림의 conversations 사건까지 세어 frame 목록과 비교한다. kind가 frame인 사건만 세게 고쳐야 최종 관문이 통과한다
- 261224 decided T243: T243 ARCH-30: when a failed closing gives up. Chosen: the gate is also freed at once when the run has no unit left, was stopped by the owner, or its repair is parked (alternative: hold the gate until its deadline), and the closing reserve now counts the full check twice, for the check after one repair (alternative: once, which leaves a repair no room).
- 261224 suggest T307: test/hyper-e2e.test.mjs inherits the project channel of the session that runs it (GUSTA_HYPER_PROJECT_TOKEN and GUSTA_HYPER_CONTROL), so inside a project session its preview test announces a fake preview to the running hyper server. Suggestion: clear these variables in machine() of the test and give the account tests a stand-in sign-in place.
- 261224 decided T308: T243 리뷰가 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 소스와 테스트 diff 전체를 직접 검토하고 바뀐 테스트 파일 5개(140개 통과)를 다시 돌려 증거로 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없고 되돌릴 수 있음. T243은 다른 도구의 리뷰를 받지 못했다. T280의 제안(검토 못 함을 not-run으로 기록) 채택을 권한다
- 261224 decided T310: T309 리뷰도 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 diff 전체를 직접 검토하고 바뀐 테스트가 잘못된 재개를 실제로 잡는지 다시 확인해 증거로 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없고 되돌릴 수 있음. T307과 T309는 다른 도구의 리뷰를 받지 못했다. T307 → T309 → T310으로 되풀이되니 T280의 제안(검토 못 함을 not-run으로 기록) 채택을 권한다
- 261224 parked T307: T307: review findings remain after 2 fix rounds (P2 T310 review evidence); decide how to proceed
- 261224 decided T306: T305 리뷰도 샌드박스 오류로 커밋을 못 읽었다. 다시 리뷰를 맡길까 → 이 단위가 spec만 바뀐 것을 확인하고 T305의 근거(T255 소스 diff, 테스트 파일 4개, 실패 2개의 전후 비교)를 다시 확인해 답함 (대안: 독립 리뷰어 재배정). 이유: 구체적 결함이 없고 되돌릴 수 있음. T255와 T305는 다른 도구의 리뷰를 받지 못했다. T280의 제안(검토 못 함을 not-run으로 기록) 채택을 권한다
- 261224 parked T255: T255: review findings remain after 2 fix rounds (P2 T306 · commit a979de447e6638175473d4e7d71ac5cac1e3ba95); decide how to proceed
- 261224 parked T243: T243: review findings remain after 2 fix rounds (P2 T311 검토 환경); decide how to proceed
- 261224 decided T313 ARCH-31: How does the host protect the workspace of a Codex reader without the OS sandbox? → check afterwards: loop sets files aside and undoes a commit or branch switch (review not run), work run rejects as today, scout only names the difference because others share the checkout (alt: run every reader in its own worktree | prompt contract alone). Limit: network, push and writes elsewhere on the machine are held by the prompt only
- 261224 decided T312 ARCH-31: Do Codex readers drop the sandbox on every host and with permission-mode acceptEdits too? → yes, as the request states no exception, so under acceptEdits a Codex reader has more access than a Codex writer (alt: only where the sandbox cannot start | keep the sandbox under acceptEdits)
- 261224 parked ARCH-31: Should a review whose only finding is that the evidence could not be read count as a failed review and go to another route, instead of changes_requested with fix tasks? Recommended: yes, with a reviewer answer of its own for it in vibe loop and work run. Needs the owner's choice because it changes the reviewer result contract
- 261224 suggest ARCH-31: A Chat coordinator on Codex with read-only or edit access still starts in Codex's sandbox and is likely to fail the same way on a host without unprivileged user namespaces (not measured). Consider telling the owner so in Chat, or planning the same change for it
- 261224 suggest T313: docs/workflow.md permission-mode paragraph names only the current host checks for Codex readers; when T313 lands, add the commit/branch restore and the scout difference there
- 261224 suggest ARCH-5: move task check `node --test --import ./test/helpers/hermetic-env.mjs --test-concurrency=2 test/vibe-loop-gate-repair.test.mjs` to the final gate (ARCH batch): it averaged 74s over 2 runs
- 261224 suggest HYPER-9: test/hyper-lobby.test.mjs: 맡김 단위 세션에서 base 커밋(3c2de9b1)도 14~15건 실패하고 끝나지 않으며 가짜 claude --version 프로세스가 남는다(T256 관측, 원인 미확인). 추천: 세션 환경에서 분리하고 남는 자식을 끝내는 태스크를 만든다
- 261224 decided T244 ARCH-30: T244: what happens to a checked candidate when its closing session goes quiet. Chosen: the session that takes over lands it under a new token, and closes again only when the candidate never left the other device (alternative: always check again, which repeats a full check for nothing). A landing in the shared record also stops a second closing of the same work on a device whose own land lacks it.
- 261224 suggest ARCH-30: ARCH-30 calls a session quiet after 30 minutes without a signal, but STALE_MINUTES in src/coord-doc.mjs is 90 with a signal every 30. Align them: change the decision to 90, or lower the constant and the signal interval together.
- 261224 decided HYPER-33: T257: rights.json에 표시된 대화를 어떻게 저장할까 → 선택: external은 지금처럼 표시된 방의 목록으로 두고 대화 id는 새 키 commanded에 둔다. 대안: 태스크 메모대로 external을 프로젝트→대화 id로 바꾼다. 이유: 이전 버전은 그 형태를 손상된 파일로 읽어, 이전 버전으로 돌아가면 권한 요청과 항상 허용 목록을 모두 잃는다. 이전 버전의 표시는 그때 열려 있던 대화(0.25.7까지는 하나)에 붙인다
- 261224 suggest HYPER-33: T257: 외부 세션이 연 빈 대화가 방의 유일한 탭이면 그 탭은 닫을 수 없고 새 대화도 같은 빈 대화를 돌려주므로, 신뢰 기기가 그 대화에 메시지를 보내거나 다른 탭을 연 뒤에야 방의 외부 표시를 끝낼 수 있다(권한은 더 열리지 않는다) → 새 대화가 표시된 빈 대화를 건너뛰게 할지 /gusta sketch에서 검토
- 261224 decided T245: ARCH-30: when does the next closing replace one that waits for an observation. Chosen: when code is merged that its candidate lacks, not for merged planning alone, and never while the agent-runner works (alternative: at every finish, which repeats a full check for nothing). Waivers count for one candidate only, as after a repair. A waiting --solo or improvement gate gives way too, so it blocks nobody, and its session finishes again.
- 261224 decided T246: T246: when to run the closing, landing, held landing and pull request suite → defer the unchanged full integration command to the shared final gate (alternative: run it in the unit, duplicating the shared gate).
- 261224 suggest T246: T246 scope conflict: removing the old claim requires changes to test/integration-closing.test.mjs and test/integration-acceptance.test.mjs, both outside its touches; the latter also contains a reason that the task requires absent from all tests. Reconcile the task scope before removing the claim.
- 261224 suggest T246: T246 scope repair also needs test/vibe-plan-fence.test.mjs: it calls the legacy claim in eight scenarios, including planning-publication races. FORMAT makes doing-task touches immutable; create a follow-up scope task before removing claim, and preserve the planning fence coverage.
- 261224 suggest T246: Correction to the preceding T246 finding: test/vibe-plan-fence.test.mjs has seven textual claim calls across six test definitions, one parameterized over five phases; the earlier scenario count was incorrect.
- 261224 decided T246: Split remaining legacy-claim removal: first preserve planning-fence coverage on the closing API, then remove the finish cohort path, then remove the unused claim and its remaining tests; downstream work waits for the last task (alternative: one large removal unit, which has exceeded two unit cuts).
- 261224 suggest T320: spec/ideation/room-progress-and-tool-choice.md의 domains 네 줄이 여러 줄로 적히거나 ID 형식이 달라 spec lint가 오류로 끝난다(main에도 있음). 그 스케치를 이어갈 때 "- [?] ID: 요약" 한 줄 형식으로 고친다
- 261224 suggest HYPER-4: T258: 계정 전환 알림은 대화를 싣지 않는다. hyper-accounts-view의 switch 이벤트에 conversation이 없어서다 → 그 이벤트에 방의 대화 ID를 싣는 작은 태스크 (touches 밖)
- 261224 decided ARCH-30: T247 needs vibe status to record a merged pull request, but src/vibe.mjs was not in its touches. Chosen: add that file to the touches and call the new settlement there, in the full status with fetch alone (alternative: hide a write inside the read-only mergedWork of integration-closing.mjs). A pull request step that fails keeps the verified gate, and the result of an opened one stays waiting-pr so that the run tells the owner to merge.
- 261224 suggest ARCH-5: T258: hyper 로비·계정 테스트 일부가 이 서버의 프로젝트 세션에서 변경 전(73a37cb5)에도 실패한다. PATH에 로그인된 codex가 있으면 로비 테스트가 실제 도구를 부르는 것으로 보인다 → 테스트가 도구 목록·로그인 상태를 주입해 기기 설치에 기대지 않게 하는 태스크
- 261224 decided T259: 외부 페이지는 닫힌 로비 탭과 새 대화를 어떻게 아나? → 닫힌 탭은 아무 이벤트도 보내지 않고 목록이나 404로 알게 하며, 새 대화 요청은 204 대신 그 대화의 기록을 답한다. 저장된 턴의 도구 이름은 뺀다 (대안: 닫힘 이벤트 전송, 204 유지, 도구 이름 표시). 이유: 닫힌 로비 대화는 아무것도 보이지 않는다는 HYPER-32와, 여러 대화 중 어느 것이 새로 생겼는지 알아야 하는 T265
- 261224 decided T317: T317: the closing API has no land-base-moved reply for a claim that lost to a planning publication. Chosen: the test asserts one refused write and the retry on the moved base inside the same call (alternative: add the reply to the closing, a product change outside this test task).
- 261224 decided T260: T260 완료기준 3의 "이전 버전 파일의 바이트 유지"에 rights.json도 드는가 → 예외로 적었다. 첫 시작이 표시에 속한 대화(commanded)를 더하고 이전 키와 값은 그대로다(T257). 이전 버전은 그 파일을 계속 읽는다 (alt: 별도 파일로 옮겨 rights.json을 쓰지 않기)
- 261224 suggest HYPER-9: test/hyper-lobby.test.mjs 실패·미종료의 원인: 하이퍼 서버의 프로젝트 사용자로 돌리면 테스트가 기기의 공용 로그인 계정을 읽는다. GUSTA_SHARED_SIGN_INS=/nonexistent로 43건 모두 통과(T260 관측). 추천: 계정에 닿는 hyper 테스트가 이 값을 임시 폴더로 정한다
- 261224 decided T261: 답을 받지 못한 새 대화 요청을 되돌리나 → 10초 뒤나 다시 연결된 뒤에 같은 요청을 다시 보낸다. 서버가 열린 빈 대화를 돌려주므로 두 번 보내도 안전하고, 메시지는 ID가 생긴 뒤 한 번만 간다 (alt: 되돌리고 적은 글을 입력칸에 남기기)
- 261224 suggest T318: T318: cohort claim에만 있던 두 동작이 마감 경로에는 없다 — land에 이미 들어간 ready 세션의 정리(명령이 다시 돈다)와 coordination-unknown의 원인 안내. 비closing PR gate 처리 분기도 integration-run에 남았다. T319 뒤 정리 태스크 여부를 정한다.
- 261224 decided T319: T319: does removing the old claim also drop the handling of gates it left in the shared record? Kept: an old-style gate is still built from its members heads, frozen and finishable (alternative: drop it, which strands a record an older GUSTA version wrote).
- 261224 suggest T267: gusta choices finish looks for the pick head in the landed cohort. When the pick session merged other integration work first, the head differs and cleanup is refused (src/choice-finish.mjs, from code reading). Recommendation: a task that matches the cohort entry by tag and branch and requires it to hold the pick head. docs/branching.md also still says a pick is checked alone.
- 261224 decided HYPER-39 T262: 탭 줄의 키보드와 끊김: 화살표는 초점만 옮기고 누를 때 대화가 바뀐다, 닫기는 Delete 또는 닫기 버튼. 새 대화 버튼은 작업 중에는 흐려지지 않고 연결이 끊겼거나 dev일 때만 흐려진다 (alt: 화살표로 바로 전환 | 항상 진하게). 이유: 대화를 보이면 읽음으로 표시되므로 지나가기만 해도 읽음이 되는 것을 막고, 끊겼을 때는 서버가 새 대화를 받을 수 없다
- 261224 decided T248: T248: a task with no declared files (touches -) goes after tasks known to share nothing with live work, and keeps the usual order when none is known free (alt: rank it ahead of known overlaps)
- 261224 suggest ARCH-27: T248: vibe status now lists runnable with tasks free of live work first, but skills/gusta-implement-task/SKILL.md §1 lets a hand session pick any one of runnable: say the first one (outside T248 touches)
- 261224 decided T263: 대화 한 장을 못 읽을 때의 다시 시도 → 저장소가 10초마다 다시 읽는다고 문구로 알리고 버튼은 두지 않는다. 목록과 이전 메시지 실패에는 다시 시도 버튼이 있다 (alt: store에 재요청을 더해 버튼 제공). 외부 세션의 지난 대화 버튼은 T265에서 켠다
- 261224 decided T264: 완료기준에 필요한 파일이 touches에 없었다 → store·rights·Chat·push·strings를 touches에 더해 구현했다 (대안: touches 밖은 남기고 완료기준 미충족으로 두기). 방 표시 안내 문장은 HYPER-33의 닫기 조건대로 고쳤다
- 261224 decided HYPER-32: T265: docs/hyper-setup.md 외부 접속에 진행(Progress) 화면을 적을까? → 아직 없어 보고서까지만 적었다. 화면이 생기는 T328 뒤에 영문·국문 문장에 진행을 더해야 한다 (대안: 미리 적기). 이유: 없는 기능을 문서가 말하지 않게 한다. T327·T328의 touches에는 이 문서가 없다
- 261224 suggest HYPER-39: T265: 신뢰 기기가 로비 탭을 닫으면 외부 리스너가 openLobby에서 먼저 빼서 그 conversations 이벤트가 외부 세션에 가지 않는다. 외부 페이지는 다음 로비 대화 이벤트 때까지 닫힌 탭을 보인다. 추천: src/hyper-external-listener.mjs가 닫힘도 한 번 알린다
- 261224 suggest HYPER-32: T265: 로비 읽기가 없는 외부 세션이 로비 화면을 열면 웹 store가 거절되는 로비 대화 목록을 10초마다 다시 요청한다(T262부터, hyper/src/app/store.ts의 enter·loadTabs). 노출은 없다. 추천: 그 경우 로비 place를 만들지 않는다
- 261224 decided HYPER-38 T321: 고른 도구가 아직 돌지 않은 대화의 상태(tool)에 무엇을 적나 → 선택: 고른 도구. 바로 그 도구의 모델 목록과 모델 선택이 나오고, 엔진이 앞 도구로 돌고 있어도 선택을 덮지 않는다. 도구와 그 도구의 모델은 한 요청으로 함께 고를 수 있다. 대안: 턴이 끝날 때까지 돌고 있는 도구를 적는다(다음 턴 전에는 새 도구의 모델을 못 고른다)
- 261224 decided T333: T333: does the task STATE next names go before a task free of overlap? Chosen: no, next only ranks tasks inside the overlap order, as ARCH-27 says (free first, else the usual order); a repair of the running loop and a resumed task keep precedence. Why: closing a task and planning write the same line, so the two cannot be told apart, and T248 acceptance 2 read literally undoes acceptance 1. Alternative: mark planned next lines and let only those win.
- 261224 suggest ARCH-30 T334: ARCH-30 says a closing with push: false moves land on this device, but by hand it does so only with --no-push: vibe integration finish, approve and repair without it, and vibe push always, stop at waiting-publication (src/integration-run.mjs). The docs now say so (T334). Decide: land locally without the flag at push: false with land-via: merge (recommended), or keep the flag and write it in ARCH-30. If it stays, nextAction of waiting-publication, the approve commands and the --help line of finish --no-push (it says held) should name the flag.
- 261224 decided T206: T206: acceptance search and tests needed two files outside touches (gusta-start/SKILL.md, test/skill-rules.test.mjs). Chosen: add them to touches and edit them (alternative: leave stale phaseGates text and a failing test).
- 261224 decided T323: 턴이 끝날 때 아직 기다리는 메시지는 그사이 고른 도구로 가나 → 선택: 새 도구의 턴으로 보낸다. 새 도구를 쓸 수 없으면 메시지를 이유와 함께 대화에 남긴다. 실행 중인 run이나 열린 제안이 있으면 앞 도구에 둔다. 대안: 기다리던 메시지까지 앞 도구로 처리(다음 턴부터 적용한다는 HYPER-38과 어긋남)
- 261224 decided T324: 시트의 도구 표시와 바꾸는 중의 줄 → 선택: 소유자가 고른 값(자동 또는 도구)에 표시하고, 다른 도구로 바꾸는 중에는 줄에 그 도구만(자동이면 자동만) 적고 모델 목록은 서버 답 뒤에 보인다. 대안: 지금 도는 도구에 표시, 앞 모델을 그대로 적기. 이유: 다른 도구의 모델은 답을 받기 전에는 모른다.
- 261224 decided T325 HYPER-42: T325: 진행 화면이 실행 중인 scout를 보여야 하는데 scout는 실행 중 기록을 남기지 않는다 → T325의 touches에 src/work-scout.mjs를 더해 실행 중 기록을 클론의 runtime 폴더에 두고 끝나면 지운다 (alt: 후속 태스크로 분리, 화면에서 scout 제외). 대화형으로 등록한 세션은 네 종류에 없어 kind를 session으로 답한다 (alt: 목록에서 뺀다)
- 261224 decided T326: Report pages use a stable change-time and filename cursor, 30 rows per page and 240 summary characters; workspace copies take precedence (alternative: offset pagination). The full report reader shares its checked file opener with the bounded preview reader.
- 261224 suggest HYPER-42: The roomReports route also needs scoped external access and prod forwarding from dev; src/hyper-external-allow.mjs and src/hyper-dev.mjs are outside T326 touches. Cover these with the existing Progress access work.
- 261224 suggest T336: Two tests fail on 6ccc9610 before T336 and will fail the final gate on this host: test/hyper-notices.test.mjs (rejected sign-in posts a sign-in notice that names the tool) and test/hyper-rooms.test.mjs (real engine of the chosen tool continues from the saved history: claude is called three times instead of once). They need a fix task.
- 261224 decided T328: T328: App.tsx 배선과 Report 탭을 누르던 기존 스펙이 touches에 없었다 → touches에 App.tsx·features/progress/reads.ts·해당 스펙 7개를 더했다 (alt: 후속 태스크로 분리). 이유: 그대로 두면 새 화면이 연결되지 않고 hyper 검사가 실패한다
- 261224 suggest HYPER-32: T328로 진행 화면이 생겼다. docs/hyper-setup.md 외부 접속의 영문·국문 문장에 진행(Progress)을 더하는 작업이 남았다 (T265 결정, T328 touches 밖)

## unlanded
| id | tag | branch | commit | at |
|---|---|---|---|---|
| T205 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 245dd880f212 | 2026-12-24T07:23Z |
| T201 | gateflow | gusta-session-start-gateflow-94d4e3c7 | d15bbbfae522 | 2026-12-24T07:32Z |
| T202 | gateflow | gusta-session-start-gateflow-94d4e3c7 | b4bf360fe11f | 2026-12-24T07:50Z |
| T203 | gateflow | gusta-session-start-gateflow-94d4e3c7 | fd1ef48410e8 | 2026-12-24T07:58Z |
| T218 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 178a0da47bd6 | 2026-12-24T08:11Z |
| T234 | gateflow | gusta-session-start-gateflow-94d4e3c7 | ce10d35c37a7 | 2026-12-24T08:21Z |
| T219 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 5966c3bd6e18 | 2026-12-24T08:31Z |
| T204 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 3ab151d213b9 | 2026-12-24T08:39Z |
| T270 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 1e696946ff3e | 2026-12-24T08:53Z |
| T250 | hypsess | gusta-session-start-hypsess-8d037dec | 76e7ef58016d | 2026-12-24T08:55Z |
| T220 | gateflow | gusta-session-start-gateflow-94d4e3c7 | a242e5b33d06 | 2026-12-24T09:00Z |
| T271 | hypsess | gusta-session-start-hypsess-8d037dec | 5359fcc2f1a5 | 2026-12-24T09:04Z |
| T273 | hypsess | gusta-session-start-hypsess-8d037dec | b40b7adb8973 | 2026-12-24T09:13Z |
| T272 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 86b881204a8e | 2026-12-24T09:13Z |
| T251 | hypsess | gusta-session-start-hypsess-8d037dec | cdc9878425bf | 2026-12-24T09:19Z |
| T274 | gateflow | gusta-session-start-gateflow-94d4e3c7 | 2ba2dce9599c | 2026-12-24T09:27Z |
| T236 | gateflow | gusta-session-start-gateflow-79bae76b | 670ce891f55b | 2026-12-24T12:14Z |
| T283 | gateflow | gusta-session-start-gateflow-79bae76b | 7a27b27750c0 | 2026-12-24T12:16Z |
| T284 | gateflow | gusta-session-start-gateflow-79bae76b | 245d713f0851 | 2026-12-24T12:18Z |
| T237 | gateflow | gusta-session-start-gateflow-79bae76b | 83bea1998f1a | 2026-12-24T12:20Z |
| T275 | hypsess | gusta-session-start-hypsess-731b15a1 | 6b83a61f5a53 | 2026-12-24T12:23Z |
| T285 | hypsess | gusta-session-start-hypsess-731b15a1 | ebbe846045a4 | 2026-12-24T12:30Z |
| T286 | hypsess | gusta-session-start-hypsess-731b15a1 | 57658c15d0f5 | 2026-12-24T12:33Z |
| T239 | gateflow | gusta-session-start-gateflow-79bae76b | ec1da52b9e09 | 2026-12-24T12:36Z |
| T287 | gateflow | gusta-session-start-gateflow-79bae76b | 5fd0384d941d | 2026-12-24T12:43Z |
| T288 | gateflow | gusta-session-start-gateflow-79bae76b | 3af6f9b815d7 | 2026-12-24T12:47Z |
| T240 | gateflow | gusta-session-start-gateflow-79bae76b | 3aca62a619a8 | 2026-12-24T12:50Z |
| T252 | hypsess | gusta-session-start-hypsess-731b15a1 | e70040d9a11a | 2026-12-24T12:54Z |
| T241 | gateflow | gusta-session-start-gateflow-79bae76b | da7b924b8ce2 | 2026-12-24T13:03Z |
| T289 | hypsess | gusta-session-start-hypsess-731b15a1 | 08e0fe876181 | 2026-12-24T13:05Z |
| T291 | hypsess | gusta-session-start-hypsess-731b15a1 | a32cd9aada62 | 2026-12-24T13:09Z |
| T290 | gateflow | gusta-session-start-gateflow-79bae76b | 2d57973c57cf | 2026-12-24T13:09Z |
| T292 | gateflow | gusta-session-start-gateflow-79bae76b | e331aa90be81 | 2026-12-24T13:13Z |
| T253 | hypsess | gusta-session-start-hypsess-731b15a1 | 6f7308043d5a | 2026-12-24T13:20Z |
| T293 | hypsess | gusta-session-start-hypsess-731b15a1 | 683d6c044f1b | 2026-12-24T13:27Z |
| T242 | gateflow | gusta-session-start-gateflow-79bae76b | 9639db2d4176 | 2026-12-24T13:33Z |
| T297 | hypsess | gusta-session-start-hypsess-731b15a1 | 481cc7018c8e | 2026-12-24T13:36Z |
| T296 | gateflow | gusta-session-start-gateflow-79bae76b | ad5d57c050ce | 2026-12-24T13:43Z |
| T254 | hypsess | gusta-session-start-hypsess-731b15a1 | f472d4df5e3c | 2026-12-24T13:45Z |
| T298 | gateflow | gusta-session-start-gateflow-79bae76b | 3c216dc76833 | 2026-12-24T13:52Z |
| T300 | hypsess | gusta-session-start-hypsess-731b15a1 | abcfbe34bb39 | 2026-12-24T13:53Z |
| T304 | hypsess | gusta-session-start-hypsess-731b15a1 | 5353fc587ab4 | 2026-12-24T14:01Z |
| T255 | hypsess | gusta-session-start-hypsess-731b15a1 | 87eb0e0abc7d | 2026-12-24T14:08Z |
| T305 | hypsess | gusta-session-start-hypsess-731b15a1 | 75811182cd39 | 2026-12-24T14:12Z |
| T243 | gateflow | gusta-session-start-gateflow-79bae76b | 9e83f9613ee0 | 2026-12-24T14:12Z |
| T307 | hypsess | gusta-session-start-hypsess-731b15a1 | 04411cefeccd | 2026-12-24T14:15Z |
| T309 | hypsess | gusta-session-start-hypsess-731b15a1 | 401716490cc0 | 2026-12-24T14:16Z |
| T308 | gateflow | gusta-session-start-gateflow-79bae76b | 805de677090f | 2026-12-24T14:17Z |
| T310 | hypsess | gusta-session-start-hypsess-731b15a1 | d4ba58505ebc | 2026-12-24T14:17Z |
| T306 | hypsess | gusta-session-start-hypsess-731b15a1 | 7edf79beb7c3 | 2026-12-24T14:19Z |
| T311 | gateflow | gusta-session-start-gateflow-79bae76b | fba35cb73562 | 2026-12-24T14:20Z |
| T249 | gateflow | gusta-session-start-gateflow-79bae76b | c10f8d6c9091 | 2026-12-24T14:32Z |
| T256 | hypsess | gusta-session-start-hypsess-731b15a1 | c4a4b5bd29f5 | 2026-12-24T14:47Z |
| T244 | gateflow | gusta-session-start-gateflow-79bae76b | d024b43894ff | 2026-12-24T15:09Z |
| T269 | hypsess | gusta-session-start-hypsess-731b15a1 | 5a48311f8c13 | 2026-12-24T15:11Z |
| T316 | gateflow | gusta-session-start-gateflow-79bae76b | dc4f85bb70ff | 2026-12-24T15:26Z |
| T245 | gateflow | gusta-session-start-gateflow-79bae76b | 02a9400bf4be | 2026-12-24T15:38Z |
| T257 | hypsess | gusta-session-start-hypsess-731b15a1 | 760967ca6e5c | 2026-12-24T15:38Z |
| T246 | gateflow | gusta-session-start-gateflow-79bae76b | 114bc3494349 | 2026-12-24T15:56Z |
| T320 | gateflow | gusta-session-start-gateflow-79bae76b | e34a7ee09015 | 2026-12-24T15:59Z |
| T247 | gateflow | gusta-session-start-gateflow-79bae76b | 9f682df8989a | 2026-12-24T16:11Z |
| T258 | hypsess | gusta-session-start-hypsess-731b15a1 | 3ee79ec80e1e | 2026-12-24T16:13Z |
| T259 | hypsess | gusta-session-start-hypsess-731b15a1 | 9b9d24e716f3 | 2026-12-24T16:19Z |
| T329 | gateflow | gusta-session-start-gateflow-79bae76b | 680426477acc | 2026-12-24T16:29Z |
| T317 | gateflow | gusta-session-start-gateflow-79bae76b | 8eb13e0275ea | 2026-12-24T16:32Z |
| T260 | hypsess | gusta-session-start-hypsess-731b15a1 | 0a99afa34b42 | 2026-12-24T16:33Z |
| T261 | hypsess | gusta-session-start-hypsess-731b15a1 | 0d8f42ece547 | 2026-12-24T16:48Z |
| T318 | gateflow | gusta-session-start-gateflow-79bae76b | 8aa12cd5a191 | 2026-12-24T16:56Z |
| T331 | hypsess | gusta-session-start-hypsess-731b15a1 | 4459b7c2185d | 2026-12-24T16:58Z |
| T319 | gateflow | gusta-session-start-gateflow-79bae76b | 1c7c5dfc3582 | 2026-12-24T17:04Z |
| T330 | hypsess | gusta-session-start-hypsess-731b15a1 | d7260d021cef | 2026-12-24T17:05Z |
| T267 | gateflow | gusta-session-start-gateflow-79bae76b | 6193a4abfb26 | 2026-12-24T17:08Z |
| T262 | hypsess | gusta-session-start-hypsess-731b15a1 | 62b5e3ccd4cd | 2026-12-24T17:12Z |
| T332 | hypsess | gusta-session-start-hypsess-731b15a1 | 44a5aa4dd2a1 | 2026-12-24T17:23Z |
| T263 | hypsess | gusta-session-start-hypsess-731b15a1 | 376ecd250c40 | 2026-12-24T17:29Z |
| T264 | hypsess | gusta-session-start-hypsess-731b15a1 | 97b4c62f9fd9 | 2026-12-24T17:37Z |
| T265 | hypsess | gusta-session-start-hypsess-731b15a1 | 6881064bb5f7 | 2026-12-24T17:43Z |
| T321 | hypsess | gusta-session-start-hypsess-731b15a1 | f56c42eda063 | 2026-12-24T17:51Z |
| T248 | gateflow | gusta-session-start-gateflow-79bae76b | 7bee75e01817 | 2026-12-24T17:58Z |
| T333 | gateflow | gusta-session-start-gateflow-79bae76b | 76acaa36c43a | 2026-12-24T18:01Z |
| T266 | gateflow | gusta-session-start-gateflow-79bae76b | be231504c6fa | 2026-12-24T18:06Z |
| T334 | gateflow | gusta-session-start-gateflow-79bae76b | 4f0f40e8803d | 2026-12-24T18:13Z |
| T322 | hypsess | gusta-session-start-hypsess-731b15a1 | 0f698a3821a2 | 2026-12-24T18:13Z |
| T206 | gateflow | gusta-session-start-gateflow-79bae76b | c958cf345737 | 2026-12-24T18:16Z |
| T323 | hypsess | gusta-session-start-hypsess-731b15a1 | 63187d9a3aee | 2026-12-24T18:28Z |
| T324 | hypsess | gusta-session-start-hypsess-731b15a1 | 843f0b0f15ed | 2026-12-24T18:39Z |
| T325 | hypsess | gusta-session-start-hypsess-731b15a1 | 70dc331fc6fd | 2026-12-24T18:46Z |
| T335 | hypsess | gusta-session-start-hypsess-731b15a1 | 068873c16a5c | 2026-12-24T19:01Z |
| T326 | hypsess | gusta-session-start-hypsess-731b15a1 | c6f45bac21a4 | 2026-12-24T19:05Z |
| T336 | hypsess | gusta-session-start-hypsess-731b15a1 | 5c960855eef8 | 2026-12-24T19:10Z |
| T327 | hypsess | gusta-session-start-hypsess-731b15a1 | 70afa388c21f | 2026-12-24T19:12Z |
| T328 | hypsess | gusta-session-start-hypsess-731b15a1 | 90f0cb4ad8fd | 2026-12-24T19:21Z |
| T337 | hypsess | gusta-session-start-hypsess-731b15a1 | 25c19b842819 | 2026-12-24T19:24Z |
| T314 | hypsess | gusta-session-start-hypsess-731b15a1 | 75950bba5e7f | 2026-12-24T19:34Z |
| T315 | hypsess | gusta-session-start-hypsess-731b15a1 | 561cc27f8423 | 2026-12-24T19:37Z |

## log
- 261224 T315 done
- 261224 T314 done
- 261224 T337 done
- 261224 T328 done
- 261224 T327 done
- 261224 T336 done
- 261224 T326 done
- 261224 T335 done
- 261224 T325 done
- 261224 T324 done
- 261224 T323 done
- 261224 T206 done
- 261224 T322 done
- 261224 T334 done
- 261224 T266 done
- 261224 T333 done
- 261224 T248 done
- 261224 T321 done
- 261224 T265 done
- 261224 T264 done
