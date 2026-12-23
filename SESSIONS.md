---
gusta-kind: sessions
---
# SESSIONS
> Running sessions, their claims, the inbox and the log. Written by the gusta CLI on its own branch; never merged into a code branch.

## active
| tag | host | mode | since | at | doing | branch | commit | session |
|---|---|---|---|---|---|---|---|---|
| firstuse | hq-dev1-pve2-vm2 | autopilot | 2026-12-23T08:30Z | 2026-12-23T09:26Z | - | gusta-session-start-firstuse-c114bc76 | ff172397f2b8 | 8852de900c35ece16d23e6be |
| lobbynew | hq-dev1-pve2-vm2 | autopilot | 2026-12-23T08:47Z | 2026-12-23T08:58Z | - | gusta-session-start-lobbynew-99059864 | 574ad27635d5 | 3a3aff6a075e917bff6e9e0f |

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
- 261223 parked T105: T105 post-land: 확인받아 push한 뒤 Preview Proxy workflow 첫 실행을 확인하고 release preview-proxy-1의 SHA256SUMS 두 값을 src/hyper-proxy-artifact.json에 기록한다 (release 게시는 소유자 push 확인 필요; 기록 전에는 어느 서버도 프록시를 내려받지 않는다)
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

## unlanded
| id | tag | branch | commit | at |
|---|---|---|---|---|
| T104 | firstuse | gusta-session-start-firstuse-c114bc76 | cbf488cfacea | 2026-12-23T08:48Z |
| T105 | firstuse | gusta-session-start-firstuse-c114bc76 | 3a365e2269a6 | 2026-12-23T08:52Z |
| T111 | firstuse | gusta-session-start-firstuse-c114bc76 | aeae7d3e9327 | 2026-12-23T08:53Z |
| T113 | firstuse | gusta-session-start-firstuse-c114bc76 | 8bc019b15a36 | 2026-12-23T08:58Z |
| T106 | firstuse | gusta-session-start-firstuse-c114bc76 | 9d4a10219516 | 2026-12-23T09:00Z |
| T115 | firstuse | gusta-session-start-firstuse-c114bc76 | 8bb735933764 | 2026-12-23T09:03Z |
| T107 | firstuse | gusta-session-start-firstuse-c114bc76 | e35a77e6128c | 2026-12-23T09:06Z |
| T108 | firstuse | gusta-session-start-firstuse-c114bc76 | 73b5d042dc8e | 2026-12-23T09:08Z |
| T109 | firstuse | gusta-session-start-firstuse-c114bc76 | 9ee81f86106e | 2026-12-23T09:11Z |
| T114 | firstuse | gusta-session-start-firstuse-c114bc76 | c94c712fbaec | 2026-12-23T09:13Z |
| T110 | firstuse | gusta-session-start-firstuse-c114bc76 | 80df54d770e8 | 2026-12-23T09:15Z |
| T117 | firstuse | gusta-session-start-firstuse-c114bc76 | 991e52ebd593 | 2026-12-23T09:18Z |
| T112 | firstuse | gusta-session-start-firstuse-c114bc76 | 759a509734f9 | 2026-12-23T09:22Z |
| T116 | firstuse | gusta-session-start-firstuse-c114bc76 | 62f978abec97 | 2026-12-23T09:25Z |

## log
- 261223 T116 done
- 261223 T112 done
- 261223 T117 done
- 261223 T110 done
- 261223 T114 done
- 261223 T109 done
- 261223 T108 done
- 261223 T107 done
- 261223 T115 done
- 261223 T106 done
- 261223 T113 done
- 261223 gusta-create-task HYPER r8: T115 (dep T113) T116 (dep T115 T109 T112 T114) T117 (dep T109 T110 T114); HYPER-25 open and parked
- 261223 warning: HYPER r8 changed HYPER-15, cited by todo tasks T107 T110 T114 of run firstuse: a positive tone was added and their size-token scope is unchanged; their base stays HYPER@7 for the freshness check
- 261223 gusta-update-ssot HYPER r8: HYPER-3✎ HYPER-15✎ HYPER-24+ HYPER-25+ HYPER-26+ (request lobbynew; the one-session sentence the request placed in HYPER-2 is in HYPER-3)
- 261223 T111 done
- 261223 T105 done
- 261223 T104 done
- 261223 gusta-update-ssot HYPER start (request lobbynew)
- 261223 gusta-update-ssot ARCH r16 (ARCH-21✎) HYPER r7 (HYPER-8✎ 10✎ 15✎ 16✎ 19✎ 21✎ 23+); gusta-create-task T104-T114 (firstuse request)
- 261223 gusta-update-ssot HYPER ARCH start
