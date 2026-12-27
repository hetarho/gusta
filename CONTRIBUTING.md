# 기여하기

[README](README.ko.md) · [English README](README.md)

## 저장소 개발

스킬은 [Agent Skills 형식](https://agentskills.io/)을 따릅니다 — `skills/<name>/SKILL.md`(frontmatter `name`=폴더명·`description`), 선택 `references/`(필요할 때만 읽는 상세)·`assets/`·`scripts/`·`agents/openai.yaml`(Codex 전용).

```bash
npm install
npm test
npm run validate
npm run check
```

- `npm run validate`: 추가된 스킬의 구조와 frontmatter를 검사합니다. 개발 중에는 빈 `skills/`도 허용합니다.
- `npm run check`: 테스트, 스킬 검증, 실제 npm tarball에 포함될 파일을 함께 확인합니다.
- `npm run release:check`: 스킬이 하나 이상 있는지까지 검사합니다.
- `prepublishOnly`: 배포 직전에 `release:check`를 다시 실행합니다.

## 웹사이트

`site/`는 GUSTA 소개 사이트(<https://gusta.haeram.me>)입니다. 빌드 단계가 없는 정적 파일이고, Netlify가 `netlify.toml`대로 `site/`를 그대로 게시합니다.

```bash
python3 -m http.server --directory site 4173   # http://localhost:4173
```

- 영어(`site/index.html`)와 한국어(`site/ko/index.html`)는 구조가 같습니다. 한쪽을 바꾸면 다른 쪽도 바꿉니다.
- 철학과 이름 문구는 README와 같이 바꿉니다.
- 그림(`site/assets/img/`)은 모두 AI 이미지 생성으로 만들었습니다. 작품은 `works/NN.webp`(가로형 1040×780, 정사각형 780×780)와 목록용 `works/NNt.webp`(320×320)가 한 쌍입니다.
- 제2전시실의 작품은 `studies/`에 있고, 한 점이 세 장 한 벌입니다. `N-drawing.webp`는 연필 소묘, `N-painting.webp`는 같은 구도를 완성한 유화입니다(둘 다 2:3). `N-strokes.webp`는 붓이 지나가는 차례를 담은 회색 지도로, 어두운 곳을 먼저 칠합니다(왼쪽 절반은 묽은 밑색, 오른쪽 절반은 물감). `frame.webp`는 완성작에 씌우는 액자 사진입니다.
- 전시실은 한 건물을 찍은 사진입니다. `style.css`는 사진을 놓고 조명을 서서히 올리고 내리기만 합니다. 등·빛줄기·벽을 CSS나 SVG로 그리지 않고, 빛을 깜빡이지 않습니다. 사람은 사진에 넣지 않습니다. CSS로 그리는 건 거는 작품의 얇은 검은 틀뿐입니다.
- 벽지를 추가하면 벽 재질만 바꾼 같은 구도의 사진 일곱 장(`hall-`·`gallery-`·`lit-`·`letters-`·`start-`·`exit-`·`sample-<이름>.webp`), `style.css`의 벽지 변수 묶음과 견본, 두 페이지의 선택지를 함께 추가합니다.
- 사진의 구도를 바꾸면 사진에서 잰 값도 다시 잽니다: `main.js`의 `photo`(천장과 벽), `style.css`의 `.place .frame`(빈 액자)·`.acrostic`(글자 다섯 개)·`.mirror`(바닥 선).
- 벽지 수(4)·음악 수(3)·작품 수(18)·고를 수 있는 한도(5)를 바꾸면 ‘열 수 있는 전시’ 문장의 숫자도 다시 계산합니다.
- 호버 효과는 호버한 요소의 자리나 크기를 바꾸지 않습니다. 움직임이 필요하면 그 안쪽 요소만 움직입니다.
- 응답 헤더는 `netlify.toml`에 있습니다. 외부 스크립트·폰트나 인라인 스타일을 추가하면 Content-Security-Policy도 함께 고칩니다.

## 릴리스

끝난 작업은 `develop`에 모입니다. 배포할 때 `main`을 `develop`까지 전진시키면 버전 커밋이 함께 올라가고, GitHub Actions(`release.yml`)가 CI를 통과한 그 커밋을 npm에 자동 배포합니다. 이미 배포된 버전이면 배포를 건너뜁니다.

```bash
gusta vibe deploy   # main을 develop까지 fast-forward하고 버전을 올려 푸시합니다 (새 SSOT 결정이면 minor, 아니면 patch)
```

`npm version`을 직접 실행하지 않습니다. major 버전만 `package.json`을 직접 고쳐 `develop`에 올려 둡니다. `main`에 직접 커밋하면 `develop`과 갈라져 배포가 거절됩니다.

### VS Code 확장 배포

확장 버전은 `vscode/package.json`에서 관리합니다. 확장이나 확장에 포함된 파서를 배포할 때 아래 명령으로 버전을 올리고, 변경 사항과 함께 커밋합니다.

```bash
(cd vscode && npm version patch --no-git-tag-version)
npm run package:vscode
```

`main`의 해당 커밋이 CI를 통과하면 [Publish VS Code Extension](https://github.com/hetarho/gusta/actions/workflows/release-vscode.yml)이 새 안정 버전에 한해 `vscode-vX.Y.Z` 태그와 GitHub Release를 만듭니다. 태그는 자동으로 생성됩니다. 같은 버전으로 다시 실행해도 공개된 파일은 유지됩니다. 실패한 실행은 원인을 해결한 뒤 Actions에서 다시 실행할 수 있습니다.

배포 후 [최신 VSIX](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix)와 [SHA-256](https://github.com/hetarho/gusta/releases/latest/download/gusta.vsix.sha256)을 내려받고 같은 폴더에서 `sha256sum -c gusta.vsix.sha256`으로 확인합니다. 로컬 PC의 VS Code에서 **VSIX에서 설치**를 선택하세요.

### VS Code Marketplace 연결

[게시자 관리](https://marketplace.visualstudio.com/manage)에 Microsoft 계정으로 로그인합니다. `vscode/package.json`의 `publisher`와 같은 ID인 `hetarho`를 선택하세요. **Trusted Publishing → Create**에서 다음 [GitHub Actions 정책](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing)을 한 번만 등록합니다.

| 항목 | 값 |
| --- | --- |
| Policy name | GUSTA release |
| Repository owner | `hetarho` |
| Repository | `gusta` |
| Workflow | `publish-marketplace.yml` |
| Environment | 비워 둡니다 |

현재 확장 버전의 GitHub Release가 이미 있다면 [Publish to VS Code Marketplace](https://github.com/hetarho/gusta/actions/workflows/publish-marketplace.yml)에서 **Run workflow**를 누르고 `main`을 선택합니다. 이미 GitHub Release에 공개된 현재 버전을 사용합니다. 이후에는 새 확장 버전의 GitHub Release가 성공한 뒤 같은 VSIX를 자동 게시합니다. 게시 오류를 해결한 뒤에도 같은 방법으로 재시도할 수 있습니다. 게시된 버전은 덮어쓰지 않습니다.

게시 작업만 단기 OIDC 자격 증명을 요청합니다. PAT를 저장할 필요가 없습니다. Marketplace 검증이 완료되면 VS Code 확장에서 `@id:hetarho.gusta`로 확인하세요. Marketplace 게시가 지연되어도 GitHub Release의 파일을 직접 설치할 수 있습니다.

## Rust CLI

Use Rust 1.75+ and Node.js 20+. Run `npm run build:native` to build the optimized CLI into `bin/native/<platform>-<arch>/`. Run it there directly or use `node bin/gusta.mjs`. The Node CLI uses the bundled engine for skill discovery, installed copy checks, archive checks and bulk reads of local tasks, reports and SSOT files. Status, board and brief can stop at the first quote when they only need document headers. Set `GUSTA_NATIVE=0` to compare the JS implementation. An npm install does not require Cargo.

Run `npm run test:native` for Rust and CLI parity tests. The npm release includes binaries tested on Linux x64, macOS arm64 and x64, and Windows x64. Other hosts use JS unless they build their own binary. The VSIX includes JS readers and invokes the global CLI. Keep the package-relative directory structure when moving the executable.
