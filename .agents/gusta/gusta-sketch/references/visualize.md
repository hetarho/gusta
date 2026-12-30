# 2단계 — 시각화

목표는 빠른 결정이다. 다듬은 시안 한 장보다 거친 와이어프레임 여러 장을 빨리 보이고, 사용자가 남길 안을 고르게 한다.

- 형식과 개수를 묻지 않고 의미 있는 차이 하나로 갈리는 2안으로 시작한다. 사용자가 형식(화면 배치·사용자 흐름·상태별 화면·다이어그램)이나 개수를 말했으면 그것을 따른다.
- **컴포넌트**: 대상 프로젝트의 UI 컴포넌트로 그린다. 처음 한 번 ARCH의 디자인 토큰·공용 컴포넌트(없으면 컴포넌트 폴더의 파일 이름)를 모아 `.tmp/sketch/<slug>/kit.css`를 만든다 — 컴포넌트마다 프로젝트 이름 그대로의 클래스 하나(`.c-Button` 등), 색·간격·모서리는 토큰 값. 시안은 이 클래스만 조합하고 상자에 컴포넌트 이름을 작게 표시한다. UI 컴포넌트가 없는 프로젝트는 회색 상자 와이어프레임.
- **파일**: 안마다 `.tmp/sketch/<slug>/<name>.html`(name=영문 kebab, 동작 코드 없는 정적 목업, 외부 리소스 없이 kit.css·인라인 SVG만). `index.html`은 모든 안을 나란히(iframe) 보인다.
- **설명**: 같은 폴더의 `options.json`에 안마다 `{ "name", "title", "approach", "strengths", "weaknesses", "recommended" }`를 담은 JSON 배열을 쓴다. `name`은 `.html`을 뺀 파일 이름이고 필수다. `title`·`approach`는 한 줄, `strengths`·`weaknesses`는 줄의 배열이다. `recommended: true`는 한 안에만 둔다.
- 와이어프레임은 `vibe sketch serve <slug> --json`으로만 띄운다. 결과에 `preview` 주소가 있으면 `preview`를, `preview: null`이면 `previewError` 이유와 `url`이 이 기기에서만 열린다는 점을, `preview` 필드가 없을 때만 `url`을 알려 준다. 고친 페이지는 새로고침이면 보인다.
- 라운드마다 시안과 `options.json` 갱신 → 짧은 요약 + 선택지형 질문(남길 안·합칠 점·버릴 이유) → 반영. 시안이 정할 수 없는 움직임·느낌·속도 질문은 Showcase 제안으로 넘긴다.
- **마칠 때**: 사용자가 남길 안을 고르면 같은 턴에 [단계 기록](ideation.md)대로 views를 쓰고 `stage:2`로 저장한다. 모든 안을 버려도 views에 `[o]` 줄 없이 `stage:2`로 저장한다.
