import type { LiveValue, LiveVersion } from '../api/live';
import type {
  Account,
  Link,
  Message,
  MessageAuthor,
  MockMode,
  MockProduct,
  MockState,
  Notice,
  Preview,
  Project,
  Report,
  Room,
  TimelineEntry,
  Usage,
} from './types';

/** The mock clock starts here on every load. */
export const MOCK_START = Date.parse('2026-01-15T14:20:00+09:00');

const MINUTE = 60_000;
const ago = (minutes: number) => MOCK_START - minutes * MINUTE;
const ahead = (minutes: number) => MOCK_START + minutes * MINUTE;

const message = (id: string, author: MessageAuthor, minutes: number, text: string, extra?: Partial<Message>): Message => ({
  id,
  author,
  text,
  at: ago(minutes),
  state: 'sent',
  ...extra,
});
const said = (...args: Parameters<typeof message>): TimelineEntry => {
  const value = message(...args);
  return { type: 'message', id: value.id, message: value };
};

const preview = (projectId: string, slug: string, name: string, kind: Preview['kind'], state: Preview['state']): Preview => ({
  id: `${projectId}-${slug}`,
  name,
  kind,
  state,
  url: `https://${slug}--${projectId}.preview.example/`,
});

export const previewLink = (item: Preview): Link => ({ kind: 'preview', label: item.name, url: item.url });

const projects: Project[] = [
  { id: 'shop', name: '쇼핑몰', description: '상품 목록, 장바구니, 결제' },
  { id: 'landing', name: '랜딩 페이지', description: '소개 화면과 가입 유도' },
  { id: 'api', name: '주문 API', description: '주문 접수와 상태 조회' },
  { id: 'game', name: '퍼즐 게임', description: '한 손으로 하는 블록 퍼즐' },
  { id: 'notes', name: '메모 앱', description: '빠른 메모와 검색' },
];

/** Words in a lobby message that pick a project. The first match in this order wins. */
export const routeWords: [projectId: string, words: string[]][] = [
  ['shop', ['쇼핑', '장바구니', '결제', '상품']],
  ['landing', ['랜딩', '소개', '가입', '히어로']],
  ['api', ['api', '주문', '서버', '엔드포인트']],
  ['game', ['게임', '퍼즐', '블록', '점수']],
  ['notes', ['메모', '노트', '검색', '태그']],
];
export const fallbackProjectId = 'notes';

const accounts: Account[] = [
  { id: 'claude-work', tool: 'claude', label: '업무' },
  { id: 'claude-personal', tool: 'claude', label: '개인' },
  { id: 'codex-main', tool: 'codex', label: '기본' },
  { id: 'agy-main', tool: 'agy', label: '기본' },
];

const usage: Usage[] = [
  { accountId: 'claude-work', percent: 93, resetsAt: ahead(100) },
  { accountId: 'claude-personal', percent: 41, resetsAt: ahead(215) },
  { accountId: 'codex-main', percent: 18, resetsAt: ahead(4 * 24 * 60) },
  { accountId: 'agy-main', percent: 'unknown', resetsAt: null },
];

const previews = {
  shop: [
    preview('shop', 'main', 'main', 'branch', 'live'),
    preview('shop', 'cart-summary', 'cart-summary', 'branch', 'live'),
    preview('shop', 'coupon', 'coupon', 'branch', 'stopped'),
  ],
  landing: [
    preview('landing', 'hero-a', '히어로 A · 큰 문장', 'variant', 'live'),
    preview('landing', 'hero-b', '히어로 B · 제품 화면', 'variant', 'live'),
    preview('landing', 'hero-c', '히어로 C · 짧은 영상', 'variant', 'starting'),
  ],
  api: [
    preview('api', 'main', 'main', 'branch', 'live'),
    preview('api', 'order-status', 'order-status', 'branch', 'starting'),
  ],
  game: [
    preview('game', 'main', 'main', 'branch', 'live'),
    preview('game', 'combo-score', 'combo-score', 'branch', 'starting'),
  ],
  notes: [
    preview('notes', 'main', 'main', 'branch', 'live'),
    preview('notes', 'tag-filter', 'tag-filter', 'branch', 'stopped'),
  ],
};

