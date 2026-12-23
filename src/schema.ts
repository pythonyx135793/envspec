export type VarType = 'string' | 'number' | 'boolean' | 'url' | 'enum' | 'regex';
export type Value = string | number | boolean;

export interface SchemaEntry {
  key: string;
  type: VarType;
  required: boolean;
  default?: string;
  options?: string[];
  pattern?: RegExp;
  line: number;
}

export interface Issue {
  key: string;
  level: 'error' | 'warning';
  message: string;
}

export interface Result {
  ok: boolean;
  values: Record<string, Value>;
  issues: Issue[];
}

export class SchemaError extends Error {
  constructor(message: string, readonly line: number) {
    super(`line ${line}: ${message}`);
    this.name = 'SchemaError';
  }
}

const TYPES = new Set(['string', 'number', 'boolean', 'url', 'enum', 'regex']);
const HEAD = /^([A-Za-z_][A-Za-z0-9_]*)\s+([a-z]+)(.*)$/;
const TAIL = /^(\?)?\s*(?:=\s*(.*?))?\s*$/;
const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off']);

/**
 * Parse a schema. One variable per line: `NAME type[?] [= default]`.
 * `?` marks the variable optional; enum and regex take an argument: `enum(a, b)`, `regex(^x+$)`.
 */
export function parseSchema(text: string): SchemaEntry[] {
  const entries: SchemaEntry[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const entry = parseLine(line, i + 1);
    if (seen.has(entry.key)) throw new SchemaError(`duplicate variable ${entry.key}`, i + 1);
    seen.add(entry.key);
    entries.push(entry);
  });
  return entries;
}

function parseLine(text: string, line: number): SchemaEntry {
  const head = HEAD.exec(text);
  if (!head) throw new SchemaError(`expected "NAME type", got "${text}"`, line);
  const key = head[1]!;
  const type = head[2]!;
  let rest = head[3]!;
  if (!TYPES.has(type)) throw new SchemaError(`unknown type "${type}"`, line);
  const entry: SchemaEntry = { key, type: type as VarType, required: true, line };

  if (type === 'enum' || type === 'regex') {
    if (!rest.startsWith('(')) throw new SchemaError(`${type} needs an argument, e.g. ${type}(...)`, line);
    // The argument may itself contain ")", so close at the first one that leaves a valid tail.
    let close = rest.indexOf(')');
    while (close !== -1 && !TAIL.test(rest.slice(close + 1))) close = rest.indexOf(')', close + 1);
    if (close === -1) throw new SchemaError(`unterminated ${type}(`, line);
    const arg = rest.slice(1, close);
    rest = rest.slice(close + 1);
    if (type === 'enum') {
      entry.options = arg.split(',').map((s) => s.trim()).filter(Boolean);
      if (!entry.options.length) throw new SchemaError('enum needs at least one value', line);
    } else {
      try {
        entry.pattern = new RegExp(arg);
      } catch {
        throw new SchemaError(`invalid regex /${arg}/`, line);
      }
    }
  }

  const tail = TAIL.exec(rest);
  if (!tail) throw new SchemaError(`unexpected "${rest.trim()}"`, line);
  if (tail[2] !== undefined) {
    const value = unquote(tail[2]);
    const result = coerce(entry, value);
    if (!result.ok) throw new SchemaError(`default for ${key} is invalid: ${result.message}`, line);
    entry.default = value;
  }
  entry.required = !tail[1] && entry.default === undefined;
  return entry;
}

function unquote(s: string): string {
  return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s;
}

type Coerced = { ok: true; value: Value } | { ok: false; message: string };

function coerce(entry: SchemaEntry, raw: string): Coerced {
  const ok = (value: Value): Coerced => ({ ok: true, value });
  const fail = (message: string): Coerced => ({ ok: false, message });
  switch (entry.type) {
    case 'number': {
      const n = Number(raw);
      return raw.trim() && Number.isFinite(n) ? ok(n) : fail('expected a number');
    }
    case 'boolean': {
      const v = raw.toLowerCase();
      if (TRUE.has(v)) return ok(true);
      if (FALSE.has(v)) return ok(false);
      return fail('expected a boolean (true/false, 1/0, yes/no, on/off)');
    }
    case 'url':
      return URL.canParse(raw) ? ok(raw) : fail('expected a URL');
    case 'enum':
      return entry.options!.includes(raw) ? ok(raw) : fail(`expected one of: ${entry.options!.join(', ')}`);
    case 'regex':
      return entry.pattern!.test(raw) ? ok(raw) : fail(`does not match /${entry.pattern!.source}/`);
    case 'string':
      return ok(raw);
  }
}

/**
 * Validate env values against a schema. Empty values count as unset.
 * Error messages never include the offending value, so output is safe for CI logs.
 */
export function validate(
  schema: SchemaEntry[],
  env: Record<string, string | undefined>,
  { strict = false } = {},
): Result {
  const values: Record<string, Value> = {};
  const issues: Issue[] = [];
  for (const entry of schema) {
    const raw = env[entry.key];
    const input = raw === undefined || raw === '' ? entry.default : raw;
    if (input === undefined) {
      if (entry.required) issues.push({ key: entry.key, level: 'error', message: 'required but not set' });
      continue;
    }
    const result = coerce(entry, input);
    if (result.ok) values[entry.key] = result.value;
    else issues.push({ key: entry.key, level: 'error', message: result.message });
  }
  const known = new Set(schema.map((e) => e.key));
  for (const key of Object.keys(env)) {
    if (!known.has(key)) {
      issues.push({ key, level: strict ? 'error' : 'warning', message: 'not declared in schema' });
    }
  }
  return { ok: !issues.some((i) => i.level === 'error'), values, issues };
}
