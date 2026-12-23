#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { generateSchema, parseDotenv, parseSchema, scan, SchemaError, validate, withProcessEnv } from './index.js';

const HELP = `Usage: envspec <command> [options]

Commands:
  check    Validate .env against .env.schema
  scan     Scan .env.example and tracked files for leaked secrets
  init     Generate .env.schema from .env.example

Options:
  --schema <path>    Schema file (default: .env.schema)
  --env <path>       Env file to check (default: .env)
  --example <path>   Example file (default: .env.example)
  --process-env      check: let process.env override the env file
  --strict           check: fail on variables missing from the schema
  --force            init: overwrite an existing schema
  --json             Print JSON instead of text
  -h, --help         Show this help
  -v, --version      Show version

Exit codes: 0 ok, 1 problems found, 2 usage error.
`;

const OPTIONS = {
  schema: { type: 'string', default: '.env.schema' },
  env: { type: 'string', default: '.env' },
  example: { type: 'string', default: '.env.example' },
  'process-env': { type: 'boolean', default: false },
  strict: { type: 'boolean', default: false },
  force: { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
} as const;

type Options = ReturnType<typeof parse>['values'];

class UsageError extends Error {}

function parse(args: string[]) {
  return parseArgs({ args, options: OPTIONS, allowPositionals: true });
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new UsageError(`cannot read ${path}`);
  }
}

const print = (text: string) => process.stdout.write(`${text}\n`);
const printJson = (data: unknown) => print(JSON.stringify(data, null, 2));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function check(opts: Options): number {
  let schema;
  try {
    schema = parseSchema(read(opts.schema));
  } catch (err) {
    if (err instanceof SchemaError) throw new UsageError(`${opts.schema}: ${err.message}`);
    throw err;
  }
  const fromFile = opts['process-env'] && !existsSync(opts.env) ? {} : parseDotenv(read(opts.env));
  const env = opts['process-env'] ? withProcessEnv(schema, fromFile) : fromFile;
  const { ok, issues } = validate(schema, env, { strict: opts.strict });

  if (opts.json) {
    printJson({ ok, env: opts.env, schema: opts.schema, issues });
  } else {
    const errors = issues.filter((i) => i.level === 'error').length;
    const warnings = issues.length - errors;
    const summary = ok ? `ok (${plural(schema.length, 'variable')})` : plural(errors, 'error');
    print(`${opts.env}: ${summary}${warnings ? `, ${plural(warnings, 'warning')}` : ''}`);
    const width = Math.max(...issues.map((i) => i.key.length));
    for (const i of issues) print(`  ${i.level.padEnd(7)}  ${i.key.padEnd(width)}  ${i.message}`);
  }
  return ok ? 0 : 1;
}

function runScan(opts: Options): number {
  const { files, findings } = scan('.', opts.example);
  if (opts.json) {
    printJson({ ok: findings.length === 0, files, findings });
  } else {
    const locs = findings.map((f) => `${f.file}:${f.line}`);
    const width = Math.max(...locs.map((l) => l.length));
    const ruleWidth = Math.max(...findings.map((f) => f.rule.length));
    findings.forEach((f, i) => print(`${locs[i]!.padEnd(width)}  ${f.rule.padEnd(ruleWidth)}  ${f.match}`));
    print(
      findings.length
        ? `${plural(findings.length, 'possible secret')} in ${plural(files, 'file')}`
        : `No secrets found in ${plural(files, 'file')}`,
    );
  }
  return findings.length ? 1 : 0;
}

function init(opts: Options): number {
  const schema = generateSchema(read(opts.example));
  const keys = schema.split('\n').filter((l) => l && !l.startsWith('#')).length;
  if (existsSync(opts.schema) && !opts.force) {
    const message = `${opts.schema} already exists (use --force to overwrite)`;
    if (opts.json) printJson({ ok: false, error: message });
    else process.stderr.write(`envspec: ${message}\n`);
    return 1;
  }
  writeFileSync(opts.schema, schema);
  if (opts.json) printJson({ ok: true, schema: opts.schema, variables: keys });
  else print(`Wrote ${opts.schema} (${plural(keys, 'variable')} from ${opts.example})`);
  return 0;
}

function main(args: string[]): number {
  try {
    const { values: opts, positionals } = parse(args);
    if (opts.help) {
      print(HELP.trimEnd());
      return 0;
    }
    if (opts.version) {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
      print(pkg.version);
      return 0;
    }
    const [command, ...extra] = positionals;
    if (extra.length) throw new UsageError(`unexpected argument "${extra[0]}"`);
    switch (command) {
      case 'check':
        return check(opts);
      case 'scan':
        return runScan(opts);
      case 'init':
        return init(opts);
      case undefined:
        throw new UsageError('missing command');
      default:
        throw new UsageError(`unknown command "${command}"`);
    }
  } catch (err) {
    const isUsage = err instanceof UsageError || (err as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    if (!isUsage) throw err;
    process.stderr.write(`envspec: ${(err as Error).message}\nRun "envspec --help" for usage.\n`);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