const shopReport: Report = {
  id: 'shop-report-1',
  outcome: 'done',
  title: '장바구니 요약 개선',
  at: ago(12),
  done: ['장바구니 아래에 합계와 배송비를 고정 표시', '수량을 바꾸면 합계가 바로 갱신', '빈 장바구니 안내 화면 추가'],
  decided: ['배송비는 합계와 따로 한 줄로 표시', '품절 상품은 지우지 않고 흐리게 표시'],
  parked: ['쿠폰 중복 적용 규칙: 비용에 영향이 있어 결정이 필요함'],
  checks: [
    { label: '타입 검사', state: 'passed' },
    { label: '단위 테스트 48개', state: 'passed' },
    { label: '실제 기기 확인', state: 'not-run' },
  ],
  next: ['미리보기에서 합계 위치 확인', '쿠폰 규칙 결정'],
  links: [previewLink(previews.shop[1])],
};

const rooms: Record<string, Room> = {
  // Run ended with a report.
  shop: {
    projectId: 'shop',
    accountId: 'codex-main',
    unread: 2,
    plan: null,
    run: null,
    previews: previews.shop,
    timeline: [
      said('shop-1', 'owner', 96, '장바구니에서 합계가 잘 안 보여요. 배송비까지 한눈에 보이게 해 주세요.'),
      said(
        'shop-2',
        'coordinator',
        95,
        '합계 영역을 화면 아래에 고정하겠습니다. 작업은 세 가지입니다.\n\n- 합계와 배송비를 한 묶음으로 표시\n- 수량을 바꾸면 바로 다시 계산\n- 빈 장바구니 안내 추가\n\n백그라운드로 실행하고 끝나면 보고서를 남기겠습니다.',
      ),
      said('shop-3', 'owner', 94, '좋아요, 진행해 주세요.'),
      { type: 'report', id: shopReport.id, report: shopReport },
      said('shop-4', 'coordinator', 11, '실행이 끝났습니다. `cart-summary` 미리보기에서 바로 확인할 수 있습니다. 쿠폰 규칙은 결정이 필요해 남겨 두었습니다.'),
    ],
  },
  // Waiting on a question with three options, one per prototype variant.
  landing: {
    projectId: 'landing',
    accountId: 'claude-personal',
    unread: 1,
    plan: {
      active: false,
      steps: [
        { id: 'landing-s1', label: '기존 화면 살펴보기', state: 'done' },
        { id: 'landing-s2', label: '시안 세 개 만들기', state: 'done' },
        { id: 'landing-s3', label: '고른 시안 다듬기', state: 'pending' },
      ],
    },
    run: null,
    previews: previews.landing,
    timeline: [
      said('landing-1', 'owner', 58, '첫 화면을 새로 만들고 싶어요. 방향이 다른 시안 몇 개를 보여 주세요.'),
      said('landing-2', 'coordinator', 31, '시안 세 개를 만들었습니다.\n\n1. **A** 큰 문장 하나로 시작\n2. **B** 제품 화면을 먼저 보여 줌\n3. **C** 짧은 영상으로 분위기 전달\n\n세 시안 모두 같은 문구와 버튼을 씁니다.'),
      {
        type: 'question',
        id: 'landing-q1',
        question: {
          id: 'landing-q1',
          text: '어느 시안으로 이어 갈까요?',
          at: ago(30),
          answer: null,
          options: [
            { id: 'a', label: 'A · 큰 문장', description: '가장 빠르게 뜨고 메시지가 분명합니다.', previewId: 'landing-hero-a' },
            { id: 'b', label: 'B · 제품 화면', description: '무엇을 하는 제품인지 바로 보입니다.', recommended: true, previewId: 'landing-hero-b' },
            { id: 'c', label: 'C · 짧은 영상', description: '인상은 강하지만 첫 로딩이 1초쯤 늦습니다.', previewId: 'landing-hero-c' },
          ],
        },
      },
    ],
  },
  // Locked by a background run.
  api: {
    projectId: 'api',
    accountId: 'claude-personal',
    unread: 0,
    plan: null,
    run: {
      id: 'api-run-1',
      statusLine: '주문 상태 조회를 만드는 중',
      startedAt: ago(38),
      deadline: ahead(82),
      currentStep: '상태 조회 구현',
      stepNumber: 2,
      stepCount: 4,
      stopping: false,
    },
    previews: previews.api,
    timeline: [
      said('api-1', 'owner', 47, '주문 상태를 조회하는 엔드포인트가 필요해요. 응답은 어떤 모양이 될까요?'),
      said(
        'api-2',
        'coordinator',
        46,
        '`GET /orders/:id/status`로 만들겠습니다. 응답은 이렇습니다.\n\n```json\n{\n  "id": "order-1024",\n  "status": "shipped",\n  "updatedAt": "2026-01-15T05:20:00Z"\n}\n```\n\n없는 주문에는 `404`를 돌려줍니다. 상태 값의 뜻은 [상태 표](https://docs.preview.example/order-status)에 정리했습니다.',
      ),
      said('api-3', 'owner', 40, '좋습니다. 두 시간 안에 끝나는 만큼만 맡길게요.'),
      said('api-4', 'coordinator', 38, '백그라운드 실행을 시작했습니다. 끝나거나 멈추면 로비로 알리겠습니다.'),
    ],
  },
  // Mid-turn.
  game: {
    projectId: 'game',
    accountId: 'agy-main',
    unread: 0,
    plan: {
      active: true,
      steps: [
        { id: 'game-s1', label: '점수 규칙 확인', state: 'done' },
        { id: 'game-s2', label: '연속 제거 보너스 계산', state: 'active' },
        { id: 'game-s3', label: '점수 표시 움직임 추가', state: 'pending' },
        { id: 'game-s4', label: '단위 테스트 실행', state: 'pending' },
      ],
    },
    run: null,
    previews: previews.game,
    timeline: [
      said('game-1', 'owner', 180, '블록이 떨어지는 속도를 조금 늦춰 주세요.'),
      said('game-2', 'coordinator', 176, '한 칸에 `480ms`에서 `560ms`로 늦췄습니다. 10단계부터는 원래 속도로 돌아갑니다.'),
      said('game-3', 'owner', 2, '줄을 연달아 지우면 보너스 점수를 주고 싶어요.'),
      said('game-4', 'coordinator', 1, '연속으로 지울 때마다 보너스가 커지게 하겠습니다. 지금 계산 규칙을 바꾸는 중입니다.'),
    ],
  },
  // Idle with history.
  notes: {
    projectId: 'notes',
    accountId: 'codex-main',
    unread: 0,
    plan: null,
    run: null,
    previews: previews.notes,
    timeline: [
      said('notes-1', 'owner', 1510, '메모 검색이 느려요. 원인을 알 수 있을까요?'),
      said('notes-2', 'coordinator', 1506, '글자를 칠 때마다 모든 메모를 다시 읽고 있었습니다. `searchNotes()`가 입력마다 실행됩니다.\n\n입력이 멈추고 `150ms` 뒤에 한 번만 찾도록 바꾸면 됩니다.'),
      said('notes-3', 'owner', 1500, '그렇게 해 주세요.'),
      said(
        'notes-4',
        'coordinator',
        1488,
        '고쳤습니다.\n\n```ts\nconst query = useDebounced(input, 150);\nconst results = useMemo(() => searchNotes(query), [query]);\n```\n\n- 메모 1,000개 기준 검색 시간이 `320ms`에서 `40ms`로 줄었습니다\n- 제목에 `<b>` 같은 태그를 적어도 글자 그대로 보입니다',
      ),
      said('notes-5', 'owner', 1480, '빨라졌네요. 고마워요.'),
    ],
  },
};

