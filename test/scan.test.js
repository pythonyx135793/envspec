import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { entropy, scan, scanText } from '../dist/index.js';

// Built at runtime so this file never contains a literal token.
const fake = {
  'github-token': 'ghp_' + 'A1b2'.repeat(9),
  'github-pat': 'github_pat_' + 'Ab3_'.repeat(8),
  'stripe-live-key': 'sk_' + 'live_' + 'x9Y8'.repeat(6),
  'openai-key': 'sk-' + 'proj-' + 'Qw3r'.repeat(6),
  'aws-access-key': 'AKIA' + 'Z7Q2'.repeat(4),
  'slack-token': 'xox' + 'b-1234-' + 'abcd'.repeat(4),
  'google-api-key': 'AIza' + 'Sy0-'.repeat(8) + 'abc',
  'private-key': '-----BEGIN ' + 'RSA PRIVATE KEY-----',
};
const random = 'Zx8Qp2Lm9Vt4Rk7Ws1Yb6Nc3'; // envspec-ignore

test('detects every known token format', () => {
  for (const [rule, token] of Object.entries(fake)) {
    const findings = scanText(`value = ${token}`, 'f.txt');
    assert.equal(findings.length, 1, rule);
    assert.equal(findings[0].rule, rule);
    assert.equal(findings[0].line, 1);
  }
});

test('redacts matches except private key headers', () => {
  assert.equal(scanText(fake['github-token'])[0].match, 'ghp_A1...');
  assert.equal(scanText(fake['private-key'])[0].match, '-----BEGIN RSA PRIVATE KEY-----'); // envspec-ignore
});

test('flags high-entropy assigned values', () => {
  for (const line of [`API_SECRET=${random}`, `secret: "${random}"`, `{"token": "${random}"}`]) {
    const findings = scanText(line);
    assert.deepEqual(findings.map((f) => f.rule), ['high-entropy'], line);
  }
});

test('ignores placeholders, plain words and suppressed lines', () => {
  const text = [
    'API_KEY=changeme',
    'API_KEY=your-api-key-goes-here-please',
    'DATABASE_URL=postgres://user:pass@localhost:5432/app',
    'name: some_really_long_identifier_name',
    'sha: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1111',
    `TOKEN=${random} # envspec-ignore`,
    `the token is ${random}`,
  ].join('\n');
  assert.deepEqual(scanText(text), []);
});

test('entropy is zero for uniform strings and grows with variety', () => {
  assert.equal(entropy('aaaa'), 0);
  assert.equal(entropy('abcd'), 2);
  assert.ok(entropy(random) > 4);
});

test('scan walks a directory, skipping local env files, vendored dirs, lockfiles and binaries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'envspec-scan-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, '.env.example'), `GITHUB_TOKEN=${fake['github-token']}\n`);
  writeFileSync(join(dir, '.env'), `GITHUB_TOKEN=${fake['github-token']}\n`);
  writeFileSync(join(dir, 'src', 'config.js'), `export const a = 1;\nconst key = "${random}";\n`);
  writeFileSync(join(dir, 'node_modules', 'x.js'), `key = "${random}"`);
  writeFileSync(join(dir, 'package-lock.json'), `"integrity": "${random}"`);
  writeFileSync(join(dir, 'image.bin'), Buffer.from([0, 1, 2, ...Buffer.from(fake['aws-access-key'])]));

  const result = scan(dir);
  assert.equal(result.files, 2);
  assert.deepEqual(
    result.findings.map((f) => [f.file, f.line, f.rule]),
    [
      ['.env.example', 1, 'github-token'],
      ['src/config.js', 2, 'high-entropy'],
    ],
  );
});
