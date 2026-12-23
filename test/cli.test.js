import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'envspec-cli-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

function run(dir, args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const SCHEMA = 'PORT number = 3000\nDATABASE_URL url\nNODE_ENV enum(development, production) = development\n';

test('check passes on a valid .env', () => {
  const dir = project({ '.env.schema': SCHEMA, '.env': 'DATABASE_URL=postgres://localhost/app\n' });
  const r = run(dir, ['check']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, '.env: ok (3 variables)\n');
});

test('check reports problems with exit code 1', () => {
  const dir = project({ '.env.schema': SCHEMA, '.env': 'PORT=http\nNODE_ENV=staging\nEXTRA=1\n' });
  const r = run(dir, ['check']);
  assert.equal(r.code, 1);
  assert.equal(
    r.stdout,
    [
      '.env: 3 errors, 1 warning',
      '  error    PORT          expected a number',
      '  error    DATABASE_URL  required but not set',
      '  error    NODE_ENV      expected one of: development, production',
      '  warning  EXTRA         not declared in schema',
      '',
    ].join('\n'),
  );
});

test('check --strict turns undeclared variables into errors', () => {
  const dir = project({ '.env.schema': 'A string\n', '.env': 'A=1\nB=2\n' });
  assert.equal(run(dir, ['check']).code, 0);
  assert.equal(run(dir, ['check', '--strict']).code, 1);
});

test('check --json', () => {
  const dir = project({ '.env.schema': SCHEMA, 'prod.env': 'PORT=x\n' });
  const r = run(dir, ['check', '--env', 'prod.env', '--json']);
  assert.equal(r.code, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.equal(out.env, 'prod.env');
  assert.deepEqual(out.issues.map((i) => i.key), ['PORT', 'DATABASE_URL']);
});

test('check --process-env works without a .env file', () => {
  const dir = project({ '.env.schema': SCHEMA });
  assert.equal(run(dir, ['check']).code, 2);
  assert.equal(run(dir, ['check', '--process-env']).code, 1);
  const r = run(dir, ['check', '--process-env'], { DATABASE_URL: 'https://db.example.com' });
  assert.equal(r.code, 0, r.stdout);
});

test('check exits 2 on missing or invalid schema', () => {
  const missing = run(project({ '.env': 'A=1\n' }), ['check']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /cannot read \.env\.schema/);
  const invalid = run(project({ '.env': 'A=1\n', '.env.schema': 'A\n' }), ['check']);
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr, /\.env\.schema: line 1: expected "NAME type"/);
});

test('scan finds secrets and exits 1', () => {
  const dir = project({
    '.env.example': 'API_KEY=\n',
    'config.yml': `aws_key: ${'AKIA' + 'Z7Q2'.repeat(4)}\n`,
  });
  const r = run(dir, ['scan']);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, 'config.yml:1  aws-access-key  AKIAZ7...\n1 possible secret in 2 files\n');

  const json = JSON.parse(run(dir, ['scan', '--json']).stdout);
  assert.equal(json.ok, false);
  assert.deepEqual(json.findings, [{ file: 'config.yml', line: 1, rule: 'aws-access-key', match: 'AKIAZ7...' }]);
});

test('scan exits 0 on a clean project', () => {
  const r = run(project({ '.env.example': 'API_KEY=changeme\n', 'index.js': 'console.log(1)\n' }), ['scan']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'No secrets found in 2 files\n');
});

test('init writes a schema and refuses to overwrite without --force', () => {
  const dir = project({ '.env.example': 'PORT=3000\nSECRET=\n' });
  const r = run(dir, ['init']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'Wrote .env.schema (2 variables from .env.example)\n');
  assert.match(readFileSync(join(dir, '.env.schema'), 'utf8'), /^PORT {4}number = 3000\nSECRET {2}string$/m);

  const again = run(dir, ['init']);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists/);
  assert.equal(run(dir, ['init', '--force', '--json']).code, 0);

  writeFileSync(join(dir, '.env'), 'PORT=1\nSECRET=x\n');
  assert.equal(run(dir, ['check']).code, 0);
});

test('init exits 2 without an example file', () => {
  assert.equal(run(project({}), ['init']).code, 2);
});

test('usage errors exit 2', () => {
  const dir = project({});
  for (const args of [[], ['deploy'], ['check', 'extra'], ['check', '--bogus']]) {
    const r = run(dir, args);
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.stderr, /envspec --help/);
  }
});

test('--help and --version', () => {
  const dir = project({});
  const help = run(dir, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: envspec <command>/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run(dir, ['-v']).stdout.trim(), pkg.version);
});