const notices: Notice[] = [
  {
    id: 'notice-1',
    kind: 'done',
    projectId: 'shop',
    summary: '장바구니 요약 개선을 마쳤습니다. 결정할 일이 하나 남았습니다.',
    at: ago(12),
    read: false,
    links: shopReport.links,
  },
  {
    id: 'notice-2',
    kind: 'question',
    projectId: 'landing',
    summary: '어느 시안으로 이어 갈까요?',
    at: ago(30),
    read: false,
    links: previews.landing.slice(0, 2).map(previewLink),
  },
  {
    id: 'notice-3',
    kind: 'account-switch',
    projectId: 'api',
    summary: '사용량 한도가 가까워 다른 계정으로 이어 갑니다.',
    at: ago(36),
    read: true,
    links: [],
    accounts: { fromId: 'claude-work', toId: 'claude-personal' },
  },
  {
    id: 'notice-4',
    kind: 'stopped',
    projectId: 'game',
    summary: '효과음 추가가 마감 시간에 멈췄습니다. 세 단계 중 두 단계를 마쳤습니다.',
    at: ago(205),
    read: true,
    links: [],
  },
];

const lobbyMessages: Message[] = [
  message('lobby-1', 'owner', 47, '주문 API에 상태 조회를 넣고 싶어요.'),
  message('lobby-2', 'lobby', 47, '**주문 API** 방에 요청을 넣었습니다. 진행 상황은 그 방에서 볼 수 있습니다.', { routedTo: 'api' }),
  message('lobby-3', 'owner', 2, '퍼즐 게임에서 줄을 연달아 지우면 보너스 점수를 주고 싶어요.'),
  message('lobby-4', 'lobby', 2, '**퍼즐 게임** 방에 요청을 넣었습니다. 코디네이터가 바로 시작했습니다.', { routedTo: 'game' }),
];

