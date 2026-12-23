import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSchema, parseDotenv, parseSchema, SchemaError, validate } from '../dist/index.js';

test('parses types, optional markers and defaults', () => {
  const schema = parseSchema(`
# comment
PORT        number = 3000
DEBUG       boolean?
NODE_ENV    enum(development, production, test) = development
TOKEN       regex(^tok_(a|b)+$)
SITE        url
NAME        string = "hello world"
`);
  assert.deepEqual(
    schema.map((e) => [e.key, e.type, e.required, e.default]),
    [
      ['PORT', 'number', false, '3000'],
      ['DEBUG', 'boolean', false, undefined],
      ['NODE_ENV', 'enum', false, 'development'],
      ['TOKEN', 'regex', true, undefined],
      ['SITE', 'url', true, undefined],
      ['NAME', 'string', false, 'hello world'],
    ],
  );
  assert.deepEqual(schema[2].options, ['development', 'production', 'test']);
  assert.equal(schema[3].pattern.source, '^tok_(a|b)+$');
  assert.equal(schema[1].line, 4);
});

test('regex argument may contain parens and the default may too', () => {
  const [entry] = parseSchema('ID regex(^(x)+$)? = xx');
  assert.equal(entry.pattern.source, '^(x)+$');
  assert.equal(entry.default, 'xx');
  assert.equal(entry.required, false);
});

test('rejects malformed schemas with line numbers', () => {
  const cases = [
    ['PORT', /expected "NAME type"/],
    ['PORT int', /unknown type "int"/],
    ['MODE enum', /enum needs an argument/],
    ['MODE enum( , )', /at least one value/],
    ['ID regex([)', /invalid regex/],
    ['PORT number = abc', /default for PORT is invalid/],
    ['PORT number extra', /unexpected "extra"/],
    ['A string\nA number', /line 2: duplicate variable A/],
  ];
  for (const [text, message] of cases) {
    assert.throws(() => parseSchema(text), (err) => err instanceof SchemaError && message.test(err.message), text);
  }
});

test('validate coerces values and applies defaults', () => {
  const schema = parseSchema('PORT number = 3000\nDEBUG boolean\nMODE enum(a, b)\nSITE url\nNOTE string?');
  const result = validate(schema, { DEBUG: 'Yes', MODE: 'b', SITE: 'https://example.com', PORT: '' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.values, { PORT: 3000, DEBUG: true, MODE: 'b', SITE: 'https://example.com' });
  assert.deepEqual(result.issues, []);
});

test('validate reports errors without leaking values', () => {
  const schema = parseSchema('PORT number\nDEBUG boolean\nMODE enum(a, b)\nSITE url\nKEY regex(^k_)\nNEED string');
  const env = { PORT: '80x', DEBUG: 'maybe', MODE: 'c', SITE: 'not a url', KEY: 'secret-value' };
  const result = validate(schema, env);
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.issues.map((i) => [i.key, i.message]),
    [
      ['PORT', 'expected a number'],
      ['DEBUG', 'expected a boolean (true/false, 1/0, yes/no, on/off)'],
      ['MODE', 'expected one of: a, b'],
      ['SITE', 'expected a URL'],
      ['KEY', 'does not match /^k_/'],
      ['NEED', 'required but not set'],
    ],
  );
  assert.ok(!JSON.stringify(result.issues).includes('secret-value'));
});

test('undeclared variables warn, or fail in strict mode', () => {
  const schema = parseSchema('A string');
  assert.deepEqual(validate(schema, { A: 'x', B: 'y' }).issues, [
    { key: 'B', level: 'warning', message: 'not declared in schema' },
  ]);
  assert.equal(validate(schema, { A: 'x', B: 'y' }).ok, true);
  assert.equal(validate(schema, { A: 'x', B: 'y' }, { strict: true }).ok, false);
});

test('parseDotenv handles quotes, comments and export', () => {
  const env = parseDotenv(
    [
      '# comment',
      'export A=1',
      'B = two # trailing',
      'C="line\\nbreak # kept"',
      "D='single $raw'",
      'E=',
      'F=a#b',
      'not a line',
    ].join('\r\n'),
  );
  assert.deepEqual(env, { A: '1', B: 'two', C: 'line\nbreak # kept', D: 'single $raw', E: '', F: 'a#b' });
});

test('generateSchema infers types and round-trips through parseSchema', () => {
  const out = generateSchema('PORT=8080\nDEBUG=TRUE\nDATABASE_URL=postgres://localhost/db\nSECRET=\nMODE=dev\n');
  assert.match(out, /^PORT {10}number = 8080$/m);
  assert.match(out, /^DEBUG {9}boolean = true$/m);
  assert.match(out, /^DATABASE_URL {2}url$/m);
  assert.match(out, /^SECRET {8}string$/m);
  const schema = parseSchema(out);
  assert.deepEqual(schema.map((e) => e.key), ['PORT', 'DEBUG', 'DATABASE_URL', 'SECRET', 'MODE']);
});
