# 화면 변경과 업그레이드

## 바꿀 수 있는 것
- 색·글꼴은 테마 값으로 바꾼다.
- 새 화면은 클라이언트 부품으로 만든 화면 정의다. 정의에는 코드를 넣지 않는다.
- 내장 화면(페어링·홈·로비·방·승인 카드·계정)은 테마 값으로만 바꾼다.

## 거절
- 부품으로 만들 수 없는 화면은 거절하고, 없는 부품·데이터·동작이 무엇인지 말한다.
- 내장 화면의 배치·구성을 바꿔 달라면 거절하고, 테마 값만 바꿀 수 있다고 말한다.
- 서버 동작·스킬·기획·구현·검증 규칙은 이 방법으로 바꾸지 않는다. GUSTA 버전으로만 바뀐다고 말한다.
- 거절한 것을 설치된 패키지를 고쳐 해내지 않는다.

## 화면 변경
주인의 폴더는 `${XDG_DATA_HOME:-$HOME/.local/share}/gusta/hyper/owner/`다. 이 폴더의 Git은 직접 다루지 않는다.

1. `gusta hyper screens list`로 지금의 추가분을 본다. 폴더가 없으면 이때 생긴다.
2. 그 폴더의 `theme.json` 값이나 `screens/<id>.json` 정의를 쓴다.
   - 부품·테마 토큰·데이터 출처·링크 대상은 실행 중인 `gusta.mjs` 패키지의 `src/hyper-catalog.json`에서 읽는다.
   - 버튼은 로비에 요청을 보내기만 한다. 요청 글은 주인이 말하듯 쓴다.
3. `gusta hyper screens check <file>`로 검사하고, `refused`면 출력대로 고친다. `<file>`은 전체 경로다.
4. `gusta hyper screens note --name <name> --purpose <text> --file <path>...`로 추가분을 적는다.
   - `--file`에는 그 추가분의 파일을 모두 `theme.json`·`screens/<id>.json` 꼴로 적는다.
   - 있는 추가분을 고칠 때는 같은 `--name`을 쓴다.
5. `gusta hyper owner candidate`로 dev에 올리고, 출력된 링크를 주인에게 준다. 검사의 `warning` 줄도 함께 전한다.
6. 로비에서 주인의 답을 기다린다.

## 주인의 답
- 주인이 두라고(keep) 답하면 `gusta hyper owner keep`, 버리라고(drop) 답하면 `gusta hyper owner drop`을 실행한다.
- 로비의 답이 없으면 둘 다 실행하지 않는다.
- prod가 스스로 이전 상태로 돌아갔으면 주인에게 알린다.
- 주인이 마지막 반영을 되돌려 달라면 `gusta hyper owner undo`를 실행한다.
- 답을 받기 전에 다른 변경을 요청받으면, 같은 후보에 담겨 함께 keep·drop된다고 먼저 말한다.

## 추가분 제거
1. `gusta hyper screens list`에서 이름을 확인하고 `gusta hyper screens remove <name>`을 실행한다.
2. `Kept shared files`가 나오면 그 파일에서 지운 추가분의 내용만 빼고 다시 검사한다.
3. 화면 변경의 5~6단계와 '주인의 답'을 그대로 따른다.

## 업그레이드
1. `gusta hyper upgrade start`를 실행한다. 추가분 이관은 이 명령이 한다.
2. `gusta hyper upgrade report`의 결과를 추가분마다 전한다.
   - 그대로 유지(kept)
   - 바뀜(changed): 무엇이 바뀌었는지
   - 불가(not possible): 왜인지
3. 출력에 따라 마무리한다.
   - `Kept version`: 추가분이 모두 그대로라 prod까지 옮겨졌다. 결과를 전하고 keep을 묻지 않는다.
   - `prod returned`: 새 버전이 뜨지 않아 prod가 이전 버전으로 돌아갔다고 전한다. 후보는 남아 있으니 다시 keep할지 drop할지 묻는다.
   - `Prod moves to`에서 끊겼다(prod 재시작): `gusta hyper upgrade status`의 `Current`로 결과를 확인해 전한다.
   - `Check <링크>`: dev 링크를 주고 '주인의 답'대로 keep·drop한다. `The move to prod failed`가 있으면 이유도 전한다.

- 업그레이드 중에는 어떤 추가분도 손으로 고치지 않는다.
- 불가로 보고된 추가분은 꺼진 채 목록에 남는다.
- 그 추가분은 주인이 요청할 때만, 업그레이드의 keep·drop 뒤에 화면 변경으로 다시 쓴다.