/** The zone of the preview domain: a host name of the owner's lies inside it. */
export const hostZone = 'example.com';

export const baseAddress = (projectId: string) => `https://live--${projectId}.preview.${hostZone}/`;

/** The values each project named. With the saved names of the shop they show all four states of a value. */
const namedValues: Record<string, Omit<LiveValue, 'saved' | 'asked'>[]> = {
  shop: [
    { name: 'PAYMENT_KEY', needed: true, about: '결제 API의 비밀 키', form: 'sk_live_로 시작하는 문자열', without: '결제가 실패합니다' },
    { name: 'DATABASE_URL', needed: true, about: '주문을 저장하는 데이터베이스 주소', form: 'postgres://사용자:비밀번호@호스트/이름', without: '제품이 시작되지 않습니다' },
    { name: 'SENTRY_DSN', needed: false, about: '오류를 보내는 곳', form: '', without: '오류가 기록되지 않습니다' },
    { name: 'PAGE_SIZE', needed: true, about: '한 페이지에 표시할 수', open: true },
    { name: 'SITE_TITLE', needed: false, about: '화면의 제목', open: true },
    { name: 'WELCOME_TEXT', needed: false, about: '첫 화면의 인사말', open: true },
  ],
};

/** What `GET values` answers: the named values in the project's order, then the saved names it did not name. */
export function liveValues(projectId: string, saved: string[]) {
  const named = namedValues[projectId] ?? [];
  const values: LiveValue[] = [
    ...named.map((value) => ({ ...value, saved: saved.includes(value.name), asked: true })),
    ...saved.filter((name) => !named.some((value) => value.name === name)).map((name) => ({ name, saved: true, asked: false })),
  ];
  return { names: saved, values };
}

/** The values the project names as needed that are not saved. */
export const neededEmpty = (projectId: string, saved: string[]) =>
  liveValues(projectId, saved).values.filter((value) => value.asked && value.needed !== false && !value.saved).length;

