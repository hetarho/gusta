# 3단계 — 프로토타입

서로 다른 안을 코드까지 만든 변형을 포트마다 띄우고 사용자가 하나를 고른다. 고른 변형은 참고 브랜치로만 남는다 — 이 checkout에 반영하지 않고, 4단계 태스크가 `ref:`로 그 브랜치를 참고해 구현한다.

SETTINGS `usage-measurement`가 true인 시작 대화는 [사용량 절차](../../gusta-start/references/usage.md)로 이 단계 전 기준선을 시작하고 마감 응답(실패·주차 포함)에 summary·로컬 artifact를 붙인다.

## 1. 변형 설계
- `vibe ab`는 고를 대안용이다. 한 브랜치의 동작 화면을 보여 주려면 `gusta web preview start --branch`(늘 켜진 서버가 없는 기기는 `vibe showcase serve --branch`)를 쓴다.
- 고른 개수(2~6)와 비교 축을 따른다. 남긴 와이어프레임(`spec/ideation/<slug>/<name>.html`)을 프로젝트 코드로 옮긴다. 한 장이면 같은 화면의 서로 다른 동작을 비교하고, 7개 이상이면 먼저 추린다.
- 변형마다 접근 하나: 목표·제약은 같고 방식은 확실히 다르게(사소한 차이 여럿보다 의미 있는 차이 하나). 사용자가 말한 안은 그대로 쓴다.
- 변형은 spec/을 고치지 않고 기존 SSOT 결정·계약을 지킨다. 결정을 바꿔야 성립하는 안이면 변형 설명에 그 결정 ID를 적는다(4단계 gusta-update-ssot 재료).
- UI 비교에 백엔드·인증·시드 데이터가 필요하면 있는 샌드박스(Storybook, ARCH의 mock 스위치)를 $PORT로 띄우고, 없으면 [scaffold](scaffold.md)를 읽고 쓴다.

## 2. 준비
- 이 대화의 첫 맡김 전과 맡긴 세션이 한도에 걸린 뒤에 `gusta agents brief`를 읽는다. 디자인 시안 외에는 고른 조합을 start에 `--prefer <tool>[/<model>][@<effort>][,…]`로 넘기고, 다른 조합이 돌았으면 이유와 함께 보고한다.
- `--provider`·`--model`·`--effort`는 사용자가 말한 것에만 쓴다.
- 디자인 시안만 start에 `--design polish,concept,layout`처럼 변형 수에 맞춰 완성도·창의적 콘셉트·배치 역할을 준다. 고난도 실험에만 `experiment`를 쓴다. 명시 선택을 우선하고 자동 배정에는 `--prefer`를 덧붙이지 않는다.
- 화면 비교가 아니면 start에 `--kind code`(글이면 `write`)를 준다.
- `vibe status --section summary`의 settings.ab-mode를 따른다. 이번만 우선순위를 말했으면 start에 `--mode speed|balanced|tokens`를 준다. 이어갈 때는 `vibe ab status`의 mode를 따른다.
- 속도 우선(speed)은 각 안을 바로 병렬로 만든다. 균형(balanced, 기본)·토큰 우선(tokens)은 이미 찾은 공통 타입·호출 계약만 start에 `--context <경로>:<시작줄>-<끝줄>`로 필요한 만큼 붙인다. 발췌는 합계 8 KiB 이내로 하고 이를 위한 탐색 세션은 열지 않는다.
- 추천 방식과 비교할 차이는 개별 접근에만 쓴다. 비밀값은 발췌와 공통 글에 넣지 않는다.

`vibe ab start <slug> --variants <n> --shared-file <공통> [--scaffold-prompt <file> | --scaffold <ref>] [--setup '<의존성 설치>'] [--reuse <의존성 폴더> ...] [--copy <미추적 파일> ...] [--prefer <조합>] --json`
- 미커밋 변경으로 거절되면 사용자 변경을 임의로 커밋하지 않고 묻는다.
- shared: 변형 공통 글 — 목표·제약·지킬 결정(`vibe brief` 블록)·볼 화면·완료 기준.
- start·run·exec·bench 결과의 `published.pushed:false`는 이유와 함께 보고한다 — 그 상태로는 다른 기기에서 이어 갈 수 없다.
- setup은 lockfile대로 설치(`npm ci` 등). `--copy`는 `.env.local`처럼 git에 없지만 실행에 필요한 파일만. `--reuse node_modules`(모노레포는 폴더마다)는 설치 대신 복사한다 — 오래된 설치·절대 symlink·postinstall 결과에 기대면 쓰지 않는다.

