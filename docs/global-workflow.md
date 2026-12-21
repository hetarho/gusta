# 전역 CLI와 프로젝트

Git과 Node.js 20 이상이 있는 장비에서 `npm install -g @haeram/gusta@latest` 후 `gusta`를 실행한다. VS Code에서는 신뢰하는 창에서 **GUSTA: Install or Update Global CLI**를 선택한다. 로컬과 원격 호스트는 서로 다른 장비다. 확장은 프로젝트의 npm 의존성을 실행하지 않는다.

- 첫 대화형 실행이나 확장 설치 직후 언어, 조정자, 구현 도구와 권한을 고른다. 취소하면 기존 값을 유지한다. `gusta setup`으로 다시 설정한다. 프로젝트별 설정이 전역 설정보다 우선한다.
- 상위 폴더에서 `gusta new`, 터미널 홈의 `/new-project` 또는 확장의 **New Project**를 선택한다. 폴더 이름 다음에 VISION을 작성한다. 누구의 어떤 문제를 풀고, 제품으로 어떤 결과를 내며, 어떤 가치를 지켜야 하는지 먼저 묻는다. 세 답변을 확인하거나 초안으로 남긴 뒤 기술 스택을 정한다. 미정인 항목은 비워 둘 수 있다.
- 프로젝트 생성 시 새 하위 폴더에서 `git init`을 자동 실행하고 VISION과 기본 문서, 스킬을 첫 커밋에 담는다. 상위 폴더가 저장소여도 새 프로젝트에는 독립된 이력을 만든다. 기존 경로는 재사용하지 않는다. 대화 수준의 기본값은 `mid`다.
- 비대화형 명령은 `gusta new <이름> [--problem <대상과-문제>] [--plan <제품과-결과>] [--value <핵심-가치>] [--confirm-vision] [--stack <스택>] [--level novice|mid|expert] --json`이다. 세 답변을 모두 직접 확인했을 때만 `--confirm-vision`을 쓴다. 초안으로 만들었다면 새 프로젝트의 에이전트 대화에서 `/gusta vision`으로 이어 간다.
- 스킬로 현재 폴더에서 새 프로젝트를 시작할 때도 STATE 골격을 만든 뒤 `gusta taste init --init-git`으로 Git과 VISION을 준비한다. 기존 Git 저장소에서는 이력을 유지하며, 기존 작업 파일을 자동 커밋하지 않는다.
- `gusta projects register`는 설치된 스킬이나 기존 spec이 있는 프로젝트를 등록한다. 설치와 스킬 진입에서도 실행한다. STATE의 `gusta-registered` 값은 등록한 적이 있다는 표시다. 다른 장비의 true를 신뢰하지 않고 기기별 목록을 대조한다. 경로와 기기 식별 정보는 저장소에 쓰지 않는다. STATE가 없으면 먼저 등록하고 부트스트랩 때 표시한다.
- `gusta projects list --json`으로 등록과 업데이트 결과를 조회한다. `gusta projects remove --target <경로>`는 목록에서만 지운다. 다음 사용 때 다시 등록할 수 있다. 연결된 worktree는 하나로 센다.
- 전역 버전이 오르면 프로젝트마다 지정된 로컬 `land`(미정·`current`면 HEAD)에서 `gusta-update-<version>` 로컬 브랜치를 만든다. 스킬, 잠금 파일, STATE 등록 표시, 빠진 VISION·TASTE 골격과 병합 가능한 FORMAT 변경을 검토하고 직접 병합한다. `agent-block: true`일 때만 지침 파일의 관리 블록도 갱신한다. 현재 checkout, 인덱스, 미커밋 변경, 기존 브랜치와 원격은 유지한다. 충돌, 사라진 경로, Git이나 커밋이 없는 경우 등은 개별 보고한다. `gusta projects update`로 다시 시도한다.
- `gusta outline --json`은 시각화와 탐색을 위한 문서 인덱스다. Markdown의 YAML frontmatter로 문서 종류, SSOT 상위 도메인과 먼저 읽을 결정을 지정한다. 상위에서 하위 순으로 탐색하고 상세 결정은 기존 brief로 조회한다. 명시한 필수 참조와 위임은 계속 끝까지 검사한다. `gusta migrate --headers --dry-run`으로 기존 문서의 헤더 추가를 미리 본다.

## 등록 범위와 복구

등록 정보는 전역 SETTINGS 옆의 `projects/`에 프로젝트당 한 파일로 저장한다. 기본 위치는 `~/.config/gusta/projects/`이고 절대 경로인 `XDG_CONFIG_HOME`을 지원한다. 이전 터미널의 최근 폴더는 최초 한 번만 가져온다. 이 목록에 없는 기존 프로젝트는 프로젝트에서 `gusta`를 열거나 `gusta projects register --target <경로>`로 추가한다. 장비 전체의 파일을 검색하지 않는다.

npm 설치 과정에서는 질문을 띄우지 않는다. 설치 스크립트를 껐다면 다음 전역 실행 때 업데이트를 확인한다. 업데이트 브랜치를 만들려면 설치 파일이 기준 브랜치에 커밋돼 있어야 한다. 로컬에서 고친 스킬은 충돌로 남긴다. 목록에 표시된 원인을 해결하고 `gusta projects update`로 다시 준비한다. 같은 버전의 기존 브랜치는 덮어쓰지 않는다.

## 기존 문서에 계층 추가

1. `gusta migrate --headers --dry-run`으로 파일을 확인하고 `gusta migrate --headers`를 실행한다. 활성 문서와 툴킷 기록에 빠진 키만 더한다. 완료 기록과 툴킷 내부 파일은 유지한다.
2. 공통 규칙을 갖는 문서에는 `gusta-parent: none`, 하위 문서에는 `gusta-parent: <상위 도메인 ID>`를 적는다. `gusta-first: [1, 2]`는 이 문서에서 먼저 볼 활성 결정 번호와 순서다. 아직 정하지 않았으면 `[]`로 둔다.
3. `gusta lint`로 부모 누락, 순환, 유효하지 않은 결정을 확인한다. `gusta outline --kind ssot --json`은 문서당 첫 8 KiB 내에서 노드와 부모·자식 관계를 읽는다. `gusta vibe brief <결정 ID> --only first`로 상위 규칙부터 읽고 필요한 결정만 더 본다. 새 프로젝트의 기본 범위는 `cited`다. 기존 `brief`와 `always` 설정은 유지된다.

제품의 최상위 가치와 사용자 선택을 관리하는 방법은 [제품의 방향과 취향](vision-and-taste.md)에서 확인한다.