export const notSetUp: MockProduct = {
  live: {
    hosting: true, reason: '', state: 'not set up', running: false, commands: false, commit: null, ahead: null,
    versions: [], valuesNewer: false, neededEmpty: 0, keepsEnding: false, step: null, changing: null,
  },
  base: null,
  hosts: [],
  values: [],
  log: [],
  builds: {},
  failed: null,
  requests: [],
};

const iso = (minutes: number) => new Date(ago(minutes)).toISOString();
const version = (id: string, commit: string, subject: string, minutes: number, published = false) =>
  ({ id, commit, subject, publishedAt: iso(minutes), published });
const buildOutput = 'npm ci\nadded 212 packages\nnpm run build\nbuild finished';
/** Each version was built when it was published. */
const buildsOf = (versions: LiveVersion[]) => Object.fromEntries(versions.map(({ id, commit, publishedAt }) =>
  [id, { version: id, commit, ok: true, reason: '', at: publishedAt, output: buildOutput }]));

const shopLog = [
  { id: '1a4f9c02d7e8', subject: '상품 목록 화면 추가' },
  { id: '5be03d91a6c4', subject: '장바구니 담기' },
  { id: '8c27e5f4b019', subject: '결제 화면 연결' },
  { id: 'b6d1480a3f72', subject: '배송비 표시' },
  { id: 'd93a7b2c5e10', subject: '합계 영역 고정' },
  { id: 'f04c8e6a91bd', subject: '빈 장바구니 안내' },
];

const shopVersions = [
  version('shop-v1', shopLog[0].id, shopLog[0].subject, 4300),
  version('shop-v2', shopLog[1].id, shopLog[1].subject, 2900),
  version('shop-v3', shopLog[2].id, shopLog[2].subject, 1500),
  version('shop-v4', shopLog[3].id, shopLog[3].subject, 300, true),
];

const notesLog = [
  { id: 'a90c3f5d1b62', subject: '메모 고정하기' },
  { id: '2e8b6c41f9a3', subject: '메모 검색 속도 개선' },
  { id: '7d15a9e3c04b', subject: '태그로 걸러 보기' },
];
const notesVersions = [
  version('notes-v1', notesLog[0].id, notesLog[0].subject, 2800),
  version('notes-v2', notesLog[1].id, notesLog[1].subject, 1400, true),
];

const shopSaved = ['PAYMENT_KEY', 'SHOP_TITLE', 'PAGE_SIZE', 'SITE_TITLE'];

const products: Record<string, MockProduct> = {
  // Running, with two host names, three earlier versions and a request to publish that waits.
  shop: {
    live: {
      ...notSetUp.live,
      state: 'running', running: true, commands: true, ahead: 2,
      commit: { id: shopLog[3].id, subject: shopLog[3].subject, publishedAt: iso(300) },
      versions: shopVersions, neededEmpty: neededEmpty('shop', shopSaved),
    },
    base: baseAddress('shop'),
    hosts: [
      { host: `shop.${hostZone}`, state: 'connected', reason: '' },
      { host: `store.${hostZone}`, state: 'connected', reason: '' },
    ],
    values: shopSaved,
    log: shopLog,
    builds: buildsOf(shopVersions),
    failed: null,
    requests: [{
      id: 'publish-1', conversation: null, commit: shopLog[5].id, subject: shopLog[5].subject, ahead: 2,
      commands: null, neededEmpty: neededEmpty('shop', shopSaved), state: 'waiting', reason: '',
    }],
  },
  // The last publishing failed; the version before it stays up, and an earlier one is kept.
  notes: {
    ...notSetUp,
    live: {
      ...notSetUp.live,
      state: 'failed', running: true, commands: true, ahead: 1,
      commit: { id: notesLog[1].id, subject: notesLog[1].subject, publishedAt: iso(1400) },
      versions: notesVersions,
    },
    base: baseAddress('notes'),
    log: notesLog,
    builds: buildsOf(notesVersions),
    failed: {
      version: 'notes-v3', commit: notesLog[2].id, ok: false, reason: 'The build command ended with code 1.', at: iso(25),
      output: "npm ci\nadded 180 packages\nnpm run build\nsrc/filter.ts(12,7): error TS2304: Cannot find name 'tags'.",
    },
  },
  game: notSetUp,
};

