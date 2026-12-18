import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile } from './load-env-file';

describe('loadEnvFile', () => {
  const keys = ['WS_2AH4_FILE_NEW', 'WS_2AH4_FILE_KEEP'] as const;

  afterEach(() => {
    for (const key of keys) delete process.env[key];
  });

  it('loads a dotenv file without overriding existing values or exiting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-2ah4-env-'));
    try {
      writeFileSync(join(dir, '.env'), 'WS_2AH4_FILE_NEW=from-file\nWS_2AH4_FILE_KEEP=from-file\n', { mode: 0o600 });
      process.env.WS_2AH4_FILE_KEEP = 'preset';
      expect(loadEnvFile(dir)).toBe(join(dir, '.env'));
      expect(process.env.WS_2AH4_FILE_NEW).toBe('from-file');
      expect(process.env.WS_2AH4_FILE_KEEP).toBe('preset');
      const empty = mkdtempSync(join(tmpdir(), 'ws-2ah4-env-empty-'));
      try {
        expect(loadEnvFile(empty)).toBeNull();
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stays a file loader: no loadEnv, Redis, or process.exit', () => {
    const source = readFileSync(join(__dirname, 'load-env-file.ts'), 'utf8');
    const caller = readFileSync(join(__dirname, 'load-env.ts'), 'utf8');
    expect(source).toContain('override: false');
    expect(source).toContain('quiet: true');
    expect(source).not.toMatch(/loadEnv\s*\(/);
    expect(source).not.toMatch(/process\.exit/);
    expect(source).not.toMatch(/ioredis/);
    expect(caller).toContain('loadEnvFile');
    expect(caller).toContain('loadEnv(');
  });
});
