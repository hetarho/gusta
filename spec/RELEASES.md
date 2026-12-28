---
gusta-kind: releases
---
# RELEASES

## waiting
- - 세션이 자기 작업 공간에서 돌린 작업 묶음이 반영된 뒤에도 열려 있어 같은 세션의 vibe loop가 거절되던 문제를 고쳤다

## 0.31.0 | 261228
- T662 서버 설정 9개의 이름이 바뀌었습니다(예: `web-port`, `web-hostnames`, `publish-external-hostname`). 옛 이름도 계속 입력할 수 있고, 저장해 둔 설정은 그대로 쓰입니다.
- T669 기획 문서의 도메인 이름을 바꿔도 결정 번호와 지난 기록이 그대로 이어지고, 옛 이름이 남은 문서는 gusta lint가 새 이름과 함께 알려 준다
- T671 사용자에게 보이는 동작은 그대로이고, GUSTA를 고칠 때 화면에서 되는 일은 명령이나 스킬로도 되게 한다는 원칙이 저장소의 작업 지침에 더해졌습니다.
- T672 gusta vibe status가 열린 기획마다 어느 단계까지 왔는지 함께 알려 줍니다. --section summary에도 열린 기획 목록이 나와, 웹 화면 없이 이어 갈 기획을 확인할 수 있습니다.
- T690 `vibe loop --review`가 만드는 수정 태스크가 고치는 태스크에 적힌 `run:`(도구·모델·에포트)을 그대로 이어받습니다. 난이도로 배정하는 도구에서는 수정도 원래 태스크와 같은 모델로 돕니다.
- T691 `vibe observe show`가 Claude 맡김 단위마다 요청 사이 대기가 5분을 넘은 횟수와 가장 긴 대기 시간을 보여 줍니다. 기록은 이 컴퓨터에만 남고 대화 내용은 담지 않습니다.
- T692 Claude loop 단위는 최근 세 단위에 5분 넘는 대기가 없었으면 5분 프롬프트 캐시로 시작해 비용을 줄입니다. 직접 지정한 캐시 수명은 그대로 씁니다.
- T715 새 태스크를 구현 전에 미리 읽어 빠진 결정과 충돌을 찾는 읽기 전용 세션의 바탕을 넣었습니다. 아직 쓸 수 있는 명령은 없습니다.
- T716 `vibe task gaps T012 T013`이 구현에 넘기기 전의 태스크를 읽기 전용 세션으로 한 번씩 읽고, 구현자에게 남은 결정과 인용한 결정과 어긋나는 곳을 태스크별로 보여 줍니다.
- T717 기획이 끝나면 새 태스크를 구현자처럼 한 번 읽어, 빠진 결정과 기존 결정과의 충돌을 구현 전에 정리합니다.
- T719 로비의 설정이 화면 · GUSTA · 연결 세 탭으로 나뉘어, 외부 접속 같은 항목을 끝까지 스크롤하지 않고 탭 한 번으로 찾는다.
- T720 `vibe task gaps`에서 모델이 형식에 맞지 않는 답을 내면 다시 묻지 않고 바로 그 태스크의 오류로 알려 줍니다.
- T689 난이도로 배정하는 도구에서 리뷰어가 워커와 같은 등급의 모델, 에포트 high로 시작합니다. 작은 작업의 리뷰가 필요 이상으로 비싼 모델을 쓰지 않습니다.
- T697 Antigravity 사용량을 모델 묶음별로 읽어, Gemini 묶음과 다른 회사 모델 묶음의 한도와 리셋 시각을 따로 보여 줍니다.
- T698 Antigravity에서 한 모델 묶음의 한도가 차면 그 묶음의 모델만 건너뛰고, 남은 묶음의 모델에는 계속 일을 맡깁니다.
- T699 조정자가 도구와 모델을 고정하지 않고 선호로 말할 수 있습니다. 한도에 걸렸거나 쓸 수 없는 조합은 이유를 남기고 다음으로 알맞은 조합으로 넘어갑니다.
- T700 `gusta work scout --prefer codex,claude/opus@high`처럼 탐색을 맡길 도구와 모델을 선호로 적을 수 있습니다.
- T701 `gusta vibe loop`와 `gusta work run`이 `--prefer`를 받아 워커를 선호한 조합부터 배정하고, 다른 조합으로 돌면 이유를 보여 줍니다. 끊긴 작업을 이어받아도 선호가 유지됩니다.
- T702 `gusta vibe ab`가 `--prefer`를 받아 첫 변형의 도구와 모델을 선호대로 정하고, 나머지 변형도 같은 조합으로 비교합니다.
- T703 Claude Code, Codex, Antigravity의 모델마다 잘하는 일, 약한 일, 알맞은 작업을 근거 수치와 함께 적은 표를 `gusta agents strengths`로 볼 수 있습니다.
- T704 `gusta agents brief` 한 번으로 도구별 남은 사용량, 리셋 시각, 모델별 강점을 함께 볼 수 있습니다. 모델은 부르지 않습니다.
- T705 터미널, VS Code Chat, 웹의 조정자가 일을 맡기기 전에 남은 사용량과 모델별 강점을 읽고 알맞은 도구를 고릅니다. 어디서 쓰든 기준이 같습니다.
- T706 기획과 실행 스킬도 남은 사용량과 모델별 강점을 읽고 태스크의 추천 모델과 맡길 도구를 고릅니다.
- T707 모델 강점 표의 근거가 되는 Arena 공개 순위를 키 없이 모읍니다.
- T708 `gusta agents strengths renew`가 최신 순위로 모델 강점 표를 다시 씁니다. 실패하면 이전 표를 그대로 쓰고, `restore`로 되돌릴 수 있습니다.
- T709 모델 강점 표가 일주일이 지나면 다음 브리핑 때 저절로 갱신을 시작합니다. 하던 일은 기다리지 않습니다.
- T710 서버를 켜 두면 모델 강점 표를 서버가 매주 갱신하고, 서버의 모든 프로젝트가 같은 표를 씁니다.
- T711 모델 강점 표의 주간 자동 갱신을 끌 수 있습니다: `gusta config set --global strengths-renew false`. 기본은 켜짐입니다.
- T712 CLI 안내서에 조정자의 선호(`--prefer`), 브리핑, 모델 강점 표의 사용법이 더해졌습니다.
- T713 사용하는 동작은 그대로입니다. 에이전트 도구가 설치된 컴퓨터에서도 GUSTA의 로비 테스트가 같은 결과를 냅니다.
- T714 사용하는 동작은 그대로입니다. GUSTA의 테스트가 컴퓨터 주인의 설정과 언어를 읽지 않아 어디서 돌려도 같은 결과를 냅니다.
- T718 사용하는 동작은 그대로입니다. 채팅의 Yammy 테스트가 새 배정 안내를 기준으로 검사합니다.
- T655 `gusta web` and `gusta vps` answer one subcommand table, and `gusta hyper` is its alias
- T656 Session instructions and answers to a session spell `gusta web`, and a test pins the word of each reader
- T657 The CLI's answers to a person spell `gusta vps`, and no visible string says hyper
- T658 The host guide is `docs/vps-setup.md`, the old path keeps a stub, and the docs spell `gusta vps`
- T659 README and README.ko name the places to use GUSTA, and the host install block ends with `gusta vps`
- T660 The site's start room shows the places agent and vps as tabs, with VS Code as a secondary line
- T661 The web client's visible product name is GUSTA
- T663 The seven environment variables take their new names, and each is set, stripped and looked for under both
- T664 The device cookie is set under both names and accepted under either, and the two external cookies take their new names
- T665 The `src/hyper-*` files and their tests take the prefixes `web-`, `host-` and `publish-`, with the five files and three reads that another version still needs
- T666 Identifiers and comments in the renamed modules lose the word hyper, and a test keeps it out
- T673 The entry skill called with no request names the open plans when no task remains
- T674 The end of a planning conversation closes its settled comparisons and removes the closed ones past their keep time
- T675 The reading of waiting comparisons moves to a core module that `gusta choices` and the web backend share
- T676 Serving one branch as a showcase is a core command with a user check before any Git and an end of its own
- T685 The web client's own identifiers and package name lose the word hyper, and its browser keys stay
- T686 A test lists the core modules that import a module of the screen, the host or the publishing, and none joins
- T687 The host's preview command serves a branch through the core module, and `list` and `stop` keep their own path
- T695 The removal stops a served branch past its limit and removes only what its own mark and record name
- T667 사용하는 방법과 화면은 그대로입니다. 웹 화면의 소스 폴더 이름이 `web/`으로 바뀌어, 소스에서 직접 빌드할 때는 이제 `npm run build:web`을 실행합니다.
- T668 로비가 서버 명령을 `gusta web`으로 실행합니다. 내부 스킬 `gusta-hyper`의 이름이 `gusta-lobby`로 바뀌어, 프로젝트의 GUSTA를 업데이트하면 스킬 폴더도 새 이름으로 바뀝니다.
- T723 브랜치 미리보기나 쇼케이스를 띄우거나 제품을 게시할 때, 시작하는 사이 다른 프로그램이 같은 포트를 가져가 실패하는 일이 거의 없어집니다.
- T670 이 저장소의 문서와 코드 주석이 결정을 HYPER-n 대신 WEB-n으로 인용합니다. 번호는 그대로여서 예전 기록의 HYPER-57은 지금의 WEB-57입니다. 명령과 동작은 바뀌지 않습니다.