export function initialState(mode: MockMode): MockState {
  const base: MockState = {
    connection: { state: 'online', since: MOCK_START },
    projects,
    rooms,
    lobby: { messages: lobbyMessages, notices },
    accounts,
    usage,
    live: products,
  };
  switch (mode) {
    case 'empty':
      return { ...base, projects: [], rooms: {}, lobby: { messages: [], notices: [] }, live: {} };
    case 'slow':
      return { connection: { state: 'connecting', since: MOCK_START }, projects: [], rooms: {}, lobby: { messages: [], notices: [] }, accounts: [], usage: [], live: {} };
    case 'error':
      return {
        ...base,
        connection: { state: 'lost', since: ago(1) },
        lobby: {
          notices,
          messages: [...lobbyMessages, message('lobby-5', 'owner', 0, '메모 앱에 태그로 걸러 보는 기능을 넣어 주세요.', { state: 'failed' })],
        },
      };
    default:
      return base;
  }
}

/** Scripted copy the engine plays back. */
export const script = {
  /** Steps of the fixture run in the `api` room. */
  apiRunSteps: ['응답 형식 정하기', '상태 조회 구현', '오류 응답 정리', '전체 테스트 실행'],
  runSteps: ['작업 나누기', '구현', '검토', '전체 테스트 실행'],
  turnSteps: ['관련 문서 읽기', '바꿀 곳 정리', '변경하고 검사하기'],
  answerSteps: ['고른 방향 기록', '세부 다듬기', '실행 준비'],
  gameReply:
    '보너스 점수를 넣었습니다.\n\n- 두 줄 연속: `x1.5`\n- 세 줄 연속: `x2`\n- 네 줄 이상: `x3`\n\n`combo-score` 미리보기에서 해 볼 수 있습니다.',
  turnReply: (request: string) =>
    `요청을 반영했습니다: ${request.replace(/\s+/g, ' ').slice(0, 60)}\n\n- 기존 동작은 그대로 두었습니다\n- \`npm test\`가 통과했습니다\n\n더 바꿀 부분이 있으면 이어서 말해 주세요.`,
  runReply: '백그라운드 실행을 시작합니다. 끝나거나 멈추면 로비로 알리겠습니다.',
  answerReply: (answer: string) => `**${answer}**(으)로 이어 가겠습니다. 남은 작업은 백그라운드로 실행합니다.`,
  routed: (project: string, busy: boolean) =>
    busy
      ? `**${project}** 방에 요청을 넣었습니다. 지금 하던 일이 끝나면 이어서 시작합니다.`
      : `**${project}** 방에 요청을 넣었습니다. 코디네이터가 바로 시작합니다.`,
  noProjects: '아직 등록된 프로젝트가 없습니다. 서버에 프로젝트를 추가하면 여기서 바로 맡길 수 있습니다.',
  turnNotice: '요청한 변경을 마쳤습니다.',
  runStatus: '맡긴 작업을 진행하는 중',
  runDoneNotice: '맡긴 작업을 마쳤습니다.',
  runStoppedNotice: '요청으로 실행을 멈췄습니다. 마친 단계까지 저장했습니다.',
};

export function runReport(id: string, at: number, room: Room, steps: string[], completed: number, outcome: Report['outcome']): Report {
  const stopped = outcome === 'stopped';
  const live = room.previews.filter((item) => item.state === 'live').slice(0, 2);
  return {
    id,
    outcome,
    title: stopped ? '실행을 멈췄습니다' : '맡긴 작업을 마쳤습니다',
    at,
    done: steps.slice(0, completed),
    decided: ['기존 화면과 동작은 그대로 유지'],
    parked: stopped ? steps.slice(completed).map((step) => `${step}: 멈춰서 남겨 둠`) : [],
    checks: [
      { label: '타입 검사', state: 'passed' },
      { label: '전체 테스트', state: stopped ? 'not-run' : 'passed' },
    ],
    next: stopped ? ['이어서 할지 결정'] : ['미리보기에서 결과 확인'],
    links: live.map(previewLink),
  };
}

