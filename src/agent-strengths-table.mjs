// The entry date is when the advice was written. Each figure keeps its board's own date.
const date = '2026-12-28'
const arena = { source: 'arena', date: '2026-12-23' }
const agent = { ...arena, board: 'agent' }
const outcome = { ...arena, board: 'agent_task_outcome' }
const tools = { ...arena, board: 'agent_tool_efficiency' }
const steering = { ...arena, board: 'agent_steerability' }
const webdev = { ...arena, board: 'webdev' }
const document = { ...arena, board: 'document' }
const vision = { ...arena, board: 'vision' }
const text = { ...arena, board: 'text', date: '2026-12-24' }
const search = { ...arena, board: 'search', date: '2026-11-19' }
const terminal = { source: 'terminal-bench', board: 'Terminal-Bench 4.1', date: '2026-12-27' }

const entries = [
    {
      family: 'fable', version: '5.2', date,
      good: 'best in agent work, tool use and following directions',
      weak: 'the slowest and the most expensive',
      fits: 'the hardest design, work across modules',
      figures: [
        { ...agent, rank: 1, effort: 'max' },
        { ...outcome, rank: 1, effort: 'max' },
        { ...tools, rank: 1, effort: 'max' },
        { ...steering, rank: 1, effort: 'max' },
        { ...webdev, rank: 4, effort: 'xhigh' },
        { ...document, rank: 23, effort: 'max' },
        { ...terminal, value: 65.8, effort: 'max' },
      ],
    },
    {
      family: 'opus', version: '5.6', date,
      good: 'strong coding and web screens, fast at high effort',
      weak: 'not cheap',
      fits: 'main implementation, screens',
      figures: [
        { ...agent, rank: 4, effort: 'high' },
        { ...outcome, rank: 4, effort: 'high' },
        { ...tools, rank: 7, effort: 'high' },
        { ...steering, rank: 6, effort: 'high' },
        { ...webdev, rank: 2, effort: 'high' },
        { ...terminal, value: 70.3, effort: 'max' },
      ],
    },
    {
      family: 'sonnet', version: '5.6', date,
      good: 'uses tools and follows directions very well',
      weak: 'slow at the highest effort',
      fits: 'coordination, implementation, review',
      figures: [
        { ...agent, rank: 5, effort: 'max' },
        { ...outcome, rank: 7, effort: 'max' },
        { ...tools, rank: 2, effort: 'max' },
        { ...steering, rank: 3, effort: 'max' },
        { ...terminal, value: 69.4, effort: 'max' },
      ],
    },
    {
      family: 'haiku', version: '5.5', date,
      good: 'reads code with few tokens, cheap tool use',
      weak: 'weak at whole tasks',
      fits: 'search, summaries',
      figures: [
        { ...agent, rank: 37, effort: 'high' },
        { ...outcome, rank: 53, effort: 'high' },
        { ...tools, rank: 14, effort: 'high' },
        { ...webdev, rank: 56, effort: 'high' },
        { ...terminal, value: 40.0, effort: 'max' },
      ],
    },
    {
      family: 'astra', version: '6.3', date,
      good: 'best in web screens, text, documents and images, good value at medium effort',
      weak: 'reads more than Claude for the same work',
      fits: 'screens, image and document input, implementation, independent review',
      figures: [
        { ...agent, rank: 2, effort: 'max' },
        { ...agent, rank: 8, effort: 'medium' },
        { ...tools, rank: 11, effort: 'max' },
        { ...steering, rank: 4, effort: 'max' },
        { ...steering, rank: 5, effort: 'medium' },
        { ...webdev, rank: 1, effort: 'max' },
        { ...text, rank: 1, effort: 'max' },
        { ...document, rank: 1, effort: 'max' },
        { ...vision, rank: 1, effort: 'max' },
        { ...terminal, value: 68.2, effort: 'max' },
      ],
    },
    {
      family: 'sol', version: '6.2', date,
      good: 'solid coding at a low cost, fast',
      weak: 'weak documents, states wrong facts often',
      fits: 'well-scoped implementation',
      figures: [
        { ...agent, rank: 20, effort: 'max' },
        { ...tools, rank: 19, effort: 'max' },
        { ...webdev, rank: 12, effort: 'max' },
        { ...search, rank: 28, effort: 'max' },
        { ...terminal, value: 61.5, effort: 'max' },
      ],
    },
    {
      family: 'terra', version: '6.1', date,
      good: 'runs builds and tests well at a very low cost',
      weak: 'weak documents',
      fits: 'tests, mechanical edits',
      figures: [
        { ...agent, rank: 16, effort: 'max' },
        { ...agent, rank: 27, effort: 'medium' },
        { ...tools, rank: 9, effort: 'medium' },
        { ...webdev, rank: 22, effort: 'max' },
        { ...terminal, value: 53.3, effort: 'max' },
      ],
    },
    {
      family: 'luna', version: '6', date,
      good: 'the fastest and the cheapest',
      weak: 'fails at whole coding tasks',
      fits: 'log and text summaries only',
      figures: [
        { ...agent, rank: 48, effort: 'max' },
        { ...agent, rank: 66, effort: 'low' },
        { ...tools, rank: 44, effort: 'low' },
        { ...webdev, rank: 65, effort: 'max' },
        { ...terminal, value: 15.2, effort: 'max' },
      ],
    },
    {
      family: 'helium', version: null, date,
      good: 'very good documents and presentations, few invented facts',
      weak: 'more invented facts at low effort, wasteful with tools',
      fits: 'research, plan review, second opinion',
      figures: [
        { ...agent, rank: 11, effort: 'xhigh' },
        { ...outcome, rank: 9, effort: 'xhigh' },
        { ...tools, rank: 27, effort: 'xhigh' },
        { ...webdev, rank: 11, effort: 'xhigh' },
        { ...text, rank: 10, effort: 'xhigh' },
        { ...terminal, value: 60.6, effort: 'max' },
      ],
    },
    {
      family: 'neon', version: '4', date,
      good: 'strong agent work and text',
      weak: 'wasteful with tools',
      fits: 'planning drafts, implementation when others are full',
      figures: [
        { ...agent, rank: 6, effort: 'xhigh' },
        { ...outcome, rank: 5, effort: 'xhigh' },
        { ...tools, rank: 33, effort: 'xhigh' },
        { ...webdev, rank: 9, effort: 'xhigh' },
        { ...text, rank: 4, effort: 'xhigh' },
        { ...terminal, value: 61.2, effort: 'max' },
      ],
    },
    {
      family: 'carbon', version: '4', date,
      good: 'very strong text and reasoning',
      weak: 'slow, wasteful with tools',
      fits: 'hard questions when others are full',
      figures: [
        { ...agent, rank: 7, effort: 'high' },
        { ...outcome, rank: 6, effort: 'high' },
        { ...tools, rank: 43, effort: 'high' },
        { ...webdev, rank: 10, effort: 'high' },
        { ...text, rank: 2, effort: 'high' },
        { ...terminal, value: 64.6, effort: 'high' },
      ],
    },
    {
      family: 'hydrogen', version: '4', date,
      good: 'the fewest invented facts',
      weak: 'wasteful with tools, weak documents',
      fits: 'fact checks, simple research',
      figures: [
        { ...agent, rank: 12, effort: 'xhigh' },
        { ...tools, rank: 42, effort: 'xhigh' },
        { ...webdev, rank: 21, effort: 'xhigh' },
        { ...text, rank: 8, effort: 'xhigh' },
        { ...terminal, value: 56.4, effort: 'max' },
      ],
    },
]

