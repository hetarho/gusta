# brief 참조 연쇄: 결정 요청 (0.23.16–0.23.17)

자리를 비운 동안 진행한 조사와 확인할 결정이다. 바로 고칠 수 있는 것은 0.23.16·0.23.17로 배포했다. brief 원칙(CLAUDE.md 원칙 7 "`→!`·`→=`는 끝까지 싣는다")을 바꾸는 일은 아래 "확인할 결정"에 모았다.

## 1. 일어난 일

- 대상 프로젝트(공개 저장소, SSOT 결정 918개)에서 `vibe loop --request-file` 기획 단위가 태스크 6개를 만들었다. 첫 구현 단위가 Claude·Codex 모두 "adapter input exceeded 1 MiB"로 모델 호출 전에 실패했고, 도구를 바꿔도 같은 입력이라 session-failures로 멈췄다(0.23.11).
- 첫 태스크의 brief는 결정 904개였고, 전체 입력 176만 자 중 99.6%였다.

## 2. 측정: 결정 10개짜리 태스크가 SSOT 전체를 들고 간 이유

태스크 6개가 모두 같은 모양이다(현재 규칙, 대상 프로젝트 작업 트리 기준).

| 항목 | 값 |
|---|---:|
| 태스크가 인용한 결정 | 8–10개 |
| brief의 결정 | 904–905개 (SSOT 918개 중), 도메인 32개 |
| 결정 본문 | 78만 자 |
| 전송 JSON의 결정별 `via` 목록 | 72만 자 (결정 하나에 최대 73개) |
| 흐름·제약 절 | 3.5만 자 |
| 모델이 읽는 마크다운 | 96만 자 |
| 호스트→어댑터 전송 JSON | 173만 자 |

결정 904개를 처음 실린 경로로 나누면 인용 10, `→=` 863, 전역 규칙 31이다. 연쇄 경로는 둘이고, 둘 다 혼자서 SSOT 거의 전체에 닿는다(`src/spec-context.mjs`).

1. **결정의 참조**: `drain`은 strong 결정의 `→!`·`→=`를 끝까지 따른다. 대상 SSOT에는 `→=`가 1,625개, `→!`가 405개 있다. 번호 없는 참조(`→=ARCH`)는 `addDomain`으로 도메인 전체를 싣는다. `→=ARCH` 74개, 다른 도메인 전체 참조 상위 셋이 42·42·28개다.
2. **흐름·제약 절의 참조**: brief에 들어온 도메인마다 flow·constraints 절을 싣고, 그 절의 `→!`·`→=`도 따른다. 새 도메인에 닿을 때마다 그 절이 다시 다른 도메인을 부른다.

`taskPulled`(계획 단계 크기 예산의 taskChars, 0.23.16 페이지 전송의 "태스크 몫")도 같은 연쇄를 따른다. 그래서 904개 전부가 태스크 몫으로 잡힌다. 0.23.16에서는 페이지로 줄여도 한도를 넘어, 6개 태스크가 모두 모델 호출 없이 주차된다.

## 3. 규칙을 바꾸면 (코드 사본으로만 실험, 태스크 6개 범위)

| 변형 | 결정 | 도메인 | 모델이 읽는 양 | 전송 JSON |
|---|---:|---:|---:|---:|
| 지금 | 904–905 | 32 | 96만 자 | 173만 자 |
| 절의 `→=`만 끊기 | 904–905 | 32 | 94만 자 | 166만 자 |
| 결정의 `→=`를 아예 안 따르기 (절은 그대로) | 703–709 | 26–29 | 68만 자 | 88만–89만 자 |
| 결정의 `→=`는 한 단계만, 도메인 전체 `→=X`는 펼치지 않기 (절은 그대로) | 734–745 | 28–29 | 71만 자 | 93만–95만 자 |
| **C.** 바로 위 + 절의 `→=` 끊기 | 280–353 | 24–27 | 29만–35만 자 | 38만–46만 자 |
| **D.** 결정·절 어디서도 `→=`를 안 따르기 (`→!`·전역 규칙·도메인 범위는 유지) | 131–213 | 12–21 | 14만–22만 자 | 19만–29만 자 |

- 두 경로 중 하나만 끊으면 거의 줄지 않는다. 둘 다 끊어야 의미 있게 줄어든다.
- C는 태스크 결정이 직접 위임한 곳(`→=` 한 단계)을 남긴다. 끊는 것은 위임의 위임, 도메인 통째 참조, 흐름·제약 절에서 번지는 참조다.
- D는 `→=` 위임 자체를 싣지 않는다. 태스크가 인용한 결정의 정본 정의가 빠질 수 있다.
- C·D 모두 결정의 범위 규칙(cfg `brief: domain`, `always`)은 그대로다. 줄어드는 것은 참조를 따라가는 깊이다.

