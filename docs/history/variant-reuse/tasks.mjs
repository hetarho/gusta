export const tasks = [
  {
    id: 'labels',
    contract:
      'items is an array of strings. Trim each and lowercase it. Drop empty strings. Keep only the first occurrence of each normalized value, retaining input order. Return an array of strings.',
    examples: [
      [
        [' E ', 'f ', 'E', 'F', 'z', '  '],
        ['e', 'f', 'z'],
      ],
      [
        ['B', ' a', 'A', 'b', 'b', 'b '],
        ['b', 'a'],
      ],
      [[' \t', ' '], []],
      [
        ['Ab C', 'ab  c'],
        ['ab c', 'ab  c'],
      ],
    ],
  },
  {
    id: 'spans',
    contract:
      'items is an array of integers. Deduplicate, sort numerically ascending and group consecutive integers into maximal runs. Return an array of strings, one per run. A singleton is its decimal number. A longer run is first and last decimal numbers joined with "..".',
    examples: [
      [
        [12, 2, 0, 2, 1, 11, -1, 5],
        ['-1..2', '5', '11..12'],
      ],
      [
        [10, 3, 2, 3],
        ['2..3', '10'],
      ],
      [[-5, -6, -4], ['-6..-4']],
      [[0], ['0']],
    ],
  },
  {
    id: 'tiny',
    contract:
      'items is an array of integers. Return an array of the decimal strings of even integers in input order, retaining duplicates.',
    examples: [
      [
        [3, -2, 0, 4, 2, 4],
        ['-2', '0', '4', '2', '4'],
      ],
      [[1, 1, 3], []],
      [[0], ['0']],
    ],
  },
  {
    id: 'totals',
    contract:
      'items is an array of [key, number] pairs with a string key. Trim keys, ignore blank keys, sum numbers per trimmed key (case sensitive), remove totals equal to zero. Sort by total descending then key ascending using JS string comparison. Return up to four strings "key=total".',
    examples: [
      [
        [
          [' a', 4],
          ['b', 3],
          ['a ', -1],
          ['x', 0],
          ['z', -3],
          [' ', 4],
        ],
        ['a=3', 'b=3', 'z=-3'],
      ],
      [
        [
          ['f', 3],
          ['d', 5],
          ['a', 1],
          ['b', 2],
          ['c', 6],
          ['e', 4],
        ],
        ['c=6', 'd=5', 'e=4', 'f=3'],
      ],
      [
        [
          ['A', 5],
          ['a', 5],
          ['toString', 1],
          ['n', 1],
          ['n', -1],
        ],
        ['A=5', 'a=5', 'toString=1'],
      ],
    ],
  },
  {
    id: 'paths',
    contract:
      'items is an array of path strings. Split each on "/", ignore empty and "." parts. Each ".." pops one previous part if any. Return one normalized absolute path string per input, always starting with "/" with no trailing slash except at root. Preserve input order and duplicates.',
    examples: [
      [
        ['../a/../b', '/', '//a/b/.', 'a/b/../c/'],
        ['/b', '/', '/a/b', '/a/c'],
      ],
      [
        ['', '', '../..', '/./.a/./'],
        ['/', '/', '/', '/.a'],
      ],
      [
        ['a/b/../../c', 'd//e/'],
        ['/c', '/d/e'],
      ],
    ],
  },
  {
    id: 'chunks',
    contract:
      'items is an array of nonempty strings without spaces. Greedily pack adjacent words in input order into lines up to 8 characters including one space between words. Never split a word. Allow longer words alone on their line. Return an array of nonempty line strings.',
    examples: [
      [
        ['a', 'bb', 'cccc', 'd'],
        ['a bb', 'cccc d'],
      ],
      [
        ['abcdefgh', 'z', 'longerword', 'd'],
        ['abcdefgh', 'z', 'longerword', 'd'],
      ],
      [
        ['abc', 'defg', 'a', 'a'],
        ['abc defg', 'a a'],
      ],
    ],
  },
]
export const header =
  'Pure JS. No imports, mutation of inputs, external state, comments or examples. Use exactly the named top-level function declarations. '
export const view = [
  'Return rows joined with " | " or "-" if empty.',
  'Return a string of lines joined by newline, with each row prefixed by its 1-based position followed by ") ". Return "-" if empty.',
]
export function prompt(task, arm) {
  return (
    header +
    'prepare(items) produces an array of strings. ' +
    task.contract +
    ' view(items) must call prepare(items) once to get rows. ' +
    view[arm === 'P' ? 0 : 1] +
    ' ' +
    (arm === 'R'
      ? 'The host supplies prepare unchanged. Write ONLY function view(items).'
      : 'Write function prepare(items) followed by function view(items).')
  )
}

export function batchPrompt(set, arm) {
  if (set.length === 1) return prompt(set[0], arm)
  const contracts = set.map((t, i) => 'prepare' + (i + 1) + '(items): ' + t.contract).join('\n')
  return (
    header +
    'Implement ' +
    set.length +
    ' independent tasks. Each prepareN(items) produces an array of strings. Each viewN(items) must call its corresponding prepareN(items) once to get rows. ' +
    view[arm === 'P' ? 0 : 1] +
    '\n' +
    contracts +
    '\n' +
    (arm === 'R'
      ? 'The host supplies all prepare functions unchanged. Write ONLY the view functions.'
      : 'For each task write function prepareN(items) followed by function viewN(items).') +
    ' Replace N by each task number, starting at 1. Return declarations in that order. No shared declarations.'
  )
}
