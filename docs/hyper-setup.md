# Prepare a hyper server

Install one agent CLI on the fresh server and paste this instruction into it:

> Prepare this server for GUSTA hyper. Install Node.js 20 or newer and the GUSTA CLI with `npm install -g @haeram/gusta@latest`, then run `gusta hyper doctor --json` repeatedly and install or fix every missing requirement, including Git and the other agent CLIs. You may use administrator rights for system packages. Never perform an owner-only step. Finish by listing the owner-only steps still open. Never write credentials to a project folder, the spec, or a report.

The owner then signs in to the agent tools and Git host, joins the private network and sets its HTTPS host name with `gusta config set --global hyper-hosts <name>`. Point a wildcard name at the preview port and set its base host name with `gusta config set --global hyper-preview-base <name>`. From the root folder run `gusta hyper start`, then `gusta hyper pair` to pair a device.

## 한국어

새 서버에 에이전트 CLI 하나를 설치하고 다음 지시를 붙여 넣으세요.

> GUSTA hyper 서버를 준비하세요. Node.js 20 이상과 `npm install -g @haeram/gusta@latest`로 GUSTA CLI를 설치하고 `gusta hyper doctor --json`을 반복 실행해 Git과 다른 에이전트 CLI를 포함한 missing 항목을 모두 설치하거나 고치세요. 시스템 패키지에 관리자 권한을 사용해도 됩니다. owner-only 단계는 절대 수행하지 말고, 끝나면 남은 owner-only 단계를 나열하세요. 자격 증명을 프로젝트 폴더, spec 또는 보고서에 기록하지 마세요.

소유자는 에이전트 도구와 Git 호스트에 로그인하고 사설 네트워크에 연결한 뒤 `gusta config set --global hyper-hosts <name>`으로 HTTPS 호스트 이름을 설정합니다. 와일드카드 이름을 미리보기 포트로 연결하고 `gusta config set --global hyper-preview-base <name>`으로 기본 호스트 이름을 설정합니다. 루트 폴더에서 `gusta hyper start`를 실행한 다음 `gusta hyper pair`로 기기를 연결합니다.