## 0.30.1 | 261228
- T696 사용자에게 보이는 동작은 그대로이고, 프로젝트 사용자 설정 전달 테스트가 실행 계정의 홈 폴더와 상관없이 같은 결과를 냅니다.

## 0.30.0 | 261228
- T632 반복해서 말한 작업 지시를 gusta taste note로 기록하고, 세 번째 대화에서 기본값으로 삼을지 한 번 묻게 되었습니다. gusta taste default로 확정·거절·추가·삭제·목록을 다룹니다.
- T633 GUSTA가 시작하는 세션이 확정된 기본값을 소유자의 상시 지시로 따르고, 대화 중 반복해서 말한 지시는 조정자가 기록해 기본값 후보로 쌓습니다(터미널·에디터 대화 포함).
- T634 방의 서버가 세 번째 대화에서 센 기본값 후보를 답에 실어 보내고, 학습된 기본값과 후보를 모델 호출 없이 조회·확정·거절·삭제하는 경로를 제공합니다.
- T635 방의 대화에서 세 번째로 같은 지시를 하면 답 아래에 카드가 나와, 한 번 눌러 이 프로젝트나 모든 프로젝트의 기본값으로 정하거나 거절할 수 있습니다.
- T636 작업방 메뉴에 학습된 기본값이 생겼습니다. GUSTA가 배운 기본값과 아직 세고 있는 후보를 한곳에서 보고, 한 번 눌러 지우거나 지금 확정하거나 버릴 수 있습니다.
- T639 서버의 프로젝트 방에서는 모든 프로젝트에 적용되는 기본값을 대화 명령으로 직접 쓸 수 없고, 소유자가 카드나 메뉴에서 눌러야만 기록됩니다. 거절돼도 후보는 그대로 남습니다.
- T640 저장된 대화를 다시 열거나 계정을 바꿔도 반복한 지시가 한 대화로만 세어지고, 리뷰어·탐색 세션과 서버의 프로젝트 방에도 확정한 기본값이 전달되며, 어떤 접근 권한의 대화에서도 상시 지시를 기록하도록 안내합니다.
- T641 프로젝트에서 서버가 기능을 실행할 때 모든 프로젝트 기본값의 원문이 같은 기기의 다른 사용자에게 보이는 명령행에 더 이상 실리지 않습니다.
- T638 서버가 멈추거나 재시작해 끊긴 로비·방의 답변이 다음 시작 뒤 메시지를 다시 보내지 않아도 같은 세션에서 한 번 스스로 이어집니다.
- T642 재시작 뒤 이어 가는 답변이 이미 작업을 한 뒤 실패하면 같은 요청을 다시 실행하지 않고, 그동안 기다리던 사진과 글은 보낸 순서대로 다음 턴에 전달됩니다.
- T643 프로젝트에 GUSTA를 설치하거나 업데이트하면 push 설정과 관계없이 그 커밋이 원격에도 올라갑니다. 원격이 거절해도 설치는 유지됩니다.
- T644 방에서 GUSTA를 설치하거나 업데이트하면 카드가 폴더의 커밋과 반영 브랜치의 커밋이 각각 원격에 올라갔는지, 안 올라갔다면 그 이유를 알려 줍니다.
- T645 작업이 도는 동안 대화에서 새 답변이 시작되어도, 서버가 재시작된 뒤에도 방 목록에 그 작업의 진행 상태가 계속 보입니다.
- T646 스케치를 띄우거나 저장할 때 Sketch 뷰에 아직 보이지 않는 이유(저장 안 됨, 저장본과 다름, 와이어프레임 없음, 문서 형식 오류)를 바로 알려 주고, 미리보기에서 gif·webp·avif 그림도 보입니다.
- T647 방의 전시 정보가 열려 있지만 아직 저장되지 않은 스케치 미리보기를 이름, 주소, 연 날짜와 함께 따로 알려 준다
- T648 방의 Sketch 뷰가 미리보기만 열려 있고 저장되지 않은 스케치를 알림으로 보여 주고, 저장을 요청할 대화로 바로 데려갑니다.
- T649 태스크 검사 기록에 커밋, 종료 코드, 실패한 테스트 이름이 남고, 작업 단위의 영수증에서 명령마다 마지막 실행 결과를 볼 수 있습니다. `node --test` 기본 출력(✖)의 실패한 테스트도 이름으로 잡힙니다.
- T650 실패한 태스크 검사를 태스크 직전 커밋에서 한 번 더 돌려, 그 태스크가 만든 실패인지 전부터 있던 실패인지 가려내는 비교 기능을 추가했습니다. 자율 실행에는 다음 변경에서 연결됩니다.
- T654 스케치 안내 검사를 돌린 뒤 미리보기 서버가 8시간 동안 남던 문제를 고쳤습니다. 제품 동작은 그대로입니다.
- T681 작업 뒤 검사가 테스트 이름도 없이 깨지면 이전부터 있던 실패로 넘기지 않고 새 실패로 알리며, 변경 범위가 다른 검사의 이전 결과를 섞어 쓰지 않습니다.
- T651 맡긴 작업이 테스트를 새로 깨뜨리면 그 작업은 통합 브랜치에 합쳐지지 않습니다. 한 번 고칠 기회를 주고, 그래도 실패하면 명령과 실패한 테스트를 결정함에 남긴 뒤 다른 작업을 이어 갑니다.
- T652 맡긴 작업이 원래 실패하던 테스트를 만나면, 작업은 그대로 합쳐지고 그 테스트를 고칠 태스크가 하나 남습니다. 같은 테스트를 다시 만나면 새로 만들지 않고 보고서에 이미 있는 태스크를 적습니다.
- T653 작업 묶음의 워커가 새로 깨뜨린 검사가 있으면 그 작업을 한 번 돌려보내 고치게 하고, 그래도 남으면 막습니다. 전부터 실패하던 검사는 따로 수리 태스크로 남깁니다.
- T682 태스크가 만든 검사 실패는 수리가 어떻게 멈추든(주차·중단·바깥 작업 대기) 결정함에 남고, 해소될 때까지 그 세션의 작업이 통합 브랜치에 합쳐지지 않습니다.
- T683 자동 실행이 만든 검사 실패는 수리 작업이 바깥 일을 기다리거나 다시 계획돼도 기록에 남아, 고치거나 받아들일 때까지 그 세션의 변경이 합쳐지지 않습니다.
- T684 맡긴 작업이 원래 있던 테스트 실패를 만나 만든 수리 태스크가 바로 기획 브랜치에 올라가 다른 세션에서도 보이고, 그 실행이 아니라 다음에 남은 작업을 맡길 때 실행됩니다.
- T688 작업 묶음에서 실패한 검사를 이전 커밋과 비교하지 못하면 그 작업을 통합하지 않고 명령과 원인을 남겨 보류하며, 같은 레인의 다음 태스크에 이미 고친 수정 요청을 다시 보내지 않습니다.
- T694 맡긴 작업에서 실패한 검사를 작업 전 상태와 비교하지 못하면, 이제 그 작업을 합치지 않고 명령과 원인을 결정함에 남깁니다.

