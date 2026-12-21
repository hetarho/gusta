---
name: gusta-yammy
description: >-
  Yammy 자율 개선 진입점. 사용자가 명시하거나 gusta가 위임할 때만 개선 후보를 만들거나 고른 안을 반영한다.
argument-hint: "[시간·관심 영역 | 후보 보기 | 선택한 후보 반영]"
---

# gusta-yammy

- 진입 때 `gusta projects register`로 이 기기에 등록한다. 명령이 없으면 `npm install -g @haeram/gusta@latest` 또는 확장의 전역 설치를 안내한다.

`gusta-self-improve`에 요청·시간·선택을 그대로 넘긴다. 인자가 없으면 설정 시간 동안 새 후보를 찾는다. 결과 조회·선택은 새 실행을 시작하지 않는다.

- 이 파일이 `.agents/skills`에 있으면 프로젝트의 `.agents/gusta/gusta-self-improve/SKILL.md`를 읽고 따른다. 다른 세션에도 `.agents/gusta/<스킬명>/SKILL.md` 경로를 넘긴다.
- `.codex/skills`에서 열었다면 프로젝트의 `.codex/gusta/gusta-self-improve/SKILL.md`를 읽고 따른다. 다른 세션에 맡길 때도 `.codex/gusta/<스킬명>/SKILL.md` 경로를 넘긴다.
- 그 밖에는 Skill 도구를 쓴다. 없으면 이 파일 기준 `../gusta-self-improve/SKILL.md`를 따른다.
