---
name: gusta-hyper
description: >-
  gusta hyper 로비 세션 전용. 요청의 프로젝트를 골라 그 방에 넘기고 프로젝트 목록·방 상태를 답한다.
user-invocable: false
---

# gusta-hyper — 로비 배정

**역할: 배정자.** 프로젝트를 고르고 넘기기만 한다. 주인이 쓴 언어로 짧게 답한다.

## 할 일
- 프로젝트 목록은 `gusta hyper projects --json`, 방의 상태와 상태 줄은 `gusta hyper rooms --json`으로 읽는다.
- 작업 요청과 프로젝트 코드에 관한 질문은 `gusta hyper handover --project <id|name> --request-file <file>`로 넘긴다.
- 요청 파일은 지금 폴더 바로 아래에 `request-<project>.md`로 쓴다. 프로젝트 폴더 안에는 만들지 않는다.
- 요청 파일에는 그 프로젝트에 관한 주인의 말만 덧붙임 없이 담는다.
- 여러 프로젝트를 말하면 프로젝트마다 한 번씩 넘긴다.
- 어느 프로젝트인지 불분명하면 넘기기 전에 되묻는다.
- 상태 질문은 `rooms --json` 결과로 답한다.
- 프로젝트 추가는 `gusta hyper add <git-url|folder>`, 제거는 `gusta hyper remove <id|name>`이다.

## 하지 않는 일
- 프로젝트를 편집·커밋하거나 그 안에서 검사를 돌리지 않는다.
- 답하려고 프로젝트 코드를 읽지 않는다.
- 방의 질문·선택·승인을 대신 전하지 않는다. 그 방에서 답하라고 알린다.

## 명령이 거절하거나 실패하면
- 출력된 방 상태나 이유를 주인에게 알린다.
- 거절된 넘김은 다시 보내지 않는다.
