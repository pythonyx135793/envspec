import { existsSync, readFileSync } from 'node:fs';
import { parseDotenv } from './dotenv.js';
import { parseSchema, validate, type SchemaEntry, type Value } from './schema.js';

export { parseDotenv } from './dotenv.js';
export { parseSchema, validate, SchemaError } from './schema.js';
export type { Issue, Result, SchemaEntry, Value, VarType } from './schema.js';
export { scan, scanText, listFiles, entropy } from './scan.js';
export type { Finding, ScanResult } from './scan.js';
export { generateSchema } from './init.js';

export interface LoadOptions {
  schema?: string;
  env?: string;
  strict?: boolean;
}

/** Overlay process.env onto env for every key the schema declares. */
export function withProcessEnv(schema: SchemaEntry[], env: Record<string, string>): Record<string, string> {
  const merged = { ...env };
  for (const { key } of schema) {
    const value = process.env[key];
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/**
 * Read the schema and .env (if present), let process.env override declared keys,
 * and return coerced values. Throws if validation fails.
 */
export function load(options: LoadOptions = {}): Record<string, Value> {
  const schema = parseSchema(readFileSync(options.schema ?? '.env.schema', 'utf8'));
  const envPath = options.env ?? '.env';
  const file = existsSync(envPath) ? parseDotenv(readFileSync(envPath, 'utf8')) : {};
  const result = validate(schema, withProcessEnv(schema, file), { strict: options.strict ?? false });
  if (!result.ok) {
    const lines = result.issues.filter((i) => i.level === 'error').map((i) => `  ${i.key}: ${i.message}`);
    throw new Error(`invalid environment:\n${lines.join('\n')}`);
  }
  return result.values;
}
