# GUSTA

[English](README.md) · **한국어**

GUSTA는 **Claude Code와 Codex용 개발 스킬 모음**입니다. 만들 기능을 대화로 정하고 구현과 테스트를 맡기세요. 결정한 내용과 작업 목록이 저장소의 `spec/`에 남아 새 대화에서도 따로 설명할 필요 없이 작업을 이어 갈 수 있습니다.

## 설치하기

Node.js 20 이상이 필요합니다. 프로젝트에서 어떤 언어를 쓰든 Git 저장소 최상위 폴더에서 실행하면 됩니다.

```bash
npx @haeram/gusta@latest install
npx @haeram/gusta@latest check
```

GUSTA는 구현할 때 별도의 Git 작업 폴더(worktree)를 만듭니다. 그곳에서도 스킬을 쓸 수 있도록 `.claude/skills/`·`.codex/skills/`·`.codex/gusta/`에 설치된 파일을 확인하고 `.gusta-lock.json`과 함께 커밋하세요.

이제 **새 대화**를 여세요. 아래 예시는 Claude Code 기준입니다. Codex 목록에는 `$gusta`와 `$gusta-yammy`만 보입니다. 특정 단계를 지정하려면 `$gusta sketch`처럼 입력하세요.

처음 실행하기 전에 [권한과 원격 저장 설정](#맡기기-전에-확인할-설정)을 확인하세요. 이미 GUSTA를 쓰고 있다면 `/gusta update`로 스킬과 기획 문서를 함께 업데이트할 수 있습니다.

## 기능 하나를 기획하고 구현하기

만들고 싶은 기능을 한 문장으로 적어 보세요. `spec/`은 GUSTA가 만듭니다.

```text
/gusta 목록에 날짜 필터가 있으면 좋겠어
```

‘오늘’, ‘이번 주’ 같은 선택지만 둘지, 날짜를 직접 고를 수 있게 할지 GUSTA가 물어봅니다. 필요하면 시안이나 프로토타입을 보며 정할 수 있습니다. 기획 단계에서는 제품 코드를 건드리지 않고, 정한 내용을 `spec/ssot/`에, 할 일을 `spec/tasks/`에 적어 둡니다.

기획이 끝나면 터미널에서 `npx @haeram/gusta board`로 작업 목록을 확인하세요. 사용할 AI 도구나 브랜치를 아직 정하지 않았다면 대화창에 `/gusta init`을 입력하세요.

| 대화창에 입력할 내용 | GUSTA가 하는 일 |
| --- | --- |
| `/gusta` | **남은 작업을 바로 실행합니다.** 시작할 수 없으면 이유를 알려 줍니다. |
| `/gusta 날짜 필터를 지금 구현해 줘` | 기획 문서를 갱신하고 날짜 필터와 그 구현에 필요한 선행 작업만 진행합니다. |
| `/gusta review-code` | 코드를 수정하지 않고 개선할 점을 제안합니다. |

GUSTA는 작업별로 테스트하고 커밋한 뒤 변경 사항을 모아 통합 검사를 실행합니다. 보고서에는 검사 결과와 건너뛴 항목, 작업을 저장한 브랜치가 나옵니다.

**결정함**에는 AI가 대신 결정한 내용과 데이터 삭제 기준처럼 직접 정해야 할 문제가 남습니다. 터미널에서 `npx @haeram/gusta vibe inbox list`로 확인할 수 있습니다.

## 개선할 곳을 찾고 싶을 때

```text
/gusta-yammy 30분 동안 느린 부분을 찾아서 개선해 줘
/gusta-yammy 후보 보여 줘
/gusta-yammy 2번만 반영해 줘
```

Yammy는 개선안마다 브랜치를 따로 만듭니다. 효과와 테스트 결과를 비교해 보고 마음에 드는 안을 고르세요. 고른 안만 검증을 거쳐 반영합니다. `/gusta 알아서 해 줘`처럼 대상을 정하지 않고 맡겨도 Yammy가 시작됩니다.

기본적으로 **최대 2시간 동안 성능 개선**을 시도합니다. 요청에 적은 시간은 그때만 적용됩니다. 기본 시간을 한 시간으로 줄이려면 `/gusta preference yammy-hours 1`, 버그와 유지보수 문제까지 살펴보려면 `/gusta preference yammy-level quality`를 쓰세요.

## 맡기기 전에 확인할 설정

`/gusta preference`를 입력하면 현재 설정이 나옵니다. 아래 명령으로 설정을 바꾼 뒤에도 같은 방법으로 확인할 수 있습니다. 설정은 `spec/SETTINGS.md`에 저장됩니다.

| 항목 | 기본 동작 | 바꾸려면 |
| --- | --- | --- |
| 실행 권한 | 구현 세션은 대화창의 권한 설정과 별개로 승인이나 샌드박스 없이 명령을 실행할 수 있습니다(`permission-mode: bypass`). | 권한 제한 · `/gusta preference permission-mode acceptEdits` |
| 원격 저장 | `push: false`여도 완료한 작업과 검토를 마친 Yammy 후보를 별도 원격 브랜치에 올립니다. CI가 실행될 수 있습니다. | 기본 병합 설정(`land-via: merge`, `push: false`)에서 자동 업로드 끄기 · `/gusta preference session-push false` |
| 자동 호출 | `CLAUDE.md`나 `AGENTS.md`에 GUSTA 안내를 추가하면 프로젝트를 바꿀 때는 GUSTA를 먼저 쓰고, 질문에는 바로 답합니다. | 직접 부를 때만 쓰기 · `/gusta preference auto-call false` |

**작업 브랜치 업로드를 꺼도** 세션 기록과 기획 문서는 따로 동기화합니다. [기획 커밋은 통합 브랜치에 바로 올라갈 수 있습니다.](docs/branching.md#브랜치-전략)

### 터미널에서 여러 도구에 맡기기

스킬을 부르면 그 대화가 작업을 조정합니다. 터미널에서 시작할 때는 [조정자 하나를 선택](docs/cli.md#조정자-선택)합니다. `claude`와 `codex`는 설치한 스킬을 엽니다. `google`과 `openrouter`는 스킬 설치 없이 내장 대화로 기존 태스크를 조회하고 탐색·구현·리뷰를 맡길 수 있습니다.

Google 구독을 쓰려면 [Antigravity CLI](https://antigravity.google/docs/install/?tab=cli)에서 `agy`를 열어 로그인하고 아래 명령을 실행하세요. [OpenRouter](docs/cli.md#openrouter-연결)는 API 키와 모델을 설정한 뒤 `orchestrator=openrouter`를 선택하세요.

```bash
npx @haeram/gusta vibe settings --set orchestrator=google
npx @haeram/gusta run --dry-run
npx @haeram/gusta
```

내장 대화에서 `/board`로 태스크를 확인하거나 `/scout claude,google --context README.md 설치 안내에서 빠진 내용은?`으로 [병렬 탐색](docs/cli.md#여러-에이전트에-맡기기)을 제안하세요. 전송할 내용을 확인하고 `/approve`로 한 번 승인하거나 `/cancel`로 취소합니다. 조정자 설정과 작업자 배정은 별개입니다.

대화에 쓸 모델과 권한 모드를 추천받으려면 터미널에서 `npx @haeram/gusta agents`를 실행하세요.

## 더 알아보기

[개발 흐름](docs/workflow.md) · [브랜치와 검증](docs/branching.md) · [오래 맡기기](docs/autopilot.md) · [병렬 작업](docs/parallel-work.md) · [Yammy](docs/self-improve.md) · [CLI](docs/cli.md) · [툴킷](docs/cli.md#툴킷) · [사용량 측정](docs/usage-measurement.md)

[변경 이력](CHANGELOG.md) · [기여하기](CONTRIBUTING.md) · [MIT 라이선스](LICENSE)
