# 브랜치 전략과 검증

[README](../README.ko.md) · [개발 흐름](workflow.ko.md) · **브랜치·검증** · [오래 맡기기](autopilot.md) · [병렬 작업](parallel-work.md) · [자가 개선](self-improve.ko.md) · [CLI](cli.md)

## 브랜치 전략

끝난 작업이 어디로 가는지는 스킬에 고정돼 있지 않고 `spec/SETTINGS.md`가 정합니다. 정해지지 않았으면(`land: ?`) 어느 스킬을 부르든 먼저 `/gusta init`이 묻습니다. `/gusta start`가 맡긴 실행은 묻지 않고 현재 브랜치에 커밋만 한 뒤 결정함에 남깁니다. 설정은 `/gusta config`로 보고 바꿉니다.

| 키 | 값 | 뜻 |
|---|---|---|
| `land` | `?` · `current` · 브랜치 | 검수한 코드가 반영되는 브랜치. `current`면 세션의 브랜치가 결과입니다. |
| `integration` | `auto`(기본) · 브랜치 | 모든 세션이 일을 모으는 [통합 브랜치](#통합-브랜치). `auto`는 `<land>-next` |
| `land-via` | `merge`(기본) · `pr` | land에 직접 병합하거나, 작업 브랜치를 올려 PR |
| `push` | `false`(기본) · `true` | land를 원격에도 올릴지 (push마다 원격 CI) |
| `session-push` | `true`(기본) · `false` | 통합 브랜치 발행이 꺼져 있어도 작업 사본을 원격에 남길지 |
| `deploy` | `-`(기본) · 브랜치 | "배포해줘"(`vibe deploy`)가 land로 fast-forward할 브랜치 |
| `plan` | `?` · `-` · 브랜치 | 작업 번호와 문서 버전을 정하는 기획 브랜치. `?`이면 `land`에 지정한 브랜치를 쓰고, 지정한 브랜치가 없으면 저장소 기본 브랜치를 씁니다. |
| `version` | `?` · `off` · `auto` | 운영 브랜치가 전진할 때 CLI가 버전을 올릴지 ([자동 버전](#자동-버전)) |

`/gusta init`은 **개발 브랜치를 운영하는지** 하나를 묻습니다. 기본 브랜치 이름은 실제 브랜치와 `origin/HEAD`에서 읽으며(아래 `main`·`develop`은 예), 개발 브랜치로 쓸 브랜치가 없으면 `develop`을 새로 만드는 안을 추천합니다.

```text
아니오               land: main     · deploy: -      끝난 작업이 기본 브랜치에 바로 반영
예                   land: develop  · deploy: main   develop에 모았다가 "배포해줘" → main을 develop으로 fast-forward
그 밖: PR            land: main     · land-via: pr
그 밖: 커밋만         land: current
```

구현은 항상 보호된 land·deploy·plan·통합·기본 브랜치 밖의 하위 브랜치에서 합니다. `/gusta start`와 PR 위임 경로는 `vibe session open`이 만든 전용 linked worktree/세션 브랜치를 쓰며, 원래 checkout과 사용자 변경은 그대로 둡니다. 끝낸 작업은 [통합 브랜치](#통합-브랜치)에 모이고, 마지막 세션의 마감이 검수해 SETTINGS대로 land에 반영합니다. `vibe deploy`는 deploy 브랜치를 land의 검증된 커밋으로 fast-forward만 하고, deploy에 land에 없는 커밋(핫픽스 등)이 있으면 거절합니다. 그 커밋을 land에 합쳐 검증한 뒤 다시 배포합니다.

**이전 실행이 저장한 Yammy 후보.** 그 실행을 이어 갈 때 `vibe yammy open`과 `next`는 같은 기준에 별도 작업 공간과 `yammy/<tag>/<번호>`를 만듭니다. 선택 전에는 일반 기획·통합·배포 흐름에 들어가지 않습니다. 원격의 `yammy/<tag>/<번호>` 브랜치는 검토를 마친 후보뿐입니다. 멈춘 실행의 기록과 미검토 커밋은 `session-push`에 따라 브랜치 밖 `refs/gusta/yammy/<tag>/`에 올라가 다른 기기가 이어 갑니다. `pick`은 고른 변경만 새 작업 공간으로 옮기고, 이후 단독 검수와 반영은 프로젝트 설정을 따릅니다. [선택과 배포](self-improve.ko.md)

**작업 브랜치 보존.** 원격이 있으면 세션이 끝날 때 작업 브랜치를 올립니다. 원격 land는 `push`와 `land-via`를 따릅니다. `push: false`여도 작업 브랜치 push에 반응하는 CI나 미리보기는 실행될 수 있습니다. 영수증의 `sessionBranch`에서 실제 브랜치와 SHA, 실패 시 이유를 확인합니다.

기존 프로젝트에도 설정을 따로 적지 않았다면 기본값이 적용됩니다. 작업 브랜치를 자동으로 올리지 않으려면 `land-via: merge`, `push: false`, `session-push: false`를 함께 쓰세요. `push: true`이거나 PR 방식이면 반영에 필요한 브랜치를 계속 올립니다. 취소·실패·충돌로 멈춰도 커밋된 작업은 종료 시점에 작업 브랜치로 올립니다. 비밀값 격리에 실패한 커밋만 올리지 않습니다.

**원격이 있는 프로젝트에서 `coord-push: false`를 쓰면** 작업 사본 업로드도 기본 병합 설정에서 꺼지고, 다른 기기의 세션을 확인할 수 없어 마감이 보류됩니다(`coordination-unknown`). 작업 사본만 끄려면 `session-push`를 바꾸세요.

**기획 문서는 따로 동기화합니다.** `vibe plan-sync`로 최신 기획을 가져오고 `vibe plan-push`로 `spec/` 변경만 담은 커밋을 기획 브랜치에 올립니다. 코드가 아직 반영되지 않은 작업의 완료 표시는 빼고 올리며, 코드가 반영될 때 함께 완료됩니다. 작업 번호가 겹치면 중단합니다. 원격에 기획 브랜치가 있고 `plan`과 `land`가 같다면 `push: false`와 `session-push: false`를 모두 써도 기획 커밋이 원격 land에 바로 올라갑니다.

기획 브랜치가 로컬에만 있거나 원격 거절로 업로드가 보류되면, 자동 저장이 켜져 있을 때 `spec/`만 `gusta-plan-<hash>`에 보관합니다. 작업 번호나 내용이 충돌했거나 기획 브랜치가 없어 거절됐을 때, `plan: -`일 때도 같습니다. 이 사본(`planBackup`, 거절이면 메시지의 `spec/ 사본:` 줄)은 복구용입니다. 업로드가 보류되거나 거절됐다면 원인을 해결하고 `vibe plan-push`를 다시 실행하세요. secret 값이 든 기획 커밋은 사본도 올리지 않습니다. 다른 기기에서 작업 번호를 매기거나 기획을 가져올 때는 계속 원래 기획 브랜치를 사용합니다. `plan: -`는 기획 동기화를 끕니다(`vibe plan-push`는 위 사본만 남깁니다). 이때 일반 기획의 작업 번호는 현재 저장소의 커밋과 작업 폴더, 로컬 예약을 기준으로 발급합니다. 다른 복제본과 번호를 공유하려면 기획 브랜치를 지정하세요. Yammy 후보는 원격이 있고 `coord-push`가 켜져 있으면 기획 동기화와 별개로 번호를 공유합니다.

### 자동 버전

`version: auto`면 CLI가 **운영 브랜치**(`deploy`가 정해져 있으면 그 브랜치, 아니면 `land`)를 전진시킬 때마다 버전을 올립니다. `/gusta init`이 한 번 묻고, 미정(`?`)과 `off`는 버전을 건드리지 않습니다. 버전이 바뀌면 배포하는 CI가 있는 프로젝트에서는 반영이 곧 릴리스입니다.

- **언제**: `deploy`가 없으면 `vibe push`가 land를 전진시킬 때(원격 push·로컬 병합 모두), 있으면 `vibe deploy` 때입니다. 검증을 통과한 커밋 위에 `chore: bump version to X.Y.Z` 커밋 하나를 얹습니다. deploy에서는 그 커밋을 land에 먼저 올린 뒤(push가 켜져 있으면 원격 land에 push) deploy를 fast-forward합니다 — land에 없는 커밋이 deploy에 생기면 다른 기기의 배포가 거절되기 때문입니다. 마감의 기준 land가 바뀌면 후보를 다시 잡습니다. 버전 계산 때문에 전체 검수를 자동 반복하지 않으며, 실패한 반영에 버전 커밋을 남기지 않습니다.
- **얼마나**: 모델이 아니라 Git만 보고 정합니다 — 동시에 도는 세션이 같은 답을 내고, push 시점에 모델을 부르지 않습니다. 반영할 범위에서 사람이 버전을 바꿨으면 그대로 둡니다(major는 이렇게 사람만 올립니다). 현재 버전이 정해진 뒤 `spec/ssot/`에 새로 확정된(`[o]`) 결정 ID가 있으면 minor, 아니면 patch입니다(그때 없었거나 `[?]`였던 결정이 `[o]`가 된 경우 — 열린 `[?]`·기각 `[x]`는 세지 않습니다). STATE·태스크·보고서만 바뀐 반영은 릴리스로 치지 않습니다.
- **무엇을**: 저장소 루트 `package.json`의 `version`과, 추적 중이면 `package-lock.json`의 같은 값만 고칩니다. 그 값 말고는 한 바이트도 바꾸지 않고 git 태그도 만들지 않습니다. `X.Y.Z`가 아닌 버전(프리릴리스 등)은 올리지 않습니다.
- **올리지 않는 경우**: `land-via: pr`(병합 시점을 CLI가 쥐지 않음), deploy 없이 land가 `current`·미정, 지원하는 매니페스트 없음. 작업 묶음 `--push` 등의 소유 작업 브랜치 발행은 land를 옮기지 않으므로 버전을 올리지 않습니다. land는 마감이 검수한 후보로만 전진합니다. `vibe push`·`vibe deploy` 결과의 `version`이 올린 내용(`from`·`to`·`level`)이나 건너뛴 이유(`skipped`)를 알려 줍니다.

## 통합 브랜치

한 프로젝트의 모든 세션은 어느 기기에서 돌든 통합 브랜치 하나에서 시작해 거기에 일을 모읍니다. 전체 검사와 land 반영은 마지막 세션의 마감에서 한 번 합니다.

```text
세션 브랜치 ─(태스크 경계마다 병합)→ 통합 브랜치 ─(마감: 전체 검사)→ land ─(vibe deploy)→ deploy
```

### 브랜치와 설정

SETTINGS `integration`이 브랜치 이름입니다. 기본 `auto`는 `<land>-next`라서 기존 프로젝트도 설정을 바꾸지 않고 씁니다. land 브랜치가 없으면(`land: current`·미정) 통합 브랜치도 없고, 세션의 브랜치가 결과입니다.

세션을 열 때 통합 브랜치가 없으면 land에서 만들고, 그 끝에서 세션 브랜치를 만듭니다. 여는 checkout에 그보다 앞선 커밋(아직 올리지 않은 기획 커밋 등)이 있으면 세션 브랜치에 병합합니다. 같은 이름의 브랜치가 이미 있는데 GUSTA가 만든 기록이 없으면 남의 작업일 수 있어 여는 것을 거절하고 설정 이름을 알려 줍니다. `/gusta config`로 `integration`에 다른 이름을 정하세요.

**원격 CI.** 병합은 원격 push라서, 모든 브랜치에 반응하는 CI·브랜치별 미리보기 배포·웹훅은 태스크가 끝날 때마다 돌 수 있습니다. 통합 브랜치를 거기서 빼세요. GitHub Actions에서는 다음과 같습니다(land가 `main`일 때).

```yaml
on:
  push:
    branches-ignore: ['main-next']
```

워크플로에 이미 `branches:` 목록이 있고 `main-next`가 거기 걸리지 않으면 바꿀 것이 없습니다. 미리보기 배포 서비스는 그 서비스의 무시 규칙에 같은 이름을 넣습니다.

### 세션의 병합

태스크 경계마다, 그리고 끝날 때 세션은 land와 통합 브랜치를 받은 뒤 자기 브랜치를 통합 브랜치에 병합합니다. `vibe loop`는 스스로 하고, 그 밖의 세션은 `vibe integration merge --tag <tag>`를 씁니다. 다른 세션은 몇 분 안에 끝난 태스크 위에서 일하게 됩니다.

- 끝난 작업만 병합합니다. 리뷰가 수정을 요청했으면 수리가 끝난 뒤 다시 병합합니다.
- 병합은 원격이 그 브랜치의 모든 것을 가진 커밋만 받는 push입니다. 다른 세션이 먼저 병합했으면 받아서 다시 올리고, 강제 push는 하지 않습니다.
- 병합 전에는 spec lint만 돌리고, 충돌을 풀었으면 영향받는 테스트를 함께 돌립니다. 전체 검사는 마감의 몫입니다.
- 병합을 마친 세션은 다른 세션을 기다리지 않고 끝납니다.
- 다른 세션이 쥔(예약했거나, 작업 중이거나, 끝냈지만 반영 전인) 태스크는 시작하지 않습니다. 같은 파일을 적은 태스크는 그 파일이 풀릴 때까지 기다립니다.
- `vibe loop`는 그동안 다른 태스크를 합니다. 기다리는 태스크만 남으면 모델을 부르지 않고 기다리다가 [`held-by-others`](cli.md#예약)로 끝납니다.
- 작업 묶음은 여기서 세션 하나입니다. 줄기는 묶음 브랜치에 병합하고, 끝난 묶음이 통합 브랜치에 병합합니다.
- Yammy 후보와 개선 PR은 주인이 고를 때까지 밖에 있습니다. 고른 후보는 세션 하나로 들어오고, 병합한 PR은 land로 들어옵니다.

병합이 멈추면 아무것도 병합되지 않고, 결과의 `reason`과 `nextAction`이 할 일을 말합니다.

| `reason` | 할 일 |
| --- | --- |
| `conflict`·`land-conflict` | 받으려던 브랜치를 세션 브랜치에 병합해 양쪽 의도를 살려 풀고 커밋한 뒤 다시 병합합니다. loop는 병합 단위 세션을 띄웁니다. |
| `held` | 진행 중인 태스크, 리뷰 수리, 리뷰 지적, unit 단계 관찰 가운데 안내된 것을 먼저 끝냅니다. |
| `spec` | 안내된 spec 오류를 세션 브랜치에서 고칩니다. |
| `dirty` | checkout의 변경을 커밋합니다. |
| `secret-leak` | 비밀값이 든 커밋을 브랜치 기록에서 뺍니다. |
| `outpaced`·`push-failed` | 원격 상태를 확인하고 다음 경계에서 다시 병합합니다. |

한 태스크가 끝나면 GUSTA의 어떤 병합을 거쳐도 끝난 상태로 남습니다. 한쪽이 보관한 태스크를 다른 쪽이 열어 두고 있으면 보관 파일만 남기고 열린 파일과 STATE 행을 지웁니다. 같은 번호에 파일 이름이 다르면 번호 충돌로 병합을 거절합니다. land는 코드가 반영될 때까지 그 태스크를 열린 것으로 보입니다.

### 마감

가장 늦게 끝나는 세션이 **마지막 세션**입니다. 마지막 병합 때 어느 기기에도 통합 브랜치에서 일하는 다른 세션이 없으면 마지막이고, 90분 동안 신호가 없는 세션은 조용한 것으로 보고 세지 않습니다. 공유 기록이 한 번에 정하므로 함께 끝나는 두 세션 가운데 하나만 마지막이 됩니다.

1. 통합 브랜치에 land를 받은 커밋을 고정해 후보로 삼고, ARCH 검증 결정의 `prepare:`와 batch 명령(전체 검사)을 한 번 실행합니다. 후보는 `.git` 밖 `.gusta-worktrees/`에 만듭니다.
2. 실패하면 누가 만든 실패든 마감 세션이 고칩니다. 실패했거나 영향받는 검사만 다시 실행합니다. 수리는 후보 위에 커밋하고 통합 브랜치에도 병합합니다. loop는 수리 태스크를 다음 단위로 띄우고, 직접 마감한 세션은 안내된 `vibe integration repair`를 씁니다.
3. 통과한 후보를 SETTINGS대로 land에 반영합니다. 통합 브랜치는 남고 반영된 커밋을 받습니다.

마감 중에 열리거나 병합하는 세션은 계속 일하며 다음 마감에 속합니다. 반영 뒤 새로 병합된 작업이 남았고 일하는 세션이 없으면 한 번 더 마감합니다. 마감은 한 번에 하나만 돕니다. 세션이 모두 끝났는데 작업이 남았으면 `vibe integration finish`가 마감합니다. `vibe status`는 병합됐지만 land에 없는 작업, 그때부터의 시간, 일하는 세션, 마감할 세션이 없을 때 쓸 명령을 보여 줍니다.

**기획 커밋.** `spec/`만 바꾼 커밋은 전체 검사 중에도 `vibe plan-push`로 land에 올라갑니다. 후보를 고정한 뒤 land가 `spec/`만 늘었으면 검증한 후보를 land와 병합하고 spec 검사만 해서 반영합니다. `spec/` 밖이 늘었거나 `spec/` 병합이 충돌하거나 spec 검사가 실패하면 후보를 놓고 현재 land에서 새로 검사합니다. 검증 명령을 바꾼 기획 커밋은 다음 후보부터 적용됩니다.

마감이 멈추면 land는 그대로이고 작업은 통합 브랜치에 남습니다.

| 멈춘 이유 | 할 일 |
| --- | --- |
| 수리를 두 번 이어 해도 실패가 줄지 않음 | 수리 태스크와 실행 요약이 적은 실패를 고친 뒤 `vibe integration finish` |
| 환경 실패(`prepare:` 실패, 명령·스크립트 없음) | 환경을 고친 뒤 `vibe integration finish` |
| 마감 시각·예산 소진, 취소, 수리 주차 | 새 시간이나 결정을 주고 `vibe integration finish` |
| land와 병합한 작업이 충돌 | 세션 브랜치에 land를 병합해 풀고 다시 병합 |
| 마감 세션이 90분 동안 조용함 | 다음에 끝나는 마지막 세션이나 `vibe integration finish`가 이어받습니다. 이전 세션의 늦은 결과는 거절합니다. |
| 필수 관찰이 없음(`waiting-agent`) | `vibe integration pending`으로 열린 검사를 보고 `approve`(직접 관찰 `--file`, 해제 `--waive`) |
| 원격이 답하지 않음(`remote-unreachable`) | 연결을 복구하고 `vibe integration finish` |
| 검수는 통과했지만 반영하지 않음(`waiting-publication`) | `land-via: merge`, `push: false`면 `vibe integration finish --no-push`로 이 기기의 land에 반영합니다. `land-via: pr`이면 결과의 `error`를 해결하고 `--no-push` 없이 `vibe integration finish`를 실행합니다. 둘 다 전체 검사를 반복하지 않습니다. |
| 검수는 통과했지만 릴리스 기록을 쓰지 못함(`release-entries-failed`) | 반영된 것이 없고, 검수된 후보와 전달한 글은 그대로 남습니다. 결과의 `error`를 해결하고 `vibe integration finish`를 다시 실행하면 전체 검사 없이 반영합니다. |

원격이 있고 `land-via: merge`, `push: false`(기본값)이면 표의 `finish`와 `approve`에도 `--no-push`를 붙입니다([이유](#push-false)).

필수 관찰이 남아도 세션은 끝납니다. 검수한 후보는 남고 `approve`하면 전체 검사 없이 반영합니다. 그 사이 새 작업이 병합되면 다음 마감이 관찰과 작업을 함께 넘겨받습니다. 관찰 없이 반영하는 경로는 `--waive`뿐입니다.

### `--now`

`vibe integration finish --now`는 다른 세션이 일하는 중에도 지금까지 병합한 작업을 마감합니다. 일하는 세션은 그대로 계속하고, 그 뒤 병합한 작업은 다음 마감에 속합니다. 병합하지 않은 작업은 들어가지 않습니다.

### `land-via: pr`

마감은 검증한 후보를 올려 PR 하나를 열고, 병합을 기다리지 않고 끝납니다(`waiting-pr`). PR이 열려 있는 동안 다음 마감은 같은 PR을 강제 push 없이 앞으로 옮기므로, 프로젝트에 열린 PR은 많아야 하나입니다. 주인이 병합하면 다음 세션·병합·마감이나 `vibe status`가 반영을 기록합니다. 병합 없이 닫으면 그 작업은 다시 land에 없는 것으로 보고 다음 마감이 새 PR을 엽니다. 병합은 Git 호스트가 하므로 위의 기획 커밋 재병합 규칙은 적용되지 않습니다.

### `push: false`

land는 **마감한 기기에서만** 전진합니다. 다른 기기는 통합 브랜치로 반영된 커밋을 받고, 그 기기들의 land는 주인이 올린 뒤에 따라옵니다.

**손으로 마감할 때는 `--no-push`를 붙입니다.** 원격이 있고 `land-via: merge`이면 `vibe integration finish`(`--now` 포함)·`approve`·`repair`에 모두 필요합니다. `vibe loop`는 스스로 붙입니다.

```bash
npx @haeram/gusta vibe integration finish --tag <tag> --no-push
```

빼고 실행하면 검수까지만 하고 `waiting-publication`으로 멈추며 land는 그대로입니다. 같은 세션에서 `--no-push`를 붙여 다시 실행하면 전체 검사 없이 반영합니다. `vibe push`는 이 옵션을 받지 않아 같은 자리에서 멈추므로, 이 설정에서는 `finish --no-push`를 쓰세요.

**여러 기기의 한계.** 원격 land는 저절로 갱신되지 않습니다. 마감한 기기에서 주인이 land를 직접 push해야 합니다.

반영한 커밋은 잃지 않도록 작업 브랜치에 올립니다(`session-push`). checkout이 그 커밋으로 fast-forward할 수 없으면 후보 브랜치 `integration/<token>`을 남깁니다. land 자체는 올리지 않습니다. 결과의 `landedCopy`(`vibe push`는 `sessionBranch`)에 브랜치와 SHA가, 실패하면 이유와 다시 올릴 명령(`next`)이 있습니다. land·plan·기본 브랜치에 직접 커밋한 작업은 그 이름으로 올리지 않으므로 `next`가 `vibe checkpoint`(원격 `wip/<tag>`)를 안내합니다. `session-push: false`이거나 원격이 없으면 이 기기에만 남고 결과가 그렇게 알립니다.

`push: true`에서는 `--no-push`의 뜻이 다릅니다. 검수 뒤 로컬 land에만 반영해 보류하고(`held`), 다음 `finish`·`push`가 검증한 그대로 올립니다. `push: false`의 로컬 반영은 보류가 아니라 완료입니다.

### 원격이 없는 프로젝트

통합 브랜치는 이 clone에만 있고 이 기기의 세션(같은 clone의 worktree)만 모읍니다. 병합·마감의 순서는 같고, 코드는 기기 밖으로 나가지 않습니다.

원격이 있어도 `session-push`나 `coord-push`를 끄면 통합 브랜치는 이 clone에만 있습니다. 그때의 한계는 두 가지입니다. `coord-push: false`면 마감이 보류되고(`coordination-unknown`), `session-push: false`면 공유 기록에 있는 다른 기기의 마감이 이 기기의 마감을 막을 수 있습니다.

## 조정 브랜치

누가 어디서 무엇을 하고 있는지는 코드 브랜치의 `spec/STATE.md`가 아니라 **조정 전용 브랜치**의 `SESSIONS.md` 한 파일에 있습니다. `/gusta init`은 이 설정을 묻지 않고 기본값을 씁니다.

| 키 | 값 | 뜻 |
|---|---|---|
| `coord` | 브랜치 이름 (기본 `gusta`) | 조정 브랜치 — 코드 브랜치로 쓰지 않습니다 |
| `coord-push` | `true`(기본) · `false` | 사건마다 조정 브랜치를 원격에 올릴지 (`false`면 이 clone 안에서만) |

- **무엇이 올라가나**: 실행 중 세션과 그 선점(`active` — tag·기기·모드·시작/최근 시각·하는 태스크·브랜치·커밋·선택적 session 참가 ID), 세션이 맡은 lane·태스크([예약](cli.md#예약), `reserved`), 결정함(`inbox`), 끝났지만 아직 land에 들어가지 않은 태스크(`unlanded` — 다른 세션이 다시 집지 않습니다), 활동 기록(`log`, 최신 20줄). 코드와 spec 문서는 실리지 않습니다. STATE에는 cfg·SSOT 현황·태스크 보드·next가 남습니다.
- **왜 작업 브랜치에 병합하지 않나**: 세션 기록이 코드 브랜치에 있으면 push해야 다른 기기에 보이고(push마다 코드 CI), 다른 worktree는 병합 전까지 보지 못해 같은 태스크를 둘이 잡으며, 병합·rebase 때마다 서로의 줄이 충돌합니다. 조정 브랜치는 코드와 히스토리를 공유하지 않는 orphan 브랜치라 checkout·병합·rebase하지 않고, CLI만 Git plumbing으로 읽고 씁니다(HEAD·index·작업 트리는 그대로). 같은 clone의 worktree는 같은 ref를 보므로 선점이 즉시 보이고 둘 중 하나만 성공합니다. 스킬도 이 파일을 직접 고치지 않고 `vibe beat`·`claim`·`task`·`inbox`·`log`로만 기록합니다.
- **push 시점**: 원격이 있고 `coord-push`가 켜져 있으면 사건마다 — 선점·해제, 결정함 추가·해소, 태스크 완료, land 반영, 체크포인트, 세션 시작·끝 — CLI가 원격과 합친 뒤 이 브랜치만 올립니다. SETTINGS `push`와 무관하고 모델 턴을 쓰지 않습니다. 그래서 다른 기기에서 "저 브랜치에서 진행 중인데 아직 push 안 됨"이 보입니다(`vibe status`의 `others[].pushed`). 세션 행이 있는 세션의 log 한 줄은 그 세션의 다음 사건과 함께 올라가고(행이 없으면 바로 올립니다), 시각만 바뀐 생존 신호는 행이 30분 넘게 묵었을 때만 올립니다(`vibe loop` 호스트는 단위가 조용해도 30분마다 올려 다른 기기가 오래된 세션으로 보지 않게 합니다). push가 실패해도 작업을 막지 않습니다 — 로컬 기록은 유지되고(`unpublished`) 다음 사건에 다시 올립니다. 인증·시간 초과·네트워크 실패 뒤 10분은 원격을 부르지 않습니다(backoff: 사건마다 시간 초과를 기다리지 않게. `vibe status`의 `coordination.push.backoff`와 preflight `coord-push`에 이유와 다시 시도할 시각). 세션 끝, `vibe checkpoint --handoff`, 결정함 추가, 세션 행 없이 쓴 log 줄은 backoff 중에도 한 번 시도하고 밀린 기록을 함께 올립니다 — 세션이 거기서 멈추면 실어 줄 다음 사건이 없기 때문입니다. 그래도 올리지 못하면 결과의 `coordination.next`가 다시 올릴 명령을 알립니다. 오래된 선점을 가져가면 그 세션 행을 남기고 log에 `released stale <tag> from T###`을 적습니다. 같은 태스크를 두 기기가 잡으면 먼저 올린 쪽이 이기고 진 쪽은 선점이 풀립니다(`lost`).
- **빈 원격**: 원격에 브랜치가 하나도 없으면 올리지 않습니다 — 처음 올라간 브랜치가 호스팅의 기본 브랜치가 되기 때문입니다. 코드 브랜치가 올라간 뒤부터 올립니다.
- **원격 CI·미리보기 배포**: 코드가 없는 브랜치지만, 모든 브랜치의 push에 반응하는 CI·브랜치별 미리보기 배포·웹훅이 있으면 사건마다 돌 수 있습니다. 이 브랜치를 거르는 필터(워크플로의 브랜치 조건, 배포 서비스의 무시 규칙 등)는 대상 프로젝트 몫입니다.
- **이름 충돌**: 같은 이름의 브랜치가 이미 코드를 담고 있으면 CLI는 읽지도 덮어쓰지도 않고 거절합니다(land·deploy·plan과 같은 이름도). `gusta/feature`처럼 그 이름 아래 브랜치가 있어 ref를 만들 수 없을 때도 재시도 없이 같은 해법을 알리고, 맡김 preflight의 `coord-push`는 쓸 수 있는지(ref 이름·checkout 여부·Git 사용자 정보)를 미리 봅니다. `/gusta config`로 `coord`를 다른 이름으로 바꿉니다. SETTINGS는 브랜치마다 따로 있으므로 모든 브랜치·기기에서 같은 이름이어야 하고, 이 clone이 처음 쓴 이름과 다른 checkout에서는 추측하지 않고 멈춥니다.
- **기존 프로젝트**: `gusta migrate`(`/gusta update`)가 STATE의 `active`·`inbox`·`log`를 조정 브랜치로 옮깁니다. 이관 전에는 읽기가 옛 섹션을 합쳐 보여 주고(`vibe status`의 `coordination.legacy`) 쓰기는 조정 브랜치에만 합니다. Git이 없는 대상만 STATE 섹션을 그대로 씁니다.
- **혼합 버전 주의**: 한 프로젝트의 모든 기기·worktree를 함께 올리세요. active의 선택적 아홉째 session은 안정된 참가 ID이며, 옛 여섯/여덟 칸 행도 읽지만 ID가 없으면 마감을 막습니다. tag·host·브랜치·커밋이 같거나 doing이 비었다고 ready로 추정하지 않습니다. 원격 불명·미발행·stale도 완료/소유권 탈취의 근거가 아닙니다.

## 검증과 push

- **태스크마다**: 변경 영향 단위 테스트와 1분 안에 끝나는 빠른 검사만, 커밋 직전에 한 번 돌립니다(같은 트리는 캐시). 테스트는 스크립트 이름이 아니라 격리 범위·의존성으로 분류하고, 실행하지 않은 통합 테스트는 result limits에 남겨 마감의 전체 검사에 넘깁니다. E2E 명령은 태스크 단계에서 실행하지 않습니다(아래 [E2E](#e2e)). `vibe check --tier task`는 ARCH batch 단계에만 있는 명령(전체 스위트)을 거절하고, 5분 넘는 태스크 검사에는 `slow`·`hint`를 붙입니다(사용자가 별도 실행을 명시하면 `--allow-final`). 명령별 시간은 runtime `timings.json`에 남아, 평균 60초가 넘는 명령은 `vibe status`의 `taskChecks.slow`와 실행 요약에 나오고 loop가 끝날 때 batch로 옮기자는 inbox `suggest`가 한 번 남습니다 — 옮길지는 사람이 정합니다.
- **전체 검사**: [마감](#마감)에서 고정한 후보에 한 번 실행합니다. 실패 뒤에는 실패·영향·미실행을 확인하고 유효한 성공은 재사용합니다. 같은 후보의 CI는 한 번 기다리고, 조회할 수 없으면 unchecked와 확인할 SHA/URL을 남깁니다.
- 단계는 ARCH의 task/batch/CI와 실제 의존성으로 정합니다. task는 작은 영향 검사, batch는 마감 후보의 전체 검사, 선언한 지원 호환 검사는 CI입니다. 자동 E2E는 어느 로컬 단계에도 두지 않습니다(아래 [E2E](#e2e)). `/gusta update`는 실제 테스트·스크립트·설정·시간과 중복 비용을 필수 감사합니다. 세부 절차는 [공유 검증 계약](../skills/gusta-start/references/verification.md)에 있습니다.

```bash
npx @haeram/gusta vibe check --tier task --diff-base <task-start-sha> -- pnpm run typecheck
npx @haeram/gusta vibe integration merge --tag <tag>             # 끝낸 작업을 통합 브랜치에 병합
npx @haeram/gusta vibe integration finish --tag <tag>            # 병합하고 끝냄. 마지막 세션이면 마감
npx @haeram/gusta vibe integration finish --now                  # 다른 세션이 일하는 중에도 마감
npx @haeram/gusta vibe integration finish --tag <tag> --no-push  # 검수 뒤 로컬 land에만 반영. push: false면 필요, push: true면 보류(held)
npx @haeram/gusta vibe integration withdraw --participant <id>   # 소유자의 명시적 참여 종료(브랜치 보존)
```

### E2E

여기서 E2E는 브라우저나 앱 UI를 끝까지 구동하는 자동 검사입니다(Playwright·Cypress·WebDriver/Selenium·Puppeteer 계열, 스펙 파일 하나만 돌리는 것도 포함).

- **제품 단계**는 ARCH의 승인된 제품 지원 결정에서만 읽습니다: `prototype`·`alpha`·`beta`·`production`, 결정이 없으면 `undeclared`입니다. `undeclared`는 production 전으로 취급하고, CLI가 그렇게 취급했다는 것과 단계를 선언하라는 안내를 함께 돌려줍니다. SETTINGS 키는 없습니다.
- **production 전에는 자동 E2E가 없습니다.** 쓰지 않고, 돌리지 않고, 기획 스킬도 ARCH 검증 명령·검사 계획·CI 구성에 넣지 않습니다. production에서는 최소한의 E2E를 둘 수 있고(0개도 유효) CI에서 돕니다.
- **구현하는 세션은 어느 단계에서도 E2E를 실행하지 않습니다** — loop 단위, `work run` 워커, 프로토타입 변형·scaffold, 대화형 gusta-implement-task, 디자인 모드 마감 모두입니다. 영향받은 스펙 하나도, 증거를 남기려는 실행도 하지 않습니다. 새 E2E 스펙은 태스크의 완료기준이 이름으로 요구할 때만 씁니다.
- **agent acceptance**(computer use로 화면을 관찰)는 E2E가 아니고, E2E로 대신하지 않습니다. 완료기준이 이름으로 요구한 태스크에만 있습니다. 도구가 없는 세션은 `not-run`으로 기록해 통합 단계에 넘깁니다.

`vibe check`와 그 실행기를 거치는 모든 검사(마감의 전체 검사·묶음 검증·디자인 검증)가 이 규칙을 강제합니다. 결과에는 `stage`가 실립니다.

| 실행 | production 전(`undeclared` 포함) | production |
| --- | --- | --- |
| 태스크 단계, 마감 밖의 임의 명령 | 거절 | 거절 |
| batch 단계·마감 — E2E만 하는 검사 | 건너뛰고 기록(`status: skipped`, `reason: e2e-policy`, `skipped[]`에 hint). 통과로 보고하지 않음 | 실행 + "E2E는 CI에 둔다"는 hint. 시간 초과만으로 실패해도 다시 돌리지 않음 |
| batch 단계·마감 — E2E와 다른 일이 섞인 명령 | 나눌 수 없어 실행하고, 결과에 고칠 방법(그 명령에서 E2E를 떼어 내기)을 경고로 실음 | 실행 |
| 마감 밖의 `--heavy` E2E | 거절 | 허용(실패한 CI E2E job의 재현) |

거절은 실패한 검사가 아닙니다. 거절 메시지가 규칙과 대신 할 일을 말하고, 통과 캐시는 그대로 남습니다. ARCH나 검사 계획이 production 전에 E2E를 선언하고 있으면 preflight와 lint가 고칠 방법과 함께 경고합니다 — 실행을 막지는 않습니다.
