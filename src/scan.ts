import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, normalize } from 'node:path';

export interface Finding {
  file: string;
  line: number;
  rule: string;
  match: string;
}

export interface ScanResult {
  files: number;
  findings: Finding[];
}

const RULES: [rule: string, pattern: RegExp][] = [
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ['github-pat', /\bgithub_pat_[A-Za-z0-9_]{22,}/],
  ['stripe-live-key', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['openai-key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack-token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['private-key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
];

// A long token assigned to something: `KEY=...`, `key: ...`, `"key": "..."`.
const ASSIGNMENT = /[\w.-]+["']?\s*[:=]\s*["'`]?([\w+/=-]{20,})/g;
const IGNORE = 'envspec-ignore';
const LOCKFILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage']);
const MAX_BYTES = 1024 * 1024;

export function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

const looksRandom = (s: string) => /\d/.test(s) && /[a-z]/i.test(s) && entropy(s) >= 4;
const redact = (s: string, rule: string) => (rule === 'private-key' ? s : `${s.slice(0, 6)}...`);

/** Scan text for known token formats and high-entropy assigned values. */
export function scanText(text: string, file = '<input>'): Finding[] {
  const findings: Finding[] = [];
  text.split(/\r?\n/).forEach((content, i) => {
    if (content.includes(IGNORE)) return;
    const line = i + 1;
    const before = findings.length;
    for (const [rule, pattern] of RULES) {
      const m = pattern.exec(content);
      if (m) findings.push({ file, line, rule, match: redact(m[0], rule) });
    }
    if (findings.length > before) return;
    for (const m of content.matchAll(ASSIGNMENT)) {
      const token = m[1]!;
      if (looksRandom(token)) findings.push({ file, line, rule: 'high-entropy', match: redact(token, '') });
    }
  });
  return findings;
}

/** Files tracked by git, or a directory walk when git is unavailable. */
export function listFiles(dir: string): string[] {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter(Boolean);
  } catch {
    return walk(dir, '');
  }
}

// Local env files are normally gitignored; mirror that when walking.
const isLocalEnv = (name: string) =>
  /^\.env(\.|$)/.test(name) && !/^\.env\.(example|sample|template|schema)$/.test(name);

function walk(root: string, rel: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) files.push(...walk(root, path));
    } else if (entry.isFile() && !isLocalEnv(entry.name)) {
      files.push(path);
    }
  }
  return files;
}

export function scan(dir = '.', example = '.env.example'): ScanResult {
  const files = new Set(listFiles(dir));
  if (existsSync(join(dir, example))) files.add(normalize(example));
  const findings: Finding[] = [];
  let count = 0;
  for (const file of [...files].sort()) {
    if (LOCKFILES.test(file)) continue;
    let buf: Buffer;
    try {
      const path = join(dir, file);
      if (statSync(path).size > MAX_BYTES) continue;
      buf = readFileSync(path);
    } catch {
      continue; // deleted but still tracked, or unreadable
    }
    if (buf.includes(0)) continue;
    count++;
    findings.push(...scanText(buf.toString('utf8'), file));
  }
  return { files: count, findings };
}