// The first ranking: `workRanking` over every Arena board, collected on this date (figures of 2026-12-28, search of
// 2026-11-19), and the Terminal-Bench figures above. The entries cite only some of these boards, so it cannot be
// computed from them. A model with too few boards for a kind has no score there.
const ranking = {
  date: '2026-12-30',
  scores: {
    orchestrate: {
      'fable@5.2': 98, 'sonnet@5.6': 95, 'opus@5.6': 93, 'astra@6.3': 91, 'neon@4': 78, 'terra@6.1': 74,
      'carbon@4': 73, 'helium@null': 68, 'hydrogen@4': 62, 'sol@6.2': 58, 'haiku@5.5': 35, 'luna@6': 19,
    },
    plan: {
      'astra@6.3': 98, 'carbon@4': 93, 'neon@4': 92, 'hydrogen@4': 82, 'helium@null': 80, 'fable@5.2': 72,
      'opus@5.6': 59, 'sonnet@5.6': 49,
    },
    write: {
      'astra@6.3': 100, 'carbon@4': 98, 'neon@4': 94, 'hydrogen@4': 88, 'helium@null': 82, 'fable@5.2': 50,
      'opus@5.6': 22, 'sonnet@5.6': 6,
    },
    code: {
      'fable@5.2': 97, 'opus@5.6': 96, 'sonnet@5.6': 95, 'astra@6.3': 94, 'helium@null': 78, 'neon@4': 78,
      'carbon@4': 77, 'sol@6.2': 75, 'terra@6.1': 73, 'hydrogen@4': 68, 'haiku@5.5': 43, 'luna@6': 14,
    },
    screen: {
      'astra@6.3': 99, 'opus@5.6': 98, 'fable@5.2': 95, 'carbon@4': 87, 'neon@4': 87, 'helium@null': 82,
      'sol@6.2': 78, 'hydrogen@4': 71, 'terra@6.1': 63, 'haiku@5.5': 17, 'luna@6': 6,
    },
    review: {
      'fable@5.2': 97, 'astra@6.3': 96, 'opus@5.6': 96, 'sonnet@5.6': 96, 'carbon@4': 89, 'neon@4': 88,
      'helium@null': 81, 'hydrogen@4': 77, 'terra@6.1': 72, 'sol@6.2': 70, 'haiku@5.5': 39, 'luna@6': 17,
    },
    search: {
      'fable@5.2': 100, 'sonnet@5.6': 93, 'opus@5.6': 91, 'astra@6.3': 88, 'terra@6.1': 76, 'helium@null': 64,
      'neon@4': 63, 'sol@6.2': 60, 'carbon@4': 53, 'haiku@5.5': 52, 'hydrogen@4': 49, 'luna@6': 15,
    },
  },
}

export const SHIPPED_STRENGTHS = {
  schemaVersion: 1,
  date,
  sources: [
    {
      id: 'arena', name: 'Arena', url: 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset',
      credit: 'Leaderboard Dataset, selected overall ranks', date,
      license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    },
    {
      id: 'terminal-bench', name: terminal.board, url: 'https://www.tbench.ai/?version=4.1',
      credit: 'Individual scores for coding tasks', date: terminal.date,
    },
    {
      id: 'artificial-analysis', name: 'Artificial Analysis', url: 'https://artificialanalysis.ai/',
      credit: 'Speed, cost, documents and factual accuracy', date,
    },
  ],
  entries,
  ranking,
}