## 3. 병렬 구현 — 하위 세션
변형마다 그 변형의 접근을 `<dir>/<v>.md`에 쓴다.
- tokens에서 두 안 이상이 같은 독립 모듈을 새로 만들 때만 첫 run에 `--share a:c:src/util.ts`처럼 작성 안·받을 안·경로를 지정한다(여럿이면 반복). 실익이 작은 중복, 비교 축, mock은 제외한다.
- 두 안에 같은 파일 경로와 인터페이스를 적고, 받을 안도 복사 없이 구현할 수 있게 요구사항을 남긴다. 결과의 transfers에 skipped가 있으면 그 안의 동작을 확인한다.
- 기본: `vibe ab run <slug> --all --prompt-dir <dir> [--allow-tool '<태스크 검사 명령 규칙>'] --json`을 백그라운드로 한 번. 한 변형만은 `--variant <v> --prompt-file <file>`.
- 결과에 scaffoldTouched·scaffoldResidue가 있으면 [scaffold](scaffold.md)대로 처리한다.
- 디자인 시안은 CLI로 실행하고 각 결과의 design·provider·model과 대체 이유를 알린다. 검증된 아이콘 라이브러리 우선, 저품질 SVG 교체, 정보 계층·주요 버튼·간격·페이지 하단까지의 완성도를 확인한다.
- Claude가 summary로 이미지를 요청하면 기존 권한·정책·사용량 안에서 Codex에 요청하고 배치까지 확인한다. 불가하면 이유를 알리고 약한 장식을 덜어낸다.
- 디자인 시안 외에 발췌·파일 전달이 없을 때만 네이티브 하위 세션 도구도 된다(worktree 경로·shared+접근을 주고 커밋·서버·scaffold 수정은 금지). 같은 대화에서 역할만 바꿔 변형을 직접 만들지 않는다.
- 네이티브 하위 세션이 끝나면 `vibe ab publish <slug> --json`으로 변형을 커밋해 원격에 올린다.
- 변형은 영향 단위 테스트와 빠른 검사만 돌린다.

## 4. 보여 주고 고르기
- 화면이 있으면 `vibe ab serve <slug> --command '<개발 서버, 포트는 $PORT>' --json`(ARCH·package.json의 dev 스크립트, 예 `npm run dev -- --port $PORT`). 준비 실패(5xx·무응답)는 로그 tail로 원인을 보고하고 URL이 있다고 말하지 않는다. 3xx·4xx면 그 status도 말한다.
- 변형 결과에 `preview` 필드가 있으면 주소가 있는 변형은 `preview`를, 실패한 변형은 `previewError`를 준다. 어느 변형에도 `preview` 필드가 없을 때만 hub URL 하나를 주며 변형이 나란히 보이고 메모·choose를 남길 수 있다고 한 줄로 적고, `hub`가 null이면 serve를 다시 돌린다. VS Code 사용자에게는 GUSTA → Choices의 프로토타입 보기도 안내한다.
- 성능·동작 비교는 `vibe ab exec <slug> --command '<측정 명령>' --repeat 3 --json`. 실행 사이의 흔들림보다 작은 차이는 차이라고 하지 않는다.
- 비교표 하나: 변형 | 접근 | 측정값 | 볼 곳(view) | 장단점·위험. 추천은 근거와 함께 한 줄만.
- 특정 변형을 고쳐 보고 싶다면(말 또는 메모) `vibe ab run <slug> --variant <v> --follow-up-file <요청만>` 뒤 `vibe ab serve <slug> --variant <v> --command …`(hot reload가 없으면 `--restart`).
- 사용자가 다 봤다고 하면 `vibe ab status <slug> --json`의 feedback(메모·chosen)을 읽는다. chosen이 사용자가 말한 선택과 다를 때만 어느 쪽인지 묻는다.

## 5. 남기기
- 다른 기기에서도 고르려면 `vibe ab publish <slug>`로 최신 비교를 올리고 GUSTA → Choices를 안내한다. `choices list --json`의 `showcase:<slug>` 안에서 선택한 변형과 `vibe ab status <slug>`의 비교·hub 선택을 대조한다. 변경되거나 선택이 다르면 임의로 keep하지 않는다.
- 디자인 시안은 확정 선택한 안만 `vibe ab finish <slug> --variant <v> --selected <선택한 commit> --json`으로 원래 콘셉트를 보존해 마감한다. 실패하면 keep하지 않는다. design.fallback이면 이유와 원안 유지를 알린다.
- needsApproval이면 마감 변경과 미리보기를 보여 주고 멈춘다. 변경된 커밋을 다시 승인받아야 keep에 `--approved <마감 commit>`을 준다. 재개 시 status의 finish와 최신 commit을 대조한다. 이전 선택은 재승인이 아니다.
- 선택과 필요한 재승인이 끝나면 `vibe ab keep <slug> --variant <v> --approach '<영어 한 줄 접근>' --json` — scaffold를 뺀 참고 브랜치를 만들어 원격에 올리고 비교를 정리한다. 재사용할 독립 파일이 있으면 4단계 태스크 impl notes에 경로를 남긴다. 결과의 branch를 [단계 기록](ideation.md)대로 prototype에 적는다.
- `pushed:false`면 이유를 보고에 남긴다 — 다른 기기는 그 브랜치를 볼 수 없다. scaffoldIncluded·scaffoldResidue가 있으면 그 내용을 4단계 태스크 impl notes에 mock이라고 적는다. 실제 데이터 연결이 남았으면 4단계에서 태스크로 만든다.
- 고르지 않고 끝내거나 기획을 버리면 같은 턴에 `vibe ab stop <slug> --remove`로 비교를 끝낸다(미커밋 변경으로 거절되면 버릴지 묻는다). 나중에 보겠다면 서버·hub를 두고 늘 켜진 서버 아래에서는 `vibe ab serve`를 다시 돌려 `preview` 주소를, 늘 켜진 서버가 없을 때만 `vibe ab status <slug>`의 hub URL을 준다.
