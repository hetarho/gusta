// Checks a screen definition against the catalog and resolves its values into the tree of parts to draw.
// The server leaves out a definition that fails (src/hyper-screens.mjs). This is the client's own guard.
import catalog from '@catalog';

export type PartName = keyof typeof catalog.parts;
type Json = Record<string, unknown>;
type Rule = { type: string; required?: boolean; values?: string[] };
/** The rows of each catalog source, such as `{ rooms }`. */
export type Sources = Record<string, readonly object[] | undefined>;
/** A part with its values read: texts to show, an action's request, a link's target. Lists are expanded. */
export interface Drawn { part: PartName; props: Record<string, string>; children: Drawn[] }
export type Bound = { root: Drawn } | { refused: 'invalid' | 'tooLarge' };

const { limits } = catalog;
const rulesOf: Record<string, Record<string, Rule>> = catalog.parts;
const targets = catalog.linkTargets.map((target) => new RegExp(`^${target.replace('<id>', '[a-z0-9]+(?:-[a-z0-9]+)*')}$`));

class Refusal extends Error {
  constructor(readonly reason: 'invalid' | 'tooLarge') { super(reason); }
}
function must(holds: boolean): asserts holds {
  if (!holds) throw new Refusal('invalid');
}

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isDrawable = (value: unknown) => typeof value === 'string' || Number.isFinite(value);
const hasOnly = (object: Json, known: string[]) => Object.keys(object).every((key) => known.includes(key));
// RFC 6901.
const isPointer = (value: unknown) => typeof value === 'string' && /^(?:\/(?:[^~]|~[01])*)?$/.test(value);

function isBinding(value: unknown): value is Record<string, string> {
  if (!isObject(value)) return false;
  if (Object.hasOwn(value, 'item')) return hasOnly(value, ['item']) && isPointer(value.item);
  if (!isPointer(value.path) || !hasOnly(value, ['source', 'path'])) return false;
  return !Object.hasOwn(value, 'source') || catalog.sources.some(({ name }) => name === value.source);
}

// undefined = nothing there.
function lookUp(document: unknown, pointer: string) {
  let value = document;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (Array.isArray(value) ? !/^(0|[1-9]\d*)$/.test(key) : !isObject(value)) return undefined;
    if (!Object.hasOwn(value as object, key)) return undefined;
    value = (value as Json)[key];
  }
  return value;
}

/** Only the catalog's fields of each row, as texts. */
function rowsOf(fields: string[], rows: readonly object[]) {
  return rows.map((row) => Object.fromEntries(fields.map((field) => {
    const value = (row as Json)[field];
    return [field, isDrawable(value) ? value : ''];
  })));
}

/** Checks every part by itself, also one that no list draws at the moment. */
function checkDefinition(definition: unknown) {
  must(isObject(definition) && hasOnly(definition, ['format', 'catalog', 'id', 'title', 'data', 'parts', 'actions']));
  for (const key of ['format', 'catalog'] as const) {
    const version = definition[key];
    must(Number.isInteger(version) && (version as number) >= 1 && (version as number) <= catalog[key]);
  }
  const { data = {}, actions = {}, parts } = definition;
  must(isObject(data) && isObject(actions) && Array.isArray(parts) && parts.length <= limits.maxParts);
  for (const action of Object.values(actions)) {
    must(isObject(action) && hasOnly(action, ['request']) && isText(action.request) && action.request.length <= limits.requestChars);
  }
  must(parts.every((part) => isObject(part) && isText(part.id)));
  const byId = new Map<unknown, Json>(parts.map((part) => [part.id, part]));
  must(byId.size === parts.length && byId.has('root'));

  const fits = (value: unknown, { type, values }: Rule) => {
    switch (type) {
      case 'value': return isDrawable(value) || isBinding(value);
      case 'items': return isBinding(value);
      case 'choice': return Boolean(values?.includes(value as string));
      case 'child': return byId.has(value);
      case 'children': return Array.isArray(value) && value.every((id) => byId.has(id));
      case 'action': return typeof value === 'string' && Object.hasOwn(actions, value);
      case 'target': return typeof value === 'string' && targets.some((target) => target.test(value));
      default: return false;
    }
  };
  for (const part of parts) {
    must(typeof part.part === 'string' && Object.hasOwn(rulesOf, part.part));
    const rules = rulesOf[part.part]!;
    must(hasOnly(part, ['id', 'part', ...Object.keys(rules)]));
    for (const [name, rule] of Object.entries(rules)) {
      must(Object.hasOwn(part, name) ? fits(part[name], rule) : !rule.required);
    }
  }
  return { data, actions: actions as Record<string, { request: string }>, byId };
}

/** Expands the tree over the given source rows and stops at the catalog's limits. */
function expand({ data, actions, byId }: ReturnType<typeof checkDefinition>, sources: Sources): Drawn {
  const rows = Object.fromEntries(catalog.sources.map(({ name, fields }) => [name, {
    all: rowsOf(fields, sources[name] ?? []), blank: rowsOf(fields, [{}]),
  }]));
  let drawn = 0;

  // `item` is undefined outside a list.
  const read = (binding: Record<string, string>, item: unknown) => {
    if (binding.item !== undefined) return lookUp(item, binding.item);
    if (binding.source === undefined) return lookUp(data, binding.path!);
    const { all, blank } = rows[binding.source]!;
    // A row the source does not have now reads as empty: the definition stays valid whatever the number of rooms.
    return lookUp(all, binding.path!) ?? lookUp(blank, binding.path!.replace(/^\/(0|[1-9]\d*)(?=\/|$)/, '/0'));
  };

  const draw = (id: unknown, item: unknown, depth: number): Drawn => {
    if (++drawn > limits.maxDrawn) throw new Refusal('tooLarge');
    must(depth <= limits.maxDepth); // Also ends a cycle.
    const part = byId.get(id)!;
    const node: Drawn = { part: part.part as PartName, props: {}, children: [] };
    for (const [name, { type }] of Object.entries(rulesOf[node.part]!)) {
      const value = part[name];
      if (value === undefined) continue;
      if (type === 'children') node.children = (value as unknown[]).map((child) => draw(child, item, depth + 1));
      else if (type === 'items') {
        const items = read(value as Record<string, string>, item);
        must(Array.isArray(items));
        node.children = items.map((inner) => draw(part.child, inner, depth + 1));
      } else if (type === 'action') node.props[name] = actions[value as string]!.request;
      else if (type !== 'child') {
        const text = isBinding(value) ? read(value, item) : value;
        must(isDrawable(text));
        node.props[name] = String(text);
      }
    }
    return node;
  };
  return draw('root', undefined, 1);
}

export function bind(definition: unknown, sources: Sources): Bound {
  try {
    const checked = checkDefinition(definition);
    // First over one blank row a source, as the server checks it: a fault shows whether or not there are rooms now.
    expand(checked, Object.fromEntries(catalog.sources.map(({ name }) => [name, [{}]])));
    return { root: expand(checked, sources) };
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.reason };
    throw error;
  }
}