const task = (id: string, title: string, state: string, tag?: string) => ({ id, title, state, ...(tag && { tag }) });
/** The answer of the progress read (WEB-54): free tasks in every state, some without a lane, beside the three open tasks that a session reserved. */
export const progressRecord = {
  at: new Date(MOCK_START).toISOString(),
  remaining: 8, free: 5, ready: 2,
  lanes: [
    { lane: 'search', free: 2, ready: 1, tasks: [task('T044', '검색어 자동 완성', 'ready'), task('T045', '검색 결과 정렬', 'waiting')] },
    { lane: 'settings', free: 2, ready: 0, tasks: [task('T046', '알림 설정 화면', 'files', 'checkout'), task('T047', '언어 선택', 'blocked')] },
    { lane: null, free: 1, ready: 1, tasks: [task('T048', '문서 오타 고치기', 'ready')] },
  ],
  proposals: [],
  running: { count: 1, sessions: [{ kind: 'worker', tag: 'checkout', task: 'T041', question: null, tool: 'claude',
    model: null, account: null, startedAt: new Date(ago(40)).toISOString(), seenAt: new Date(ago(1)).toISOString(),
    reserved: 4, finished: 1 }] },
};

const releaseNames = ['0.4.0', '0.3.1', '0.3.0', '0.2.0', '0.1.0'];
/** The answer of the release read (WEB-55), two releases a page. A project without a product has no published release. */
export function releaseRecord(publishedAt: string | null, before?: string) {
  const all = releaseNames.map((name, index) => ({
    name, date: `2601${String(14 - index * 3).padStart(2, '0')}`,
    entries: [{ task: `T0${40 - index}`, text: `${name}에 들어간 변경` }, { task: null, text: '작은 수정' }],
  }));
  const from = before === undefined ? 0 : all.findIndex(({ name }) => name === before) + 1 || all.length;
  const releases = all.slice(from, from + 2);
  return {
    record: true, newest: { name: all[0].name, date: all[0].date }, published: publishedAt ? { name: all[1].name, date: all[1].date } : null, publishedAt,
    waiting: [{ task: 'T041', text: '장바구니 수량 바꾸기' }], releases,
    next: from + releases.length < all.length ? releases.at(-1)!.name : null,
  };
}

type MockEntry = { id: string; level: number | null; kind: string; why: string | null; result: string | null; detail: string | null; refs: string[]; date: string; text: string };
const inboxLine = (id: string, level: number, kind: string, why: string, result: string, detail: string, date = '260114'): MockEntry =>
  ({ id, level, kind, why, result, detail, refs: ['T041'], date, text: `${why} ${result} ${detail}` });
/** Newest first. Level 4 has three pages of the read. */
const inboxLines: MockEntry[] = [
  inboxLine('10000001', 1, 'parked', '끝난 작업의 브랜치를 자동으로 지울지 정해야 합니다.', '원격에 사본이 있는 것만 지워져 목록이 짧아집니다.', '지금은 브랜치를 남깁니다. 다른 방법: 모두 남기기'),
  inboxLine('10000002', 1, 'waiting', '결제 심사가 끝나야 합니다.', '심사가 끝나면 결제가 열립니다.', '심사 결과를 기다립니다 — until@host: npm run review'),
  inboxLine('20000001', 2, 'decided', '알림을 어디까지 보일지 정했습니다.', '완료와 질문만 보입니다.', '다른 방법: 계정 알림도 보이기'),
  inboxLine('20000002', 2, 'suggest', '검색 결과에 미리보기가 없습니다.', '결과마다 첫 줄이 보입니다.', '목록을 열지 않고 고를 수 있습니다.'),
  inboxLine('20000003', 2, 'parked', '빈 화면에 그림을 둘지 정해야 합니다.', '첫 화면에 그림이 보입니다.', '추천: 그림 하나'),
  inboxLine('30000001', 3, 'decided', '검사를 나누는 방법을 정했습니다.', '검사가 빨라집니다.', '다른 방법: 그대로 두기'),
  inboxLine('30000002', 3, 'suggest', '오래된 도구가 있습니다.', '설치가 빨라집니다.', '도구 하나를 바꿉니다.'),
  ...Array.from({ length: 64 }, (_, index) =>
    inboxLine(`400000${String(index + 10)}`, 4, 'decided', `기록 ${index + 1}을 남겼습니다.`, '제품은 그대로입니다.', '바뀐 문서 이름')),
  { id: '50000001', level: null, kind: 'parked', why: null, result: null, detail: null, refs: [], date: '251220', text: '이전 형식으로 적힌 줄' },
];

