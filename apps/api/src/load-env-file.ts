/**
 * Loads a `.env` file into `process.env` without validating secrets
 * or exiting the process.
 *
 * Looks in the start directory first, then walks up at most six levels.
 * `override: false` keeps Docker and CI values ahead of the file.
 * A missing file is a no-op: production containers inject env directly.
 */
import { config } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function findEnvFile(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadEnvFile(start = process.cwd()): string | null {
  const envPath = findEnvFile(start);
  if (!envPath) return null;
  config({ path: envPath, override: false, quiet: true });
  return envPath;
}
