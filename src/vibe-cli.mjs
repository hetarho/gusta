import { SkillPackageError } from './errors.mjs'
import { printJSON } from './cli-json.mjs'

const HELP = `세션 도구 (gusta-start·gusta-design-mode가 사용)
  vibe yammy open --tag <tag> [--hours <hours>] [--level <level>]  설정 시간·범위로 격리 실행 시작(--hours·--level은 그 실행만). 같은 tag는 같은 마감으로 재개(이 기기에 없고 원격에 있으면 받아서)
  vibe yammy status|next|close --tag <tag> [--reason <text>]        남은 시간 확인, 동일 기준에서 다음 후보 시작, 또는 마감
                                                원격 사본(SETTINGS session-push): open·next·save·close가 끝날 때마다 실행 기록과 미검토 후보의 커밋을
                                                브랜치 밖 refs/gusta/yammy/<tag>/에 올리고 published로 알린다(후보 목록에 나오지 않음). 미검토 커밋 없이 마감하면 지운다
  vibe yammy save --tag <tag> --file <review>     현재 검토된 후보를 원격에 보존 (실패 시 같은 명령으로 재시도)
  vibe yammy list [--tag <tag>]                   검토된 후보와 선택에 필요한 SHA 확인. runs는 원격에 사본이 있는 실행과 그 tag(후보가 아님)
  vibe yammy pick --tag <tag> --commit <sha> ...  고른 후보만 새 통합 작업 공간에 준비. 반영·배포는 별도
  vibe yammy run-start [--series] [--hours <hours>] [--level <level>] [--focus <text>] [--conversation <id>] [--interval]
                                                Yammy 실행을 첫 제안과 함께 시작. 프로젝트에서 실행은 하나다. --series면 같은 마감 안에서 제안을 이어 만들고,
                                                없으면 첫 제안으로 끝난다. --interval이면 yammy-interval의 때가 됐고 실행 중인 것이 없을 때만
  vibe yammy run-continue [--conversation <id>] --series 실행의 다음 제안을 같은 마감·범위·초점으로 시작. 20분이 안 남았거나 질문·되풀이로
                                                끝난 제안이 셋 이어지면 시작하지 않고 실행을 끝냄
  vibe yammy run-start --omakase <trial|feature id|foundation|design|repair|release> [--conversation <id>]
                                                오마카세가 지금 할 단계의 제안을 시작. vibe omakase next가 말한 단계가 아니면 거절. 기간은 오마카세 기록을 따른다
  vibe yammy run-trial [--handoff]             오마카세 승인 전 시험 대화에서 첫 커밋의 별도 worktree에 핵심만 맡김. 반영 없이 브랜치와 경로 반환. --handoff는 커밋 뒤 워커 worktree만 정리
  vibe yammy run-build --tasks <T001,T002>      오마카세 제안의 조정자가 게시한 태스크를 같은 대화의 새 세션에서 만들게 함. 거절되면 이 세션에서 만든다
  vibe yammy run-status|run-due                 실행과 그 제안들(series)·기다리는 제안·간격 확인 | 간격에 따라 지금 시작할 때인지와 그 이유(off|working|proposal|quota|unchanged|early|due)
  vibe yammy run-finish --id <run> --state complete|empty [--title <text>]            완성(소유자의 확인을 기다림) 또는 제안할 것 없음으로 끝냄
  vibe yammy run-stop --reason owner|time-limit|usage-limit|error|repeat|question [--detail <text>] [--all]
                                                작업 중인 제안 하나를 멈춤. --all(--reason owner로만)은 실행 전체를 끝낸다.
                                                owner가 아닌 이유에는 --id <run>이 필요하다. run.works의 작업 실행은 호출한 쪽이 멈춘다
  vibe yammy run-next --id <run> [--file <answer>]  기획 에이전트의 다음 메시지를 받는다. --file은 조정자가 직전 메시지에 한 답. 결과는 say(메시지·임시 선택)|complete|empty|ask이고,
                                                complete·empty·ask와 반복·형식 오류·사용량 한도는 이 명령이 그 제안을 끝낸다. 전달되지 않은 메시지는 다시 돌려준다
  vibe yammy run-take                           소유자가 그 대화에 글을 썼다: 기획 에이전트는 떠나고 돌아오지 않는다
  vibe yammy run-close                          기다리는 제안의 탭을 닫음(거절이 아님)
  vibe yammy run-refuse --reason <text> [--title <text>]                            소유자가 제안을 거절함
  vibe yammy run-adopt [--changed]              소유자가 완성된 제안을 채택함(--changed: 고쳐 달라고 한 것을 반영한 뒤)
  vibe yammy run-outcomes [--json]              제안별 결과·작업 시간·첫 글까지의 시간과 결과별 개수
                                                run-stop부터는 [--id <run>|--conversation <id>]로 실행을 고른다. 없으면 이 세션의 대화, 그것도 없으면 마지막 실행
                                                (run-stop --reason owner·run-take는 그때 작업 중인 제안. 이전 버전의 실행 둘이 남아 있으면 거절)
  vibe yammy journal --file <name.jsonl>          실험 기록(JSONL)을 원격 사본 refs/gusta/journal/<name>과 맞춘다: 이 기기의 새 줄은 올리고 없는 줄은 받는다
  vibe session publish --tag <tag>             해당 세션 worktree에서 실패한 마감 업로드만 재시도. 같은 HEAD·작업 브랜치만 가능
  vibe session open --kind start|self-improve|self-improve-remote --tag <tag> [--from-head]
                                                전용 하위 브랜치·worktree를 준비하고 root를 반환. 계획·구현은 그 경로에서만.
                                                같은 checkout에서 같은 kind·tag로 다시 열면 그 세션을 created:false로 돌려준다.
                                                원래 checkout에 미커밋 변경이 있으면 거절, --from-head면 HEAD에서 열고 빠진 파일을 excluded로
  vibe integration status [--full]              작업·대기 세션, 관문과 마지막 반영을 표시한다. --full은 전체 공유 기록을 표시한다.
  vibe integration ready|finish --tag <tag> [--token <token>] [--now] [--no-push] [--verify <command> ...]
                                                ready: 마지막 merge 전에 이 세션의 관찰과 검수 명령을 기록한다
                                                finish: 끝낸 작업을 통합 브랜치에 합치고 세션을 끝낸다. 일하는 세션이 남았으면 working에 그 세션을 알리고,
                                                마지막 세션이면 합친 상태를 고정해 전체 검수 한 번 뒤 land에 반영한다. 세션 없는 checkout에서는(--tag 없이)
                                                일하는 세션이 없을 때 합쳐진 작업을 반영한다
                                                finish --now: 다른 세션이 일하는 중에도 지금까지 합친 작업을 검수해 반영한다. 그 세션들은 그대로 계속한다
                                                마감 세션이 조용해지면 마지막 세션이나 finish가 마감을 이어받는다
                                                finish --no-push: 검수 뒤 로컬 land에만 반영(held). 다음 finish·push가 검증된 그대로 발행
                                                로컬 반영 커밋은 작업 사본으로 원격에 남긴다(session-push, 결과 landedCopy)
                                                push: false(원격 있음)면 기준점은 이 clone의 land이고, 원격 land에만 있는 커밋은 후보에 함께 merge
                                                검수된 관문: 후보가 이미 land에 있으면 누구의 finish든 landed로 기록, land가 후보에 없는 커밋으로
                                                움직였으면 소유자(--token)의 finish가 기록으로 옮기고 다음 finish가 새 후보를 잡는다
                                                --verify: 후보에서 함께 돌릴 이 세션의 명령. 이 기기에만 있는 경로(홈·임시·npx 캐시)는 거절,
                                                저장소 기준 상대 경로나 설치된 명령으로. 대상 스크립트·패키지가 없으면 환경 실패
  vibe integration merge --tag <tag>           끝낸 작업을 통합 브랜치(SETTINGS integration)에 합친다. 통합 브랜치와 land를 먼저 받고 spec lint만 돌린 뒤
                                                강제 없이 push. 결과의 merged는 합친 커밋, took은 받은 것. 충돌하면 파일을 알리고 아무것도 합치지 않는다
  vibe integration note [--task <T###> --text '<한 줄>' | --commit <sha> [--text '<한 줄>'] | --enter]
                                                릴리스 기록(spec/RELEASES.md)의 대기 항목 글을 넘긴다. 파일은 반영 때 CLI가 쓴다. 후보에 없는 끝난 태스크는 거절,
                                                글을 받지 못한 태스크는 제목으로 들어간다. 인자 없이 부르면 후보의 끝난 태스크와 넘겨받은 글을 보여 준다
                                                --commit: 태스크 없이 반영되는 코드(디자인 마감, 고른 Yammy 후보)의 커밋. 그 커밋이 반영될 때 태스크 없는
                                                항목 하나가 들어가고, 글이 없으면 커밋 제목이 들어간다
                                                --enter: 마감을 거치지 않고 PR로 반영되는 브랜치에서, land에 없는 끝난 태스크와 --commit으로 넘긴 커밋의
                                                대기 항목을 이 브랜치의 커밋 하나로 넣는다. 결과의 head가 PR head여야 한다. waiting이 그 head의 대기 항목 전부이고 entered는 이번 호출이 쓴 것만이다
  vibe integration close --tag <tag> [--reason <text>]
                                                이 checkout 세션의 참여 닫기(vibe beat --end가 함께 한다): 변경 없으면 withdrawn, 있으면 paused
  vibe integration withdraw --participant <id> [--reason <text>]
                                                소유자의 명시적 참여 중단(끝났지만 ready를 내지 않을 세션, 관문 밖에서 반영된 세션). 브랜치·head는 그대로,
                                                head가 이미 land에 있으면 landed(관문 밖·미검증)로 기록. 그 worktree의 ready가 다시 참여시킨다
  vibe integration accept --file <JSON>       computer-use 호스트의 정확한 후보별 AC 관측·증거 제출; finish는 전체 검수 없이 재개
  vibe integration pending [--token <token>] [--write <file>]
                                                열린 필수 검수·다른 세션의 제안·상충과 붙여 넣을 명령, 채워 넣을 accept 파일(기본: Git runtime, 트리 밖)
  vibe integration propose --tag <tag> --file <JSON {candidate,checks:[{id,status,observed,evidence}]}>
                                                이 세션이 고정 후보에서 직접 관찰한 것을 제안으로 제출(남의 검수를 대신 기록하지 않는다). 같은 check의
                                                pass·fail이 갈리면 상충으로 표시되고 주인의 approve를 기다린다
  vibe integration approve [--token <token>] [--file <accept JSON>] [--decide <id>=pass|fail ...] [--waive <id> ...]
                                                주인의 한 번 승인: 일치하는 제안을 받아들이고(--file 직접 관찰, --decide 상충 선택, --waive 필수 해제)
                                                검수가 끝나면 같은 호출에서 반영(landed)까지 간다
  vibe integration repair --token <token> --target <candidate worktree>
                                                실패·영향 범위만 수정해 커밋한 후보. 원래 cohort·마감과 성공 캐시 유지
  vibe integration abandon --token <token> [--reason <text>]
                                                이 cohort로 고칠 수 없는 실패·충돌 관문을 기록(history)으로 옮겨 새 통합을 연다. 영수증·성공 캐시 유지.
                                                마감이 지난 실패 관문은 다음 finish·withdraw·plan-push가 expired로 옮긴다
  vibe loop --tag <tag> [--max-units 100] [--max-hours 8]
    [--deadline <ISO>] [--final-reserve-hours <measured>] [--batch-size 3] [--permission-mode bypass|acceptEdits] [--allow-tool <rule> ...]
    [--verify <batch command> ...] [--no-push-each-unit] [--detach] [--dry-run [--compact]] [--adapter <json-file>] [--notify-command <command>] [--json]
    [--tasks 'T001 T002' | --request-file <path>] [--timeout-ms 3600000] [--provider claude|codex [--model <name>] | [--prefer <tool>[/<model>][@<effort>],..] [--kind plan|write|code|screen|review|search]] [--effort low|medium|high|xhigh|max|ultra]
                                                --dry-run --compact는 같은 배정이 이어지면 routing의 tasks에 ID를 모은다.
                                                --dry-run --json의 launch.command를 launch.wait 방식으로 실행한다.
                                                종료 결과는 objectiveComplete와 continuation(kind: done|run|user, next)를 담는다.
                                                run이면 command로 새 단위에 맡기고 기다린다. 그 밖에는 next를 보고한다.
                                                단위마다 도구·모델·에포트를 CLI가 정한다: 태스크 run:은 모델 등급과 에포트를 정하고, 도구와 계정은 agents 정책
                                                안에서 일의 종류별 점수(scores)가 정한다. 회복·수정 단위는 그보다 낮추지 않음. dry-run의 routing이
                                                태스크별 배정. --provider/--model/--effort는 사람이 실행 전체를 고정할 때만. --effort는 단위와 리뷰어 모두에 적용하고,
                                                리뷰어만 --reviewer-effort가 이긴다. 둘 다 없으면 SETTINGS agents-efforts의 worker·reviewer. 사용량이 정책의 전환 %를 넘은 도구는 뒤로
                                                --prefer codex,claude/opus@high: 조정자의 선호. 지금 돌 수 있는 조합의 점수를 올린다. 선호만으로 정해지지는 않는다.
                                                멈추거나 거절하지 않고 리뷰어에는 적용하지 않는다. --provider·--model과 함께 쓸 수 없다
                                                --kind <종류>: 단위가 하는 일의 종류. 태스크의 kind:가 먼저이고 기획 단위는 늘 plan, 리뷰어는 늘 review,
                                                둘 다 없으면 code. 같은 tag로 이어 가면 유지한다. --provider·--model과 함께 쓸 수 없다
                                                사용량·속도 한도·과부하·로그인 실패는 단위로 세지 않고 정책 안 다음 조합으로 같은 태스크를 다시. 모두 막히면
                                                첫 리셋이 작업 시간 안이면 모델 호출 없이 대기, 아니면 reason usage-limit(hint에 도구·리셋 시각)
                                                끝 예약(실측 전체 검증+영향 범위 수정 단위+CI)에는 새 단위 없이 공유 통합 관문·수정
                                                --tasks: 그 태스크(와 이번 실행이 그것을 위해 만든 태스크)만, 끝나면 마감 관문
                                                --request-file <path>: 그 요청을 첫 단위가 기획(SSOT·태스크·plan-push)하고, 만들거나 고친 태스크와 그 dep만 실행
                                                session-push 기본 true: 단위마다, 그리고 어떻게 멈추든 작업 브랜치·남은 스냅샷·사다리를 원격 작업 사본으로
                                                올린다(결과 sessionBranch와 그 record; land는 마감 때만). --no-push-each-unit: 멈출 때만 올린다
                                                다른 기기는 같은 tag로 vibe session open 뒤 vibe loop를 실행하면 그 사본을 합쳐 멈춘 지점부터 잇는다
                                                --timeout-ms: 단위 하나의 상한(explore는 timebox+30분). 넘기거나 단위가 continue로
                                                끝나면 새 단위가 이어받고, 다시 그러면 쪼개고, 그래도 안 끝나면 주차. loop는 계속
                                                단위가 남긴 미커밋 변경은 결과와 무관하게 스냅샷(refs/gusta/units)으로 넘긴다
                                                --review risky|all [--reviewer-provider claude|codex] [--reviewer-model <name>] [--reviewer-effort <effort>]: 완료된 태스크 커밋을
                                                다른 도구 우선의 읽기 전용 리뷰어(gusta-review-task)가 다음 단위 전에 검토. P1/P2는 수정 태스크로 다음 단위(태스크당 2회, 그 뒤 주차)
  vibe loop --tag <tag> --stop                  정지 파일 기록; 실행 중인 단위도 종료
  vibe loop --tag <tag> --stop-after-unit       현재 단위·마감 검증 완료 후 정지
  vibe loop --tag <tag> --configure [--deadline <ISO>] [--final-reserve-hours <n>] [--push-each-unit|--no-push-each-unit] [--wait-ms <ms>]
                                                현재 단위 완료 후 같은 호스트에 설정 적용; receipt로 적용 확인
  vibe loop --tag <tag> --status               heartbeat·요청/적용 설정·운영 오류 확인
  vibe loop --tag <tag> --wait-event unit-finished,needs-judgment,finished [--after <cursor>] [--run <runId>] [--wait-ms 3300000]
                                                모델 호출 없이 그 사건(또는 종료·대기 끝)까지 기다려 사건 한 줄과 cursor를 돌려준다.
                                                진행 보고: 백그라운드로 걸어 두고, 돌아올 때마다 한 줄 보고 후 --after <cursor>로 다시 건다
                                                현재 run(--run: detach 출력의 runId, 없으면 loop.json의 run)의 사건만 센다
  vibe loop --tag <tag> --recover-metadata     종료된 호스트의 정확히 소유한 메타데이터만 복구하고 작업 사본을 원격에 올린다(sessionBranch); 작업 재시작 없음
  vibe ci wait [--commit HEAD] [--branch <branch>] [--repo owner/repo]
    [--diff-base <sha>] [--timeout-ms 3600000] [--no-run-ms 120000] [--poll-ms 15000]
                                                확인하지 못하면 통과가 아니라 unchecked: reason이 actions-not-run(인증된 조회에 실행 없음)·no-run-on-public-page(인증 없이
                                                공개 페이지에 없음, 기본 대기 10분)·no-auth(인증 없음, 페이지 닫힘)·transport-failed(전송 실패)로 갈리고 hint·tried가 붙는다
  vibe brief <T###|ID-n|ID|ID@rev ...> [--ref <commit>] [--deep] [--full] [--diff-base <task-start-sha>] [--json]
    [--summary | --section tasks|decisions|sections|history|refs|referrers|inbox|issues|guidance] [--only ID-n,ID-n|ID|first|always|required|dependencies|owners|referrer|cited|domain|changed|root] [--offset <n>] [--limit 20] [--snapshot <sha256>]
                                                결정 원문 블록·필수 의존·전역 규칙·flow·constraints·stale base 이후 chg.
                                                기본은 작업 트리(미커밋 포함), --ref는 그 커밋만. 큰 마크다운은 블록 단위로 읽고 전체는 --full 또는 --json
  vibe format --section task|state|ssot|report|ideation|reading|settings|kit  FORMAT 발췌만
  vibe status [--tag <tag>] [--no-fetch] [--section inbox|route|summary|progress | --compact]   route: 스킬을 고를 때 볼 것만(route·settings.unset·attention·counts.inbox)
                                                progress: 남은 태스크 수와 lane마다의 상태·끝난 수·남은 태스크. 원격을 읽지 않는다.
                                                --compact는 remaining 표에 태스크 상태와 실행 가능 여부를 함께 표시한다.
                                                다른 세션(브랜치·커밋·pushed: 그 커밋이 원격에 있는지)·남은 일·추천 경로(route).
                                                조정 브랜치(SETTINGS coord, 기본 gusta)를 원격과 맞춘 뒤 읽고, STATE에 남은 옛
                                                active·inbox·log도 합쳐 보여 준다(coordination.legacy). runnable은 다른 생존 세션이
                                                잡은 태스크와 아직 land에 안 들어간 완료 태스크(unlanded)를 뺀다 — 뺀 것은 held
  vibe sync                                     원격 push 브랜치를 HEAD에 반영 (STATE는 섹션 단위 병합)
  vibe plan-apply --schema | --file <path|-> [--tag <tag>] [--dry-run] [--commit]
                                                JSON으로 결정과 태스크를 작성한다. -는 표준 입력, --dry-run은 번호 예약 없이 미리 보기, --commit은 작성한 문서만 커밋.
  vibe plan-sync                                기획 브랜치(SETTINGS plan, 미정이면 land)의 최신을 HEAD에 합침 — 기획·채번 전
  vibe plan-push [--commit <sha> ...]           spec/만 바꾼 기획 커밋(기본 HEAD)을 기획 브랜치에 올리고 다시 합침.
                                                코드가 아직 land에 없는 태스크의 완료는 빼고 올린다(leftOpen) — land에는 코드와 함께 완료로 들어간다.
                                                원격 기획 브랜치에 올리지 못하면(원격에 없음·거절·plan -) spec/ 사본(planBackup)을 별도 브랜치에 보존. ID 충돌이면 거절
  vibe turn-plan --step '<title>=T001,T002' --step '<title>' ...    Chat 턴의 계획(2~12단계, 순서대로)을 알린다. 마지막 = 뒤는 그 단계의 태스크(한 태스크는 한 단계)
  vibe turn-plan --finish <n>                   태스크 없는 n번(1부터) 단계를 끝낸다. 앞 단계가 모두 끝나 있어야 한다
                                                태스크가 있는 단계는 태스크가 모두 통합되면 CLI가 끝낸다. --step을 다시 주면 계획을 바꾼다
                                                Chat 턴 밖과 맡긴 세션에서는 아무것도 쓰지 않는다(shown:false)
  vibe claim --tag <tag> [--task T###] [--mode pair|autopilot] [--host <name>]
                                                조정 브랜치에서 태스크 선점(같은 clone의 worktree는 하나만 성공). push 대상·깨끗한
                                                트리·커밋이 필요 없고 작업 트리는 그대로다. 원격이 있고 coord-push가 켜져 있으면
                                                바로 올린다 — 다른 기기가 먼저 올렸으면 실패(lost), 원격에 닿지 못하면 로컬 선점은
                                                유지하고 unpublished:true. --task 없으면 세션 등록만
  vibe claim --tag <tag> (--lanes '<lane> ..' | --tasks 'T001 T002' | 둘 다) | --release
                                                lane의 열린 태스크와 태스크를 통째로 예약(하나라도 남의 것이면 거절). --release는 예약만 끝낸다
  vibe push [--tag <tag>] [--wait-ci] [--diff-base <sha>] [--verified-commit <sha>]
                                                끝난 작업을 spec/SETTINGS.md land로 반영: push true면 sync 후 원격 push,
                                                false면 로컬 land 브랜치 병합, land-via pr이면 이 브랜치 push+PR. 할 일 없으면 none.
                                                verified-commit 이후 코드가 바뀌면 재검증 필요. tag 기본값은 이 세션 worktree의 tag
  vibe deploy [--wait-ci] [--verified-commit <land-sha> --diff-base <deploy-sha>]                       '배포해줘': deploy 브랜치를 land로 fast-forward (push true면 원격). 갈라졌으면 거절
                                                SETTINGS version auto면 운영 브랜치(deploy, 없으면 land)가 전진할 때 push·deploy가
                                                버전 커밋을 얹고 결과 version에 {from,to,level} 또는 {skipped}를 싣는다
  vibe beat --tag <tag> [--mode pair|autopilot] [--doing <T###|->] [--host <name>] [--end]
                                                --end는 이 세션의 통합 참여도 닫는다(변경 없으면 withdrawn, 있으면 paused — ready·withdraw 전까지 관문을 잡는다)
                                                조정 브랜치의 이 세션 행(브랜치·현재 커밋 포함) 쓰기·갱신·삭제 — 커밋할 것 없음.
                                                세션 시작·끝과 doing·커밋이 바뀐 갱신은 올리고, at만 바뀐 갱신은 커밋하지 않는다(행이 30분 넘게
                                                묵었을 때만 생존 신호로 남긴다).
                                                --doing T###는 선점과 같다(다른 생존 세션이 잡았으면 거절). beat·claim·inbox·log는 커밋이 아직
                                                없는 git 저장소에서도 조정 브랜치에 쓴다(행의 커밋은 -). git 저장소가 아닌 대상만 STATE에 쓴다
  vibe task start T### --tag <tag>              시작 대화의 직접 실행은 거절한다. vibe loop --tag <tag> --json으로 맡긴다.
                                                단독 선점: 태스크·STATE 행을 doing@날짜.tag로(커밋은 호출자). 등록된 세션이면
                                                조정 브랜치에서 먼저 선점하고 거절되면 쓰지 않는다. todo·dep 완료만
  vibe task reserve --tag <tag> [--count 1]     다음 태스크 번호를 한 번만 내준다: 기획 브랜치(원격)·이 clone의 모든 worktree·다른 기기의 예약보다 큰 번호.
                                                예약은 생성 전용 ref(refs/gusta/task-ids/T###)로 원격에도 원자적으로 — 손 채번 대신 쓴다
  vibe task gaps <T###> ... [--request-file <path>] [--provider auto|claude|codex|agy] [--model <id>] [--effort <level>] [--parallel 3] [--timeout-ms 600000] [--dry-run]
                                                빈틈 읽기: 열린 태스크마다 읽기 전용 세션 하나가 구현자에게 남은 결정(open)과 인용한 결정과의 충돌(conflicts)을
                                                돌려준다. --request-file: 요청 글보다 태스크·결정이 좁게
                                                덮는 곳(narrowed)도 돌려준다. 실패한 태스크는 ok:false와 error로 남고 다시 돌리지 않는다. 아무것도 쓰지 않는다
  vibe task done T### --tag <tag> [--at <sha|ref>] [--force-other]
                                                done@날짜·tasks/done/ 이동·STATE 행 삭제·next (커밋은 호출자). 조정 브랜치에는
                                                unlanded 행(land에 들어갈 때까지 다른 세션이 다시 집지 않게)과 log 한 줄.
                                                acceptance 미체크·빈 result·다른 tag(--force-other는 사용자 지시 때만)면 거절
  vibe inbox add --kind decided|parked|suggest|waiting [--ref <T###|ID-n|review/<slug>|ideation/<slug>> ...] --about <subject> (--why <text> --result <text> --detail <text> | --file <path>) [--tag <tag>]
    [--until <command>]                        parked|waiting: 이 기기에서 0으로 끝나면 원인이 사라진 것 — loop 호스트가 확인해 줄을 해소하고 태스크를 다시 큐에 둔다
                                                결정함에 한 줄(날짜와 단계는 CLI가). about은 direction|cost|deletion|privacy|security(1단계)·experience(2)·
                                                quality|speed|upkeep(3)·record(4), why는 owner가 골라야 하는 이유, result는 승인하면 제품이 어떻게 되는지,
                                                detail은 질문·고른 안·다른 안·이유. 따옴표가 섞이면 --file에 why:·result:·detail: 세 줄,
                                                이미 완성된 한 줄은 --line '<줄>'(--kind·--ref 없이).
                                                형식과, 참조한 태스크·결정·문서가 이 checkout에 있는지를 쓰는 시점에 검사한다
  vibe inbox resolve (--id <id> ... | --line <line> | --file <lines>) [--log <text>] [--tag <tag>]
                                                owner가 확인한 줄 삭제(+ --log 한 줄). id는 list·add·status가 준다
  vibe inbox rewrite --file <path> [--tag <tag>]   저장된 줄의 본문만 한 번에 바꾼다(번역, 단계 없는 줄의 등급 매기기). 파일은 한 줄에 하나:
                                                단계 없는 줄의 번역은 <id> <새 본문>(따옴표·| 그대로), JSON {"id","about","why","result","detail"}는
                                                about으로 단계를 매기고(level은 받지 않는다), about 없이는 단계 있는 줄의 세 부분을 바꾼다.
                                                결과: replaced(id→newId)·skipped(id·reason·part)
  vibe inbox list [--kind <kind>] [--ref <ref>] [--level 1|2|3|4|none] [--answers] [--no-fetch]   counts는 단계별 수, none은 단계 없이 저장된 줄.
                                                --answers는 줄마다 승인·거절이 할 일(answers: leave|request|refused)과 기다리는 요청 수(requests)를 더한다
  vibe inbox approve|reject --id <id> ... [--tag <tag>]
                                                owner의 답을 모델 없이 처리. decided 승인·suggest 거절은 줄을 지우고 log 한 줄, 나머지는 ## requests에 요청으로 남긴다
                                                (아무것도 시작하지 않는다). until을 기다리는 waiting 줄은 답을 받지 않는다. 결과의 answerId로 되돌린다
  vibe inbox approve --level 2|3|4 (--dry-run | --yes | --ids <id,...>)
                                                단계 전체 승인. --dry-run(또는 --yes·--ids 없이)은 stay·leave·requests 수만 보여 준다. --ids는 그 줄만 승인한다
  vibe inbox undo --answer <answer-id>            그 답의 줄을 제자리에 되돌리고 요청을 지운다. 기획이 요청을 가져간 뒤에는 거절
  vibe inbox requests [--take]                    기다리는 요청 목록. --take는 요청문 하나로 돌려주고 목록에서 지운다(기획을 시작할 때)
  vibe log [--text <text> | --file <path>] [--tag <tag>] [--no-fetch]
                                                활동 기록 한 줄(최신이 위, 20줄 유지; 세션 행이 있으면 그 세션의 다음 사건과 함께, 없으면 바로 올라간다). 본문 없으면 목록.
                                                inbox·log·beat·claim은 작업 묶음의 워커·리뷰어 checkout에서 거절한다
  vibe checkpoint --tag <tag> [--message <text>] [--handoff] [--next <text>]
                                                작업 트리 스냅샷을 wip/<tag>로 보존. --handoff는 최종 검증 없이 명시한 원격 인계(push false여도 WIP만 push).
                                                이 세션 행의 커밋·at도 갱신해 올린다(오래 걸리는 작업이 죽은 세션으로 보이지 않게)
  vibe prune [--tag <tag>] [--work <name>]      마감 정리: 합쳐진 작업 묶음·단위의 worktree·브랜치, 이 세션의 wip/<tag>,
                                                반영된 loop 세션의 스냅샷·기록(refs/gusta/units·loops, 원격 포함; -leak은 보존).
                                                반영된 세션·통합 후보·Yammy 후보와 선택이 기록된 비교의 고르지 않은 변형도 worktree·브랜치째 지운다.
                                                spec/SETTINGS.md prune-branches가 false면 worktree·브랜치는 건너뜀. 안 합쳐진 커밋·미커밋 변경은 보존.
                                                14일 지난 실행 기록(반영된 loop 폴더, 검사·실행·묶음 로그)과 기록 없는 미리보기 로그는 설정과 무관하게 지운다.
                                                무엇이든 지웠으면 git worktree prune과 git gc --auto를 한 번 돌린다.
                                                summary 한 줄: 종류별 개수·지운 실행 기록 수·확보한 공간·반영 전이라 보존한 수
  vibe prune --comparisons                      비교만 정리한다(gusta-sketch 대화가 끝날 때): 기획 기록이 정한 선택을 저장하고, 고르지 않은 변형과
                                                선택을 기록한 지 14일이 지난 닫힌 비교를 원격까지 지운다. 쓰는 중이거나, 미커밋 변경이나 게시하지 않은 커밋이
                                                있거나, 기록·선택을 읽지 못했거나, 원격의 비교·선택과 어긋나거나, 원격이 정리를 거절하면 통째로 보존하고
                                                다음 실행에서 다시 한다. 선택은 기본 원격의 것을 따르므로 --remote를 받지 않는다. 언제나 summary 한 줄을 낸다
  vibe omakase start --hours 3|6|12|24|72|168 [--direction <text>] [--started <time>] [--language ko|en]
                                                오마카세 시작: 에이전트들이 무엇을 만들지 제안하고, 소유자가 승인하면 첫 배포까지 간다. 기간은
                                                승인부터 센다. 프로젝트에 기록은 하나다.
                                                --language는 소유자가 읽을 글의 언어. 생략하면 이 계정의 표시 언어
  vibe omakase look --port <n> [--paths '/ /a'] [--out <folder>]
                                                이 기기에서 실행 중인 제품의 화면을 390·1280 너비의 PNG로 찍는다(이 기기의 Chrome·Chromium). 경로는 12개까지
                                                못 찍은 경로는 missing에 남고 나머지는 찍는다. --out이 없으면 프로젝트 실행 폴더의 looks/ 아래
                                                촬영마다 새 폴더에 찍고 8일 지난 폴더를 지운다. GUSTA 작업 폴더 안을 가리키는 --out은 거절한다
  vibe omakase status | next                    기록과 다음 단계 확인 | 다음 단계가 토론·기획·리뷰면 실행하고, 그 밖의 단계는 이름만 알린다
  vibe omakase talk --text <text>               기다리는 제안에 대해 묻거나 바꿀 점을 말한다. 제안의 버전은 status --json에 모두 있다
  vibe omakase approve --version <n>            소유자가 가장 새 버전을 승인한다. 이때부터 만든다
  vibe omakase another [--text <text>]          소유자가 제안을 물리고 다른 아이디어를 청한다
  vibe omakase advice --text <text>             오케스트레이터에게 조언을 남긴다
  vibe omakase stop | go-on | take              멈춤 | 이어 가기 | 소유자가 넘겨받음
  vibe omakase away [--yes]                     --yes 없이는 지울 것만 보여 준다. --yes면 그만두고 폴더·worktree·대화·Claude·Codex 세션 기록을
                                                지우고 프로젝트 목록에서 뺀다(되돌릴 수 없음). 남은 것은 left에 남고, 다시 실행하면 이어 지운다
  vibe omakase language --language ko|en         진행 중이거나 쉬는 작업이 이제부터 쓸 글의 언어를 바꾼다. 이미 쓴 글은 그대로다
  vibe omakase more --hours 3|6|12|24|72|168 --text <text> [--language ko|en]
                                                끝난 뒤 같은 프로젝트의 다음 제안을 받는다. 승인하면 더 만든다.
                                                --language를 생략하면 저장한 언어, 없으면 이 계정의 표시 언어
  vibe settings [--global] [--set <key>=<value> ...] [--unset <key> ...] [--json]   프로젝트 → 전역 → 기본값 순으로 적용. --unset으로 상속 복원. --json이 없으면 값 아래에 설명
  vibe usage start --tag <tag> (--session <id> | --marker <literal-32-hex>) [--project-dir <dir>]
  vibe usage report (--tag <tag> | --session <id>) [--project-dir <dir>]
                                                usage-measurement=true일 때만 Claude 네이티브 부모·하위 로그의 기준선/사용량 스냅샷.
                                                marker는 도구 명령에 직접 쓴 임의 리터럴. --session 보고만 하면 세션 전체; adapter 합계와 더하지 않음
  vibe observe add --text '<무엇이 어디서>' [--ref <경로|ID>] [--tag <tag>] | observe show
                                                SETTINGS observe=true일 때 이상한 점 한 줄 메모(false면 기록 안 함)·요약(메모·비싼 세션·튀는 세션·느린 task 검사·Claude loop 단위의 요청 사이 대기, 대기는 설정과 무관하게 기록)
  vibe files add <경로> | list | remove <id>    첨부 파일 추가·목록·삭제 (JSON)
  vibe design [start --tag <tag> [--scope <text>] [--new] | save | verify [--verify <command> ...] [--timeout-ms <ms>] | end]
                                                디자인 모드(gusta-design-mode): 이 checkout의 Git 디렉터리에 디자인 중 상태 쓰기·task 검사·삭제.
                                                save는 작업 트리(미추적 포함, 무시 파일 제외)를 커밋 없이 스냅샷해 원격 refs/gusta/design/<tag>에 올린다
                                                (SETTINGS session-push, 결과 published — 브랜치가 아니라 브랜치 CI가 돌지 않는다). start도 올린다.
                                                다른 기기의 start --tag <같은 tag>는 그 브랜치·편집·디자인 중 상태를 받아 온다(restored).
                                                다른 기기가 이어 간 디자인은 덮어쓰지 않고 거절하며, 내 열린 디자인이 원격에 있으면 --new 없이 새로 시작하지 않는다.
                                                verify는 미커밋 트리의 task 검사만 실행하고 batch(--verify 포함)·CI를 보류.
                                                end·커밋 뒤 공동 통합에 제출한다. 디자인 중 이 checkout의 push·맡김은 거절
  vibe ab start <slug> [--variants 2] [--design polish,concept,layout,...] [--mode speed|balanced|tokens] [--context <file[:first-last]> ...] [--base HEAD] [--base-port 4101] [--setup <install command>] [--reuse <dir> ...] [--copy <untracked file> ...] [--shared-file <file>] [--scaffold-prompt <file> | --scaffold <ref>] [--difficulty simple|normal|hard] [--prefer <tool>[/<model>][@<effort>],..] [--kind plan|write|code|screen|review|search] [--effort low|medium|high|xhigh|max|ultra] [--timeout-ms <ms>]
                                                SETTINGS ab-mode(기본 balanced). speed는 즉시 병렬, balanced·tokens는 --context로 지정한 공통 코드 발췌(합계 8 KiB)도 전달.
                                                shared: 모든 변형 프롬프트의 공통 앞부분(목표·결정·화면·완료 기준). scaffold: 세션 하나가 ab/<slug>/base에
                                                mock 데이터·인증 stub 커밋을 만들고 변형은 거기서 시작(--scaffold는 있는 커밋 재사용). keep은 scaffold의 줄·파일만 뺀다.
                                                --scaffold-prompt는 run과 같은 --provider·--model·--effort·--allow-tool·--permission-mode를 받는다.
                                                --prefer는 조정자의 선호로 첫 세션이 조합을 정할 때 그 점수를 올리고, --kind는 점수를 매길 일의 종류다(기본 screen).
                                                둘 다 vibe ab run과 같고 --provider·--model과 함께 쓸 수 없다
                                                --timeout-ms는 setup(기본 1200000)과 scaffold 세션(기본 3600000)에 함께 쓰인다.
                                                --reuse: lockfile대로 설치된 git-ignored 의존성 폴더만. 가장 가까운 lockfile 폴더의 lockfile이 모두 기준 커밋과 같으면
                                                이 checkout의 설치를 복사(CoW, symlink 아님), 아니면 setup. 오래된 설치·절대 symlink·postinstall 부수 효과는 그대로 복사되거나 빠짐
  vibe ab run <slug> (--variant <a|b|..> (--prompt-file <approach> | --follow-up-file <request>) | --all --prompt-dir <dir> [--share <from:to:file> ...]) [--provider auto|claude|codex] [--model <id>] [--effort low|medium|high|xhigh|max|ultra] [--difficulty simple|normal|hard] [--prefer <tool>[/<model>][@<effort>],..] [--kind plan|write|code|screen|review|search] [--allow-tool <rule> ...] [--permission-mode bypass|acceptEdits] [--timeout-ms 3600000]
                                                디자인 역할 배정 외에는 첫 세션(scaffold 또는 변형)의 도구·모델·에포트를 비교에 저장하고 이후 run·follow-up·bench가 그대로 쓴다. 조합이 저장된 뒤의 --provider·--model·--effort는 그 실행에만 적용.
                                                저장한 조합을 못 쓰면 이유와 함께 멈춘다. --difficulty는 첫 세션에만(start에 세션이 없으면 첫 run에 적용)
                                                --prefer codex,claude/opus@high: 조정자의 선호. 첫 세션이 조합을 정할 때 지금 돌 수 있는 조합의 점수를 올린다. 선호만으로 정해지지는 않는다.
                                                --kind <종류>: 첫 세션의 점수를 매길 일의 종류(기본 screen). 조합이 저장된 뒤에는 둘 다 받지 않는다.
                                                --provider·--model과 함께 쓸 수 없다
                                                --effort를 도구·모델이 받지 않으면 세션 없이 거절한다. 결과는 세션마다 받은 provider·model·effort를 싣고, 둘 다 없으면 ownSetting:true(도구 자체 설정)
                                                follow-up은 공통·처음 접근·지난 요약·새 hub 메모를 붙여 같은 브랜치에서 이어 고친다. scaffold 줄·파일을 고치면 ok:false·scaffoldTouched, mock 줄·경로를 옮겨 쓰면 scaffoldResidue.
                                                tokens의 --all --share a:c:src/util.ts는 첫 실행 때 a가 만든 새 파일을 c에만 복사. 독립 변형은 기다리지 않는다.
                                                --all: <dir>/<v>.md가 있는 변형을 준비되는 대로 병렬로, 결과 JSON 하나(한 변형 실패가 나머지를 막지 않음, 파일이나 작업 공간이 없는 변형은 skipped)
  vibe ab serve <slug> --command '<dev server using $PORT>' [--variant <v>] [--restart] [--ready-timeout-ms 120000]
                                                화면(path)이 HTTP로 응답하면 준비. 살아 있는 서버는 두고(--restart면 새로) 비교 페이지(hub) URL 하나.
                                                serve·exec·bench는 --variant가 없으면 작업 공간이 있는 변형 모두에서 돈다
  vibe ab exec <slug> --command '<measure or check>' [--repeat 1] [--variant <v>]
                                                변형을 번갈아 실행해 중앙값·종료 코드·마지막 줄. 최근 결과는 hub에도(변형마다 명령이 다르면 명령도)
  vibe ab bench <slug> --prompt-file <task> [--repeat 3] [--variant <v>] [--command '<acceptance check>'] [--provider auto|claude|codex] [--model <id>] [--timeout-ms 3600000]
                                                같은 작업을 변형마다 번갈아(라운드마다 순서 회전) 헤드리스로 실행해 토큰·시간·검사 통과를 잰다.
                                                매 실행 전후 변형 worktree를 마지막 커밋으로 되돌림. 결과는 중앙값·범위·첫 변형 대비 비율
                                                bench는 비교에 저장된 조합의 에포트로 돌고 자체 --effort를 받지 않는다.
  vibe ab finish <slug> --variant <v> --selected <commit>
                                                --design은 시안마다 polish|concept|layout|experiment(고난도)를 지정한다. 선택한 커밋만 Astra로 마감한다.
  vibe ab keep <slug> --variant <v> [--approved <commit>] [--approach <English line>] [--branch sketch/<slug>] [--prune-branches]
                                                고른 변형을 참고 브랜치로 남긴다(이 checkout은 그대로). 변형의 미커밋 편집을 커밋하고 scaffold를 뺀 커밋을 새 브랜치에
                                                (못 빼면 변형 그대로·scaffoldIncluded, 옮겨 쓴 mock 줄·경로는 scaffoldResidue). 로컬·원격에 이미 있는 브랜치는 거절.
                                                원격이 있으면 SETTINGS push와 무관하게 push(실패는 pushError, keep은 유지). 비교를 정리하고
                                                조정 브랜치 log에 keep 줄(접근은 --approach 또는 저장된 접근 첫 줄, 약 100자)
  vibe ab publish <slug> | resume <slug> [--setup <install command>] [--reuse <dir> ...] [--copy <untracked file> ...] [--base-port 4101]
                                                원격 사본(SETTINGS session-push): start·run·exec·bench·hub 메모가 끝날 때마다 변형 브랜치와 비교 기록(ab/<slug>/record)을
                                                올리고 결과의 published로 알린다. publish는 변형 worktree의 미커밋 편집을 커밋해 다시 올린다(하위 세션을 직접 띄웠을 때·push 실패 뒤).
                                                resume은 다른 기기에서 받아 이어 간다: 변형 worktree·포트·의존성을 다시 만들고(옵션은 start 때 값이 기본) 양쪽의 실행·측정·메모를 합친다.
                                                keep·stop --remove는 원격 사본도 지운다(기록은 항상, 브랜치는 prune-branches대로)
  vibe ab status <slug> | stop <slug> [--remove] [--prune-branches]
                                                A/B 비교(gusta-sketch 3단계 프로토타입): 변형마다 브랜치·형제 worktree·포트. 변형 세션은 그 worktree만 고치고
                                                커밋·서버·측정·정리는 CLI가 한다. status는 hub URL·메모·choose
  vibe sketch serve <slug> [--port 0] [--ttl-ms 28800000] [--json]
                                                스케치(gusta-sketch): <checkout>/.tmp/sketch/<slug>/의 정적 파일을 127.0.0.1 포트 하나로(no-store).
                                                같은 slug의 살아 있는 서버는 재사용(reused). .tmp/는 info/exclude로 무시(.gitignore 안 고침). ttl 뒤 스스로 종료
                                                spec/ideation/<slug>/에 저장된 와이어프레임이 새로 와 있으면 .tmp로 받아 온다(restored, 여기서 고친 초안은 conflicts로 남김)
  vibe sketch save <slug> [--json]              멈출 때마다 저장: .tmp/sketch/<slug>/의 와이어프레임(html·css·svg)을 spec/ideation/<slug>/로 복사하고
                                                (stage 2 이상이면 ## views의 [o]가 가리키는 html만 남김) STATE ideation 행을 맞춘 뒤
                                                ideation 문서·그 폴더·STATE만 커밋해 기획 브랜치에 올린다(plan-push). 결과의 remote가 올라간 곳, 없으면 reason
  vibe sketch stop <slug> | --all [--json]      기록된 스케치 서버 정지·기록 삭제
  vibe sketch status [--json]                   기록된 스케치 서버와 alive
  vibe showcase serve --branch <name> --command '<dev server using $PORT>' [--ready-timeout-ms 120000] [--json]
                                                브랜치 하나를 이 기기에서 띄우고 http://127.0.0.1:<port>를 출력한다. 상시 서버는 필요 없다.
                                                명령은 브랜치 끝을 받은 별도 worktree에서 돈다. 추적 파일만 있으므로 설치와 환경 값은 명령이 마련하고(예: 'npm ci && npm run dev') 127.0.0.1의 $PORT에만 바인드한다.
                                                시간 한도(endsAt)가 되면 스스로 멈춘다. 같은 브랜치를 다시 띄우면 돌던 것을 멈추고 브랜치 끝에서 새로 시작한다. 브랜치는 만들거나 옮기거나 지우지 않는다.
                                                상시 서버가 있는 기기에서는 serve·list·stop 모두 프로젝트 사용자만 쓸 수 있다
  vibe showcase list [--json]                   지금 돌고 있는 쇼케이스와 끝나는 시각
  vibe showcase stop <branch> [--json]          멈추고 worktree를 지운다. 바뀐 파일이나 추적하지 않는 파일이 있거나 SETTINGS prune-branches가 false면 worktree와 기록을 남기고
                                                그 경로를 알린다(kept). 다음 serve가 남은 worktree 중 깨끗한 것을 다시 쓴다
  vibe workfolder [--name <name>] [--json]      파일을 바꿀 작업 폴더의 경로를 출력한다. 없으면 land 브랜치의 최신 커밋에서 새 브랜치와 worktree를 만들고, 있으면 그 폴더를 쓴다.
                                                --name이 없으면 이 세션의 대화가 이름이다. 작업 폴더에 없는 것과 다음 할 일은 표준 오류로 알린다.
                                                커밋이 없는 프로젝트에는 작업 폴더가 없으며, 경로 대신 그 사실을 한 문장으로 출력한다(--json은 folder: null).
                                                상시 서버가 있는 기기에서는 프로젝트 사용자만 쓸 수 있다
  vibe preflight [--probe <command> [--provider claude|codex] [--allow-tool <rule> ...]]
                                                맡김 전 점검: push 권한·조정 브랜치(coord-push)·lint·절전 방지·CI 접근·헤드리스 워커 실측
                                                (probe는 agents 정책 첫 도구의 가장 싼 조합). agents 행은 막지 않고 정책 출처를 알림(stale이면 warning true).
                                                e2e-policy 행은 제품 단계와 선언된 E2E를 알릴 뿐 막지 않는다(ok true, 어긋나면 warning true)
  vibe awake [--hours <n>] | --stop             macOS caffeinate로 절전 방지
  vibe check [--plan <JSON file>] [--tier task|batch] [--tag <tag>] [--diff-base <task-start-sha>] [--task T###] [--timeout-ms <ms>] [--heavy] [--no-cache] [--allow-final] [-- <command>]
                                                명령을 생략하면 ARCH plan의 해당 단계를 실행하고 유효한 성공 항목을 재사용.
                                                -- 뒤 인자 하나는 셸 명령 문자열, 여럿이면 실행 파일과 인자(경계 보존: -- sh -c 'cd mod && go test ./...')
                                                batch/group은 조정자 전용·자동 heavy 락. --allow-final은 명시적 예외만
                                                결과의 stage는 ARCH 제품 지원 결정의 제품 단계(없으면 undeclared: production 이전으로 취급).
                                                E2E 명령(브라우저·앱 UI를 띄우는 러너를 시작하는 명령, package.json 스크립트를 따라가 판정)은
                                                task·unit·ci 단계에서 어느 제품 단계든 거절한다(reason e2e-policy, --allow-final도 예외 아님).
                                                batch/group은 production 이전이면 E2E만 하는 명령을 건너뛰고(checks[].status skipped·skipped[],
                                                전부 건너뛰면 status skipped — 통과 아님), 다른 검사와 섞인 명령은 통째로 실행하며 warnings[]로
                                                분리를 알린다. production은 실행하고 warnings[]. --heavy E2E 재현은 production에서만
공통: --target <path>, --remote <name>. 출력은 JSON(brief는 기본 마크다운, sketch·showcase·workfolder는 --json 없으면 한 줄). check는 요약·실패 이름·마지막 8줄·전체 로그 경로만 출력.
`

