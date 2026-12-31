# GUSTA 설치하기

[English](install.md)

GUSTA는 프로덕트 엔지니어를 위한 키트입니다. 원하는 것을 말하면 여러 안을 보여 주고, 고른 안을 구현하고, 그 결정을 다음 대화까지 남깁니다.

## 준비물

- Git과 Node.js 20 이상
- 설치하고 로그인한 에이전트 도구 하나. Claude Code와 Codex, Antigravity(`agy`)를 비롯해 공용 스킬을 읽는 도구를 쓸 수 있습니다.

## 설치

Git 저장소 최상위 폴더에서 실행하세요. `package.json`이 없어도 됩니다.

```sh
npm install -g @haeram/gusta@latest
gusta install
gusta check
```

CLI를 전역에 설치하지 않고 이번에만 쓰려면 `npx @haeram/gusta@latest install`을 실행하세요.

GUSTA for VS Code에서는 명령 팔레트의 **GUSTA: Install or Update Global CLI**로 첫 단계를 대신할 수 있습니다.

## 첫 요청

프로젝트에서 새 대화를 열고 원하는 것을 말해 보세요.

- Claude Code: `/gusta 목록을 날짜별로 보고 싶어요`
- Codex: `$gusta 목록을 날짜별로 보고 싶어요`
- Antigravity(`agy`)는 Claude Code와 같습니다. 그 밖의 도구에서는 “gusta 스킬로 목록을 날짜별로 볼 수 있게 해 줘”처럼 말로 요청하세요.

`agent-block: true`일 때 `gusta agent-block`을 실행하면 `CLAUDE.md`나 `AGENTS.md`에 프로젝트 변경 요청에는 GUSTA를 자동으로 부르고 질문에는 바로 답하라는 지침이 들어갑니다.
직접 부를 때만 쓰려면 `gusta config set auto-call false`를 실행한 뒤 `gusta agent-block`을 실행하세요.

## 커밋할 파일

새로 복제한 저장소와 작업 폴더에서도 같은 스킬을 쓸 수 있도록 `.gusta-lock.json`과 아래 폴더의 GUSTA 파일을 검토하고 함께 커밋하세요.

- Claude Code는 `.claude/skills/`를 씁니다.
- Codex를 비롯한 공용 스킬 사용 도구는 `.agents/skills/`와 `.agents/gusta/`를 씁니다.
- Codex 전용으로 설치하면 `.codex/skills/`와 `.codex/gusta/`를 씁니다.

지침 관리를 켰다면 지침 파일의 변경 사항도 검토하고 커밋하세요.

## 한 도구에만 설치하기

처음 설치하면 Claude Code용 스킬과 공용 스킬이 함께 설치됩니다. 한 도구에만 설치하려면 `gusta install` 대신 아래 명령 중 하나를 실행하세요.

```sh
gusta install --agent claude
gusta install --agent codex
```

Codex, Antigravity(`agy`), Copilot, Gemini, OpenCode, Cursor가 함께 쓸 공용 스킬은 `gusta install --agent shared`로 설치하세요.

## 업데이트

프로젝트에서 아래 명령을 실행하세요. 기본적으로 잠금 파일에 기록된 도구의 스킬을 갱신합니다.

```sh
npm install -g @haeram/gusta@latest
gusta install
gusta check
```

기존 프로젝트의 문서도 갱신하고 규칙을 점검하려면 대화에서 `/gusta update`를 입력하세요. Codex에서는 `$gusta update`를 씁니다.

## 처음 맡기기 전에

**명령 실행 권한** 기본 설정(`permission-mode: bypass`)에서는 코드를 작성하는 무인 세션이 승인이나 샌드박스 없이 명령을 실행하고 네트워크도 쓸 수 있습니다.
권한을 제한하려면 `gusta config set permission-mode acceptEdits`를 실행하세요. 이때도 파일은 묻지 않고 수정합니다. Codex는 이 모드에서 작업 폴더 샌드박스 안에서 코드를 작성합니다.

어느 모드에서든 Codex 검토·탐색 세션은 샌드박스 없이 실행됩니다. 쓰기를 막는 것은 프롬프트의 지시뿐입니다.
예외로 Yammy 기획 에이전트가 Codex를 쓰면 읽기 전용 샌드박스에서 실행됩니다.

**원격 브랜치** 기본적으로 `push: false`여도 GUSTA는 끝낸 작업을 별도 원격 브랜치에 올립니다.
이 업로드를 끄려면 `gusta config set session-push false`를 실행하세요. 단, `push: true`이거나 `land-via: pr`이면 계속 올립니다.

CLI 안내에서 [설정 확인](cli.md#설정-확인하기), [개발 의존성으로 버전 고정](cli.md#개발-의존성으로-버전-고정하기), [잠금 파일](cli.md#잠금-파일), [줄바꿈 문제](cli.md#새-작업-폴더에서-모든-스킬이-바뀌었다고-나올-때)를 볼 수 있습니다.