## 4. 이미 배포한 것

- **0.23.16**: 호스트가 어댑터에 쓰는 입력을 보내기 전에 잰다(loop 단위·리뷰어·작업 묶음 워커).
  - 1 MiB를 넘으면 brief를 태스크 몫만 싣고 나머지는 `vibe brief --summary`·`--section`으로 읽게 한다.
  - 그래도 넘으면 모델을 부르지 않고 태스크를 주차한다. 실패 횟수나 route-escalated로 세지 않는다.
  - 어댑터는 stdin을 한 UTF-8 스트림으로 읽는다. 조각마다 디코딩해서 64 KiB 경계의 한글이 깨지고 있었다(50만 자 중 38자).
- **0.23.17**: 주차 안내를 원인에 맞게 고쳤다. 태스크 몫이 대부분 참조 연쇄로 끌려온 결정이면, "태스크를 쪼개라" 대신 인용 수·연쇄로 실린 수·도메인 수를 말하고 그 참조를 좁히라고 한다.
- 대상 프로젝트는 위 규칙이 바뀌기 전까지 0.23.17에서도 실행되지 않는다. 6개 태스크가 모두 주차된다.

## 5. 확인할 결정

1. **원칙 7의 참조 깊이를 바꿀지.** 추천은 C다. 같은 태스크로 비교 측정한 뒤 적용한다.
   - 비교: 대상 프로젝트의 태스크 2–3개를 지금 규칙(페이지 전송)과 C로 각각 `vibe ab bench`에 돌린다. 끊긴 결정을 어긴 구현이 나오는지, 단위가 `vibe brief --section`으로 끊긴 결정을 찾아 읽는지 본다.
   - 함께 움직일 것: CLAUDE.md 원칙 7, FORMAT의 brief 설명(Reading 절), `src/spec-context.mjs`의 `drain`과 절 참조, `taskPulled`, `test/spec-context.test.mjs`.
2. **대상 프로젝트 쪽에서 참조를 좁힐지.** 규칙 변경과 별개로 `→=ARCH` 같은 도메인 통째 참조 74개와 흐름·제약 절의 `→=`를 구체적 결정 ID로 바꾸면 지금 규칙에서도 줄어든다. gusta-update-ssot 범위의 프로젝트 작업이다.
3. **전송 JSON의 `via` 목록.** 모델이 읽는 양은 바꾸지 않고 전송 크기만 40% 가까이 줄인다. 어댑터는 `via`를 why 줄을 그리는 데만 쓴다. 호스트가 why 줄을 만들어 보내면 된다. 1이 정해지면 효과가 작아서 우선순위는 낮다.
4. **페이지 기준.** 지금은 어댑터 한도(1 MiB, 문자 수)다. C를 적용해도 brief가 30만 자대이니, 모델 문맥 창 기준으로 바꿀지 함께 정한다.

## 6. 재현

대상 프로젝트를 얕게 복제한 뒤 패키지 루트에서 실행한다. 아무것도 쓰지 않는다(`vibe brief`가 Git 디렉터리에 남기는 태스크 시작 기록만 예외).

```js
// node measure.mjs <target> <T###...>
import { vibeBrief } from './src/vibe-brief.mjs'
import { renderBrief } from './src/spec-context.mjs'
const [root, ...ids] = process.argv.slice(2)
for (const id of ids) {
  const b = await vibeBrief({ targetRoot: root, task: id, coordination: null })
  const first = {}
  for (const d of b.decisions) first[d.via[0].kind] = (first[d.via[0].kind] ?? 0) + 1
  console.log(id, { json: JSON.stringify(b).length, markdown: renderBrief(b).length, decisions: b.decisions.length,
    domains: new Set(b.decisions.map((d) => d.domain)).size, text: b.decisions.reduce((n, d) => n + d.text.length, 0),
    via: b.decisions.reduce((n, d) => n + JSON.stringify(d.via).length, 0), first })
}
```

C 변형은 `drain`의 참조 따라가기를 아래처럼 바꾸고, flow·constraints 절의 참조를 따라가는 `follow`에 `ref.kind !== 'canonical'` 조건을 더한 것이다.

```js
const skip = ref.kind === 'canonical' && (ref.number === null || entry.via.every((via) => via.kind === 'canonical'))
if (TYPED.has(ref.kind) && !skip) await follow(ref, ref.kind, entry.id)
```