const allowed = {
  omakase: ['hours', 'direction', 'started', 'text', 'version', 'language', 'remote', 'port', 'paths', 'out'],
  yammy: ['tag', 'hours', 'level', 'file', 'commit', 'remote', 'reason', 'conversation', 'focus', 'id', 'state', 'title', 'detail', 'omakase', 'tasks'],
  session: ['kind', 'tag', 'branch', 'base', 'path', 'remote'], integration: ['tag', 'token', 'file', 'reason', 'remote', 'timeout-ms', 'verify', 'participant', 'decide', 'waive', 'write', 'task', 'text', 'commit'],
  loop: ['tag', 'provider', 'model', 'effort', 'prefer', 'kind', 'max-units', 'max-hours', 'deadline', 'final-reserve-hours', 'batch-size', 'permission-mode', 'allow-tool', 'verify', 'adapter', 'probe', 'probe-timeout-ms', 'timeout-ms', 'tasks', 'remote', 'wait-ms', 'notify-command', 'request-file', 'wait-event', 'after', 'run', 'review', 'reviewer-provider', 'reviewer-model', 'reviewer-effort'],
  ci: ['commit', 'branch', 'repo', 'diff-base', 'timeout-ms', 'no-run-ms', 'poll-ms', 'remote'], brief: ['task', 'diff-base', 'ref', 'section', 'only', 'offset', 'limit', 'snapshot'], format: ['section'],
  'plan-apply': ['file', 'tag', 'remote'],
  status: ['tag', 'remote', 'section'], sync: ['remote'], 'plan-sync': ['remote', 'tag'], 'plan-push': ['remote', 'commit', 'tag'], push: ['remote', 'tag', 'diff-base', 'timeout-ms', 'no-run-ms', 'verified-commit'], deploy: ['remote', 'timeout-ms', 'no-run-ms', 'verified-commit', 'diff-base'], beat: ['tag', 'mode', 'doing', 'host', 'remote'],
  claim: ['tag', 'task', 'lanes', 'tasks', 'mode', 'host', 'remote'], task: ['tag', 'at', 'count', 'remote', 'provider', 'model', 'effort', 'parallel', 'timeout-ms', 'request-file'], inbox: ['tag', 'kind', 'ref', 'about', 'why', 'result', 'detail', 'level', 'text', 'file', 'line', 'id', 'log', 'until', 'ids', 'answer', 'remote'], log: ['tag', 'text', 'file', 'remote'],
  checkpoint: ['tag', 'message', 'remote', 'next'], prune: ['tag', 'work', 'remote'], settings: ['set', 'unset'], usage: ['tag', 'session', 'marker', 'project-dir'], observe: ['text', 'ref', 'tag'], files: [], preflight: ['remote', 'probe', 'provider', 'allow-tool', 'probe-timeout-ms', 'probe-workspace', 'permission-mode'],
  awake: ['hours', 'remote'], check: ['plan', 'tier', 'tag', 'diff-base', 'task', 'timeout-ms'], design: ['tag', 'scope', 'verify', 'timeout-ms', 'remote'],
  ab: ['design', 'approved', 'selected', 'variants', 'mode', 'context', 'share', 'base', 'base-port', 'setup', 'copy', 'reuse', 'shared-file', 'scaffold-prompt', 'scaffold', 'variant', 'approach', 'branch', 'remote', 'prompt-file', 'prompt-dir', 'follow-up-file', 'provider', 'model', 'effort', 'difficulty', 'prefer', 'kind', 'timeout-ms', 'allow-tool', 'permission-mode', 'command', 'ready-timeout-ms', 'repeat'],
  'turn-plan': ['step', 'finish'],
  sketch: ['port', 'ttl-ms', 'remote'], showcase: ['branch', 'command', 'ready-timeout-ms'], workfolder: ['name'],
}
const flags = { omakase: ['yes'], 'plan-apply': ['schema', 'dry-run', 'commit'], yammy: ['interval', 'series', 'all', 'changed', 'handoff'], settings: ['global'], prune: ['comparisons'], session: ['from-head'], integration: ['no-push', 'now', 'enter', 'full'], task: ['force-other', 'dry-run'], checkpoint: ['handoff'], loop: ['dry-run', 'compact', 'detach', 'stop', 'stop-after-unit', 'configure', 'status', 'recover-metadata', 'push-each-unit', 'no-push-each-unit'], push: ['wait-ci'], deploy: ['wait-ci'], status: ['no-fetch', 'compact'], inbox: ['no-fetch', 'dry-run', 'yes', 'take', 'answers'], log: ['no-fetch'], beat: ['end'], claim: ['release'], awake: ['stop'], check: ['heavy', 'no-cache', 'allow-final'], brief: ['deep', 'full', 'summary'], ab: ['remove', 'prune-branches', 'restart', 'all'], sketch: ['all'], design: ['new'] }
// A preference or a kind of work that cannot be read, or that stands beside a pin of the user, is refused before the
// command starts.
const checkChoices = async (options) => {
  if (options.prefer === undefined && options.kind === undefined) return
  const { preferencesOf, workKindOf } = await import('./agent-policy.mjs')
  preferencesOf(options)
  workKindOf(options)
}
// Pictures of a running product, with --out also outside any Git project. A delegated session never starts a browser.
const omakaseLook = async ({ step: _, json: __, port, paths = '/', out, ...rest }, env = process.env) => {
  if (env.GUSTA_VIBE_UNIT || env.GUSTA_CHAT_TASK || env.GUSTA_ROLE) throw new SkillPackageError('맡긴 세션은 브라우저를 띄우지 않습니다: vibe omakase look은 호스트나 사용자가 실행합니다.')
  const usage = 'vibe omakase look --port <n> [--paths \'/ /a\'] [--out <folder>]'
  if (Object.keys(rest).length || !/^\d+$/.test(port ?? '') || out === '') throw new SkillPackageError(usage)
  const { arePaths, takePictures } = await import('./page-pictures.mjs')
  const pages = paths.split(/\s+/).filter(Boolean)
  if (out !== undefined) await refuseWorkspaceOut(out)
  const folder = out ?? await newLookFolder(Number(port), arePaths(pages), usage)
  const taken = await takePictures({ origin: `http://localhost:${Number(port)}`, paths: pages, out: folder })
  if (out === undefined && !taken.ok) await (await import('node:fs/promises')).rm(folder, { recursive: true, force: true })
  return { schemaVersion: 1, ...taken }
}
// A workspace of GUSTA goes once its work has landed, with the files that Git ignores in it.
const refuseWorkspaceOut = async (out) => {
  const [{ inspectWorkspace }, { worktreeHome }, path] = await Promise.all([import('./workspace.mjs'), import('./work-runtime.mjs'), import('node:path')])
  const workspace = await inspectWorkspace()
  if (workspace.git && path.resolve(out).startsWith(worktreeHome(workspace) + path.sep)) {
    throw new SkillPackageError('--out이 GUSTA 작업 폴더 안입니다. 작업 폴더가 정리되면 사진도 지워집니다. --out을 빼면 프로젝트 실행 폴더에 남습니다.')
  }
}
// Longer than the longest period of an omakase project, so that no proposal that is still open loses a picture.
const KEPT_LOOK_MS = 8 * 24 * 60 * 60_000
// The folder of a look without --out, a new one for each call: a picture that an answer names stays, and a failed look
// shows no older one as new. Older folders of such calls go here; those of the looks of a server (`l<n>`) never do.
const newLookFolder = async (port, valid, usage) => {
  if (port < 1 || port > 65535 || !valid) throw new SkillPackageError(usage)
  const [{ inspectWorkspace }, { runtimeRoot }, { mkdir, mkdtemp, readdir, rm, stat }, path] = await Promise.all([
    import('./workspace.mjs'), import('./work-runtime.mjs'), import('node:fs/promises'), import('node:path')])
  const workspace = await inspectWorkspace()
  if (!workspace.git) throw new SkillPackageError('Git 프로젝트 밖에서는 --out <folder>로 사진을 둘 폴더를 지정하세요.')
  const looks = path.join(runtimeRoot(workspace), 'looks')
  await mkdir(looks, { recursive: true, mode: 0o700 })
  for (const name of await readdir(looks)) {
    if (!/^port-\d+(-|$)/.test(name)) continue
    const old = path.join(looks, name), made = await stat(old).catch(() => null)
    if (made && Date.now() - made.mtimeMs > KEPT_LOOK_MS) await rm(old, { recursive: true, force: true })
  }
  return mkdtemp(path.join(looks, `port-${port}-`))
}
// Keep unrelated providers, servers and orchestration code off short command paths.
const actions = {
  omakase: async options => {
    if (options.step === 'look') return omakaseLook(options)
    if (['port', 'paths', 'out'].some((key) => options[key] !== undefined)) throw new SkillPackageError('--port·--paths·--out은 vibe omakase look에서만 씁니다.')
    return (await import('./vibe.mjs')).vibeOmakase(options)
  },
  yammy: async options => {
    const { isRunStep, refuseRunOptions, vibeYammyRun } = await import('./yammy-run.mjs')
    if (isRunStep(options.step)) return vibeYammyRun(options)
    refuseRunOptions(options)
    const result = await (await import('./vibe-yammy.mjs')).vibeYammy(options)
    if (options.step !== 'close' || !result.ok) return result
    try {
      const { choices } = await import('./choices.mjs')
      const language = await (await import('./ui-language.mjs')).readUiLanguage()
      const targetRoot = options.targetRoot, id = 'yammy:' + options.tag
      const { groups } = await choices({ targetRoot, language })
      if (groups.some(g => g.id === id)) result.gallery = await choices({ targetRoot, language, id, action: 'preview' })
    } catch { result.gallery = { retry: 'gusta choices serve' } }
    return result
  },
  integration: async (options) => {
    if (options.full && options.step !== 'status') throw new SkillPackageError('--full은 integration status와 함께 쓰세요.')
    const { vibeIntegration, integrationAnswer } = await import('./integration-run.mjs')
    const result = await vibeIntegration(options, { answer: integrationAnswer })
    if (!result?.verified || !result.landed) return result
    return (await import('./choice-finish.mjs')).afterChoiceLanding(options, result)
      .catch(() => ({ ...result, choices: { cleaned: false } }))
  },
  // The first routing of a local day starts the daily usage read (ARCH-16). A dry run starts nothing.
  loop: async (options) => {
    await checkChoices(options)
    return (await import('./vibe-loop.mjs')).vibeLoop(options, options.dryRun ? {} : { dailyRead: (await import('./usage-read.mjs')).startDailyRead })
  },
  ci: async (options) => (await import('./vibe-ci.mjs')).vibeCIWait(options),
  brief: async (options) => (await import('./vibe-brief.mjs')).vibeBrief({ ...options, json: Boolean(options.json) }),
  format: async (options) => (await import('./vibe-format.mjs')).vibeFormat(options),
  status: async (options) => (await import('./vibe.mjs')).vibeStatus(options),
  sync: async (options) => (await import('./vibe.mjs')).vibeSync(options),
  'plan-apply': async (options) => (await import('./spec-apply.mjs')).vibePlanApply(options),
  'plan-sync': async (options) => (await import('./vibe-plan.mjs')).vibePlanSync(options),
  'plan-push': async (options) => (await import('./vibe-plan.mjs')).vibePlanPush(options),
  push: async (options) => (await import('./vibe.mjs')).vibePush(options),
  deploy: async (options) => (await import('./vibe.mjs')).vibeDeploy(options),
  claim: async (options) => (await import('./vibe.mjs')).vibeClaim(options),
  beat: async (options) => (await import('./vibe.mjs')).vibeBeat(options),
  task: async (options) => {
    if (options.step === 'gaps') {
      // The readings run in this process: a stop or hang-up ends them and starts no further one.
      const stop = new AbortController()
      for (const name of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.once(name, () => stop.abort())
      options = { ...options, signal: stop.signal }
    }
    return (await import('./vibe-task.mjs')).vibeTask(options)
  },
  inbox: async (options) => (await import('./vibe-inbox.mjs')).vibeInbox(options),
  log: async (options) => (await import('./vibe-inbox.mjs')).vibeLog(options),
  checkpoint: async (options) => (await import('./vibe.mjs')).vibeCheckpoint(options),
  prune: async (options) => (await import('./prune.mjs')).vibePrune(options),
  settings: async (options) => (await import('./settings.mjs')).vibeSettings(options),
  usage: async (options) => (await import('./native-usage.mjs')).vibeUsage(options),
  observe: async (options) => (await import('./observe.mjs')).vibeObserve(options),
  files: async (options) => (await import('./vibe-files.mjs')).vibeFiles(options),
  preflight: async (options) => (await import('./vibe.mjs')).vibePreflight(options),
  awake: async (options) => (await import('./vibe.mjs')).vibeAwake(options),
  design: async (options) => (await import('./vibe-design.mjs')).vibeDesign(options),
  session: async (options) => {
    if (options.step === 'publish') return (await import('./session-publish.mjs')).retrySessionPush(options)
    if (options.step !== 'open') throw new SkillPackageError('vibe session open --kind <kind> --tag <tag>')
    return (await import('./integration-run.mjs')).openSessionWorkspace(options)
  },
  ab: async (options) => {
    const { AB_STEPS } = await import('./vibe-ab.mjs')
    if (!Object.hasOwn(AB_STEPS, options.step ?? '')) throw new SkillPackageError(`vibe ab <${Object.keys(AB_STEPS).join('|')}> <slug>`)
    for (const [key, step] of [['design', 'start'], ['selected', 'finish'], ['approved', 'keep']]) {
      if (options[key] !== undefined && options.step !== step) throw new SkillPackageError(`--${key}는 vibe ab ${step}에서 지정합니다.`)
    }
    if ((options.mode !== undefined || options.context) && options.step !== 'start') throw new SkillPackageError('--mode·--context는 vibe ab start에서 지정합니다.')
    if (options.share && options.step !== 'run') throw new SkillPackageError('--share는 vibe ab run --all에서 지정합니다.')
    if (options.difficulty !== undefined && !['start', 'run'].includes(options.step)) throw new SkillPackageError('--difficulty는 vibe ab start·run의 첫 세션에서 지정합니다.')
    if (options.prefer !== undefined && !['start', 'run'].includes(options.step)) throw new SkillPackageError('--prefer는 vibe ab start·run의 첫 세션에서 지정합니다.')
    if (options.kind !== undefined && !['start', 'run'].includes(options.step)) throw new SkillPackageError('--kind는 vibe ab start·run의 첫 세션에서 지정합니다.')
    if (options.effort !== undefined && !['start', 'run'].includes(options.step)) throw new SkillPackageError('--effort는 vibe ab start --scaffold-prompt와 run에서 지정합니다.')
    await checkChoices(options)
    return AB_STEPS[options.step](options)
  },
  sketch: async (options) => {
    const { SKETCH_STEPS } = await import('./vibe-sketch.mjs')
    if (!Object.hasOwn(SKETCH_STEPS, options.step ?? '')) throw new SkillPackageError(`vibe sketch <${Object.keys(SKETCH_STEPS).join('|')}>`)
    return SKETCH_STEPS[options.step](options)
  },
  // `check`: who may run project code on this machine, as bin/gusta.mjs asked before it reached the project (ARCH-43).
  showcase: async (options, { check }) => {
    const { SHOWCASE_STEPS } = await import('./branch-serve.mjs')
    if (!Object.hasOwn(SHOWCASE_STEPS, options.step ?? '')) throw new SkillPackageError(`vibe showcase <${Object.keys(SHOWCASE_STEPS).join('|')}>`)
    return SHOWCASE_STEPS[options.step](options, { check })
  },
  'turn-plan': async (options) => (await import('./turn-plan.mjs')).vibeTurnPlan(options),
  workfolder: async (options, { check }) => (await import('./work-folder.mjs')).vibeWorkFolder(options, { check }),
}

// Top-level gusta commands a session may reach for under vibe by mistake.
const TOP_LEVEL = ['lint', 'board', 'context', 'work', 'agents', 'migrate', 'outdated', 'install', 'agent-block', 'upgrade-context']
const shellWord = (word) => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`

// `vibe <command> --help`: that command's entries (each `  vibe <command>` line and the lines
// indented under it) and the common line; the whole help when the command has none.
export function commandHelp(command) {
  const blocks = [], lines = HELP.split('\n')
  for (const line of lines) {
    if (/^ {2}vibe \S/.test(line)) blocks.push([line])
    else if (/^ {3,}\S/.test(line) && blocks.length) blocks.at(-1).push(line)
    else blocks.push(null)
  }
  const own = blocks.filter((block) => block && (block[0].startsWith(`  vibe ${command} `) || block[0] === `  vibe ${command}`))
  return own.length ? `${own.map((block) => block.join('\n')).join('\n')}\n${lines.find((line) => line.startsWith('공통:'))}\n` : HELP
}

export async function runVibeCLI(args, { check } = {}) {
  // Words after `--` belong to the checked command (vibe check -- tool --help).
  const own = args.includes('--') ? args.slice(0, args.indexOf('--')) : args, asked = own.includes('--help') || own.includes('-h')
  if (!args.length || (asked && (args[0].startsWith('-') || !Object.hasOwn(allowed, args[0])))) { process.stdout.write(HELP); return }
  if (asked) {
    process.stdout.write(commandHelp(args[0]))
    return
  }
  const action = args.shift()
  // Git calls the merge driver with three file paths and reads the exit code.
  if (action === 'merge-state') {
    const result = await (await import('./vibe.mjs')).vibeMergeState(args)
    if (result.conflicts.length) { process.stderr.write(`STATE 충돌: ${result.conflicts.join(', ')}\n`); process.exitCode = 1 }
    return
  }
  if (!Object.hasOwn(allowed, action)) throw new SkillPackageError(TOP_LEVEL.includes(action) ? `${action}은(는) vibe 하위 명령이 아닙니다: gusta ${action} (vibe 없이, 같은 실행 경로로)` : `알 수 없는 vibe 명령: ${action}`)
  if (action === 'ci' && args.shift() !== 'wait') throw new SkillPackageError('vibe ci wait [옵션]')
  const options = {}
  if (action === 'brief') while (args[0] && !args[0].startsWith('--')) (options.roots ??= []).push(args.shift())
  if (['omakase', 'yammy', 'session', 'integration', 'design', 'usage', 'inbox', 'observe'].includes(action) && args[0] && !args[0].startsWith('--')) options.step = args.shift()
  if (action === 'files') { options.step = args.shift(); if (args[0] && !args[0].startsWith('--')) options.value = args.shift() }
  if (action === 'task') {
    options.step = args.shift()
    if (options.step === 'gaps') while (args[0] && !args[0].startsWith('--')) (options.tasks ??= []).push(args.shift())
    else if (args[0] && !args[0].startsWith('--')) options.task = args.shift()
  }
  if (['ab', 'sketch', 'showcase'].includes(action)) { options.step = args.shift(); if (args[0] && !args[0].startsWith('--')) options[action === 'showcase' ? 'branch' : 'slug'] = args.shift() }
  let command = null
  while (args.length) {
    const argument = args.shift()
    // One word after -- is a shell command string; several are one program and its arguments,
    // each quoted so the shell hands them over with their boundaries (sh -c '<script>' stays one).
    if (argument === '--') { const words = args.splice(0); command = words.length === 1 ? words[0] : words.map(shellWord).join(' '); break }
    if (argument === '--json') { options.json = true; continue }
    const key = argument.slice(2)
    if (argument.startsWith('--') && flags[action]?.includes(key)) {
      if (key === 'no-push-each-unit') { options.pushEachUnit = false; continue }
      options[key === 'no-fetch' ? 'fetch' : key === 'no-cache' ? 'noCache' : key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = key === 'no-fetch' ? false : true
      continue
    }
    const equals = argument.indexOf('=')
    const name = argument.slice(2, equals === -1 ? undefined : equals)
    if (!argument.startsWith('--') || !['target', ...allowed[action]].includes(name)) throw new SkillPackageError(`지원하지 않는 옵션: ${argument}`)
    const value = equals === -1 ? args.shift() : argument.slice(equals + 1)
    if (value === undefined || (value.startsWith('--') && name !== 'probe')) throw new SkillPackageError(`${argument} 값이 필요합니다.`)
    const field = name === 'target' ? 'targetRoot' : name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
    if ((action === 'ab' && ['context', 'share'].includes(name)) || ['allow-tool', 'verify', 'copy', 'reuse', 'set', 'unset', 'decide', 'waive'].includes(name) || (['plan-push', 'yammy'].includes(action) && name === 'commit') || (action === 'inbox' && ['ref', 'id'].includes(name)) || (action === 'turn-plan' && name === 'step')) (options[field] ??= []).push(value)
    else options[field] = value
  }
  if (action === 'check') {
    try { process.exitCode = await (await import('./vibe.mjs')).vibeCheck(options, command) } catch (error) {
      if (error.reason !== 'e2e-policy' || !options.json) throw error
      const { reason, stage, tier, rule, runner, command: refused } = error
      process.stdout.write(`${JSON.stringify({ schemaVersion: 1, ok: false, error: error.message, reason, stage, tier, rule, runner, command: refused })}\n`)
      process.exitCode = 1
    }
    return
  }
  try {
    const { compact, ...input } = options
    if (compact && action === 'loop' && !input.dryRun) throw new SkillPackageError('loop --compact는 --dry-run과 함께 쓰세요.')
    if (compact && input.section) throw new SkillPackageError('status --compact와 --section은 함께 쓸 수 없습니다.')
    const result = await actions[action](input, { check })
    // A brief is read by a model: markdown with an end line unless JSON is asked for.
    if (action === 'brief' && !options.json) {
      process.stdout.write(result.view ? (await import('./vibe-brief.mjs')).renderBriefView(result)
        : (await import('./spec-context.mjs')).renderBrief(options.full || options.deep ? result : (await import('./brief-delivery.mjs')).deliveryBrief(result)))
    } else if (action === 'sketch' && !options.json) {
      process.stdout.write((await import('./vibe-sketch.mjs')).renderSketch(options.step, result))
    } else if (action === 'yammy' && options.step === 'run-outcomes' && !options.json && result.ok) {
      process.stdout.write((await import('./yammy-run.mjs')).renderOutcomes(result))
    } else if (action === 'settings' && !options.json) {
      const { out, note } = (await import('./settings.mjs')).renderSettings(result)
      process.stdout.write(out)
      process.stderr.write(note)
    } else if (action === 'showcase' && !options.json) {
      const { out, note } = await (await import('./branch-serve.mjs')).renderShowcase(options.step, result)
      process.stdout.write(out)
      process.stderr.write(note)
    } else if (action === 'workfolder' && !options.json) {
      const { out, note } = (await import('./work-folder.mjs')).renderWorkFolder(result)
      process.stdout.write(out)
      process.stderr.write(note)
    } else if (compact) {
      const { compactStatus, compactPlan } = await import('./start-preview.mjs')
      printJSON(action === 'status' ? compactStatus(result) : compactPlan(result))
    } else printJSON(result)
    // The removal in one line for the person at the terminal. Standard output stays the JSON a caller parses.
    if (action === 'prune' && result.summary) process.stderr.write(`${result.summary}\n`)
    if (result.ok === false || (action === 'brief' && (result.view ? result.sourceComplete === false : result.complete === false))) process.exitCode = 1
  } catch (error) {
    if (!(error instanceof SkillPackageError)) throw error
    // A refused claim says who holds the task and how (claimed|unlanded|reserved|files; lost: the remote had it first).
    const claim = error.name === 'ClaimError' ? { claim: { task: error.task, owner: error.owner, reason: error.reason, lost: error.lost, ...(error.lane ? { lane: error.lane } : {}), ...(error.file ? { file: error.file } : {}) } } : {}
    printJSON({ schemaVersion: 1, ok: false, error: error.message, details: error.details ?? [], ...claim })
    process.exitCode = 1
  }
}
