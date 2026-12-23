# envspec

Validate `.env` files against a declarative schema and catch leaked secrets before they reach your repository. No runtime dependencies. Requires Node.js 20 or later.

## Quickstart

```sh
npm install --save-dev envspec

npx envspec init     # write .env.schema from .env.example
npx envspec check    # validate .env against .env.schema
npx envspec scan     # look for secrets in tracked files
```

Commit `.env.schema` next to `.env.example` and review the generated types; `init` only infers `number`, `boolean`, `url` and `string`.

## Schema syntax

One variable per line: `NAME type[?] [= default]`. Lines starting with `#` are comments.

```sh
# .env.schema
PORT          number = 3000
NODE_ENV      enum(development, production, test) = development
DATABASE_URL  url
DEBUG         boolean?
API_TOKEN     regex(^tok_[A-Za-z0-9]{24}$)
SENTRY_DSN    url?
APP_NAME      string = "my app"
```

| Type | Accepts |
| --- | --- |
| `string` | anything |
| `number` | finite numbers, e.g. `42`, `-1.5`, `1e3` |
| `boolean` | `true`/`false`, `1`/`0`, `yes`/`no`, `on`/`off` (case-insensitive) |
| `url` | anything `new URL()` accepts |
| `enum(a, b, c)` | one of the listed values |
| `regex(pattern)` | values matching the JavaScript regular expression |

- Variables are required unless marked with `?` or given a default.
- An empty value (`KEY=`) counts as unset.
- Defaults are checked against the type when the schema is parsed.
- Variables in `.env` that the schema doesn't declare are warnings, or errors with `--strict`.
- Error messages never echo the value, so `check` output is safe to keep in CI logs.

## Commands

```
envspec check [--env .env] [--schema .env.schema] [--strict] [--process-env] [--json]
envspec scan  [--example .env.example] [--json]
envspec init  [--example .env.example] [--schema .env.schema] [--force] [--json]
```

`check --process-env` lets variables from the process environment override the file, and treats a missing `.env` as empty. Use it in CI, where configuration usually comes from secrets rather than a file.

`scan` reads `.env.example` plus every file from `git ls-files`. Outside a git repository it walks the directory instead, skipping `node_modules`, `dist`, `build`, `coverage` and local env files such as `.env` and `.env.local`. Lockfiles, binary files and files over 1 MB are skipped. It reports:

- known token formats: GitHub (`ghp_`, `github_pat_`), OpenAI (`sk-`), Stripe (`sk_live_`), AWS (`AKIA`), Slack (`xox`), Google (`AIza`), PEM private keys
- high-entropy values assigned to a key, as in `KEY=...`, `key: ...` or `"key": "..."`

Add `envspec-ignore` anywhere on a line to suppress findings for it.

Exit codes: `0` no problems, `1` problems found, `2` usage error (unknown option, missing file, invalid schema).

## Sample output

```
$ envspec check
.env: 3 errors, 1 warning
  error    PORT          expected a number
  error    DATABASE_URL  required but not set
  error    NODE_ENV      expected one of: development, production, test
  warning  LEGACY_FLAG   not declared in schema

$ envspec scan
.env.example:4     github-token    ghp_x7...
deploy/aws.json:3  aws-access-key  AKIAZ7...
src/config.ts:12   high-entropy    Zq4Lm9...
3 possible secrets in 58 files

$ envspec check --env .env.ci --json
{
  "ok": false,
  "env": ".env.ci",
  "schema": ".env.schema",
  "issues": [
    {
      "key": "DATABASE_URL",
      "level": "error",
      "message": "required but not set"
    }
  ]
}
```

## CI

```yaml
# .github/workflows/env.yml
name: env
on: [push, pull_request]
jobs:
  envspec:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx envspec scan
      - run: npx envspec check --process-env
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
          API_TOKEN: ${{ secrets.API_TOKEN }}
```

`scan` fails the job when it finds anything, and `check` fails when a required variable is missing or malformed.

## Library

```ts
import { load } from 'envspec';

// Reads .env.schema and .env, lets process.env override declared keys,
// and returns coerced values. Throws if anything is invalid.
const config = load();
config.PORT; // 3000 (number)
```

Lower-level functions are exported as well: `parseSchema`, `parseDotenv`, `validate`, `scan`, `scanText` and `generateSchema`.

## License

MIT
