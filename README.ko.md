# <img src="https://gusta.haeram.me/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

[English](README.md) · **한국어**

**보고 나서 정하세요.** 프로덕트 엔지니어를 위한 kit입니다. AI가 여러 안을 만들고, 우리가 고르면, 고른 안을 구현합니다.

![작품을 날짜로 거르는 두 가지 배치 중 목록 옆 달력 대신 목록 위 날짜 막대를 고르고, 막대에서 날짜를 골라 목록을 좁힙니다.](https://gusta.haeram.me/assets/img/choose-ko.svg)

*제품 화면을 캡처한 것이 아니라 진행 과정을 그린 그림입니다.*

## 시작하기

Git과 Node.js 20 이상을 설치한 뒤 프로젝트의 Git 저장소에서 실행하세요.

```sh
npm install -g @haeram/gusta@latest
gusta install
```

> **기본 설정에서는** 작업을 맡긴 세션이 별도 승인 없이 명령을 실행하고, GUSTA가 완료한 작업을 별도의 원격 브랜치에 올립니다. [맡기기 전에 확인할 설정](#맡기기-전에-확인할-설정)을 읽어 보세요.

Claude Code에서 새 대화를 열고 `/gusta 목록을 날짜별로 보고 싶어요`라고 입력하세요. Codex에서는 `$gusta 목록을 날짜별로 보고 싶어요`라고 입력하세요.

- [**에이전트에서 쓰는 GUSTA**](docs/install.ko.md)는 Claude Code, Codex, Antigravity(`agy`)와 공유 스킬을 읽는 다른 도구에서 동작합니다. Git과 Node.js 20 이상이 필요합니다.
- [**VPS에서 쓰는 GUSTA**](docs/vps-setup.md#한국어)는 systemd가 있는 Linux 서버에 띄워 두고 휴대폰으로 사용합니다.

편집기에서는 [**VS Code용 GUSTA**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta)를 쓰세요.

## 보고 고릅니다

화면을 바꾸는 요청을 하면 GUSTA가 먼저 와이어프레임 두 장을 보여 줍니다. 작품 제목이 길다면 제목이 들어갈 자리를 넉넉히 두려고 날짜 막대를 목록 위에 놓은 안을 고를 수 있습니다. 두 안을 섞거나 모두 버려도 됩니다.

날짜를 바꾸면 목록이 얼마나 빨리 바뀔까요? 직접 써 봐야 판단할 수 있다면 GUSTA가 동의를 구한 뒤 코드로 프로토타입을 2~6개 만듭니다. 나란히 놓고 써 보세요. 고른 안은 구현할 때 참고하도록 별도 브랜치에 남습니다. [여러 안을 비교하는 방법](docs/workflow.ko.md)

## 두 가지 진입 스킬

**GUSTA**는 요청과 선택을 명세와 태스크로 정리합니다. 기획이 끝나면 `/gusta`만 입력하세요. Codex에서는 `$gusta`를 씁니다. 남은 태스크를 구현하고 결과를 검증합니다.

뜻밖의 제안이 궁금할 때는 **[Yammy](docs/self-improve.ko.md)**를 써 보세요. `/gusta-yammy`(Codex에서는 `$gusta-yammy`)를 입력하면 기획 에이전트가 조정자와 함께 한 가지 제안을 직접 써 볼 수 있게 만듭니다. 채택할지는 우리가 정합니다.

**Yammy 오마카세**는 프로젝트를 통째로 agent에게 맡깁니다. 내 서버의 웹 로비에서 누르고 1일, 3일, 7일 중에 고르세요. agent끼리 무엇을 만들지 정하고, 제안을 스스로 채택하고, 결과를 공개 주소에 한 번 배포합니다. 배포가 끝나거나 멈출 이유가 생기면 그때 부릅니다.

## 맡기기 전에 확인할 설정

VS Code의 **Config**나 터미널의 **설정**에서 각 값과 출처를 확인하세요. 프로젝트 설정, 전역 설정, 패키지 기본값 순으로 적용합니다. [설정과 상속 규칙](docs/cli.md#설정-확인하기)

| 항목 | 기본 동작 | 바꾸는 방법 |
| --- | --- | --- |
| 실행 권한 | `permission-mode: bypass`에서는 대화창 권한 설정과 별개로 구현 세션이 승인이나 샌드박스 없이 명령을 실행할 수 있습니다. | `permission-mode`를 `acceptEdits`로 바꾸세요. Codex 리뷰어와 scout은 어느 모드에서나 샌드박스 없이 실행됩니다. 네트워크 사용, push, 체크아웃 밖 쓰기는 프롬프트로만 제한합니다. |
| 원격 브랜치 | `push: false`여도 완료한 작업과 이전 실행에서 검토를 마치고 저장한 Yammy 후보를 별도 원격 브랜치에 올립니다. CI가 실행될 수 있습니다. | `land-via: merge`, `push: false`일 때 `session-push`를 `false`로 바꾸면 업로드를 끌 수 있습니다. |

작업 브랜치 업로드를 꺼도 [세션 기록과 명세는 계속 동기화합니다](docs/branching.md#브랜치-전략).

## 터미널에서 여러 도구에 맡기기

`gusta`를 실행해 프로젝트를 열고 조정자를 고르세요. 조정자에게 작업 배정을 부탁하고 [터미널](docs/cli.md#터미널-화면)에서 에이전트의 진행 상황을 확인하거나 질문에 답하세요.

## 휴대폰에서 작업하기

`gusta vps`로 [서버를 설정](docs/vps-setup.md#한국어)하고 휴대폰을 연결하면 질문에 답하거나 브랜치별 미리보기를 볼 수 있습니다. **공개 미리보기 주소를 아는 사람은 누구나 열어 볼 수 있습니다.**

## 철학

**우리는 큐레이터입니다.** 큐레이터는 전시에 걸 작품과 관람객이 작품을 만날 순서를 고릅니다. 우리도 제품에 무엇을 담고 무엇을 먼저 보여 줄지 고릅니다. **우리의 취향이 곧 제품입니다.**

## 이름

라틴어 *gusta*는 ‘맛보라’, 스페인어 *me gusta*는 ‘마음에 든다’라는 뜻입니다. 다음 문장의 첫 글자를 모으면 GUSTA가 됩니다.

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> 취향을 늘 심어 가꾸고, 네 취향을 세상에 열어 보여라.

## 더 알아보기

[설치](docs/install.ko.md) · [개발 흐름](docs/workflow.ko.md) · [선택](docs/choices.md) (영어) · [Yammy](docs/self-improve.ko.md) · [VS Code](vscode/README.md) (영어) · [사용량 측정](docs/usage-measurement.md) (영어)

[프로젝트 관리](docs/global-workflow.md) · [브랜치와 검증](docs/branching.md) · [오래 맡기기](docs/autopilot.md) · [병렬 작업](docs/parallel-work.md) · [CLI](docs/cli.md) · [툴킷](docs/cli.md#툴킷) · [프로토타입 코드 재사용 실험](docs/history/variant-reuse/README.md)

[홈페이지](https://gusta.haeram.me/ko/) · [변경 이력](CHANGELOG.md) (영어) · [기여하기](CONTRIBUTING.md) · [MIT 라이선스](LICENSE) (영어)