## 0.29.0 | 261227
- T631 기획 기록에서 이미 정해진 쇼케이스는 명령을 따로 실행하지 않아도 스케치 저장, 하이퍼 서버 시작, 정리(prune) 때 선택이 기록되고 고르지 않은 변형이 치워집니다.
- T637 기획이 ready로 끝난 쇼케이스는 고른 변형이 없어도 바로 정리되고, 보존 기간이 지나도 사용 중인 변형의 작업 폴더와 브랜치는 지워지지 않습니다.

## 0.28.0 | 261227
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
- T613 스케치 단계를 마치며 저장하면 남긴 와이어프레임이 선택으로 기록되고, 하나도 남기지 않으면 버린 것으로 기록되며 띄워 둔 시안이 함께 내려갑니다.
- T614 브랜치의 작업 화면이 방의 Showcase에 선택지 하나짜리 쇼케이스로 나타나고, 닫힘 안내와 시작 실패 알림이 미리보기 대신 스케치·쇼케이스라고 말합니다.
- T615 브랜치의 작업 화면이 쇼케이스 뷰에 하나의 안으로 걸려 고칠 점 말하기와 새 창만 보이고, 라이브 기록에서 브랜치 미리보기 줄이 사라졌으며, 빈 스케치·쇼케이스 뷰의 시작 버튼 글자가 또렷하게 보입니다.
- T616 화면 안을 고르거나 버리면 조정자가 같은 턴에 바로 남기거나 정리하고, 브랜치의 작업 화면을 쇼케이스로 보여 줍니다.
- T623 와이어프레임을 고른 스케치를 다시 열어 모든 안을 버리고 저장하면, 이전 선택이 남지 않고 버린 것으로 기록됩니다.
- T624 스케치에서 채택한 안을 모두 버려도, 그 사이 다른 기기에서 고른 다른 안은 지워지지 않고 그대로 남습니다.
- T625 대화에서 연 브랜치 화면의 변경 요청이 그 대화로 이어지고, 외부 접속에서도 브랜치 화면이 선택 버튼 없는 단일 화면으로 보입니다.
- T628 다른 기기가 같은 이름의 와이어프레임을 고쳐 다시 고른 뒤에는, 이 기기에서 스케치를 버려도 그 새 선택이 지워지지 않고 그대로 남습니다.
- T629 스케치를 버렸는데 다른 기기에서 그 뒤에 고른 와이어프레임이 남아 있으면, 저장 결과가 그 최신 선택이 유지됐다고 알려 줍니다.
- T630 사용자가 보는 동작은 바뀌지 않았습니다. 최종 검사를 막던 서버 테스트가 미리보기 실패 알림의 새 문구를 기다리도록 고쳤습니다.

## 0.27.3 | 261227
- -