/** One project's inbox as the server answers it (WEB-45). It holds what was answered, so that an answer can be taken back. */
export function inboxMock() {
  type Answered = { ids: string[]; requests: number };
  const answers = new Map<string, Answered>();
  let lastAnswer = 0;
  const left = () => {
    const gone = new Set([...answers.values()].flatMap(({ ids }) => ids));
    return inboxLines.filter(({ id }) => !gone.has(id));
  };
  const outcome = ({ kind, detail }: MockEntry, answer: 'approve' | 'reject') => kind === 'waiting' && detail?.includes('until@')
    ? { outcome: 'refused', reason: 'until-command' }
    : { outcome: kind === 'decided' && answer === 'approve' || kind === 'suggest' && answer === 'reject' ? 'leave' : 'request',
      ...(kind === 'decided' && answer === 'reject' && { built: 'built' }) };
  const act = (entries: MockEntry[], answer: 'approve' | 'reject', dryRun = false) => {
    const count = (name: string) => entries.filter((entry) => outcome(entry, answer).outcome === name).length;
    const ids = entries.filter((entry) => outcome(entry, answer).outcome !== 'refused').map(({ id }) => id);
    const answerId = !dryRun && ids.length ? String(++lastAnswer).padStart(8, '0') : null;
    if (answerId) answers.set(answerId, { ids, requests: count('request') });
    return { answerId, stay: count('refused'), leave: count('leave'), requests: count('request') };
  };
  return {
    read(level?: string, before?: string) {
      const all = left();
      const rows = all.filter((entry) => !level || String(entry.level ?? 'none') === level);
      const start = before ? rows.findIndex(({ id }) => id === before) + 1 : 0;
      const entries = rows.slice(start, start + 30);
      const count = (wanted: number | null) => all.filter((entry) => entry.level === wanted).length;
      return {
        counts: { 1: count(1), 2: count(2), 3: count(3), 4: count(4), none: count(null),
          requests: [...answers.values()].reduce((sum, { requests }) => sum + requests, 0), waiting: all.filter(({ kind }) => kind === 'waiting').length },
        entries: entries.map((entry) => ({ ...entry, subject: null, answers: { approve: outcome(entry, 'approve'), reject: outcome(entry, 'reject') } })),
        next: start + 30 < rows.length ? entries.at(-1)!.id : null,
      };
    },
    answer(id: string, answer: 'approve' | 'reject') {
      const { answerId } = act(left().filter((entry) => entry.id === id), answer);
      return { answerId, already: !answerId };
    },
    approveLevel(level: string, ids?: string[]) {
      const entries = left().filter((entry) => String(entry.level) === level && (!ids || ids.includes(entry.id)));
      return { ...act(entries, 'approve', !ids), skipped: ids ? ids.length - entries.length : null, ...(!ids && { ids: entries.map(({ id }) => id) }) };
    },
    undo(answerId: string) {
      const answered = answers.get(answerId);
      answers.delete(answerId);
      return answered && { answerId, restored: answered.ids.length };
    },
  };
}
