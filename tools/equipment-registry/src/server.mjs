// Internal HTTP API of the equipment registry. Every endpoint except
// /healthz needs the registry token: this service is reachable only from the
// web tier and the operator's tooling, never from the internet.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { RegistryError } from './service.mjs';
import { renderNginxMap } from './routing.mjs';

const MAX_BODY_BYTES = 8 * 1024 * 1024;
// Route -> the only method it accepts. Anything else is a 404/405 without
// reaching the registry.
const METHODS = {
  reserve: 'POST',
  confirm: 'POST',
  alias: 'POST',
  retire: 'POST',
  resolve: 'GET',
  status: 'GET',
  export: 'GET',
  import: 'POST',
  routing: 'GET',
  'routing/nginx-map': 'GET',
};

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function text(res, status, body) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function tokenMatches(expected, provided) {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new RegistryError('body_too_large', 'Request body is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new RegistryError('invalid_json', 'Body must be a JSON object.', 400));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new RegistryError('invalid_json', 'Body must be valid JSON.', 400));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {object} options
 * @param {import('./service.mjs').EquipmentRegistry} options.registry
 * @param {string} options.token  shared secret; empty disables the token check (tests only)
 * @param {(line: string) => void} [options.log]
 */
export function createRegistryServer({ registry, token, log = () => {} }) {
  const server = createServer(async (req, res) => {
    const started = Date.now();
    let route = 'unknown';
    let status = 500;
    try {
      const url = new URL(req.url ?? '/', 'http://registry.invalid');
      route = url.pathname.replace(/^\/v1\//, '').replace(/^\/+/, '');
      if (url.pathname === '/healthz') {
        status = 200;
        return json(res, 200, { ok: true });
      }
      if (!token) {
        status = 503;
        return json(res, status, { error: 'not_configured' });
      }
      const header = req.headers.authorization ?? '';
      const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
      const provided = bearer || String(req.headers['x-registry-token'] ?? '');
      if (!tokenMatches(token, provided)) {
        status = 401;
        return json(res, status, { error: 'unauthorized' });
      }
      const body = req.method === 'POST' ? await readBody(req) : {};

      switch (`${req.method} ${route}`) {
        case 'POST reserve':
          status = 201;
          return json(res, status, registry.reserve(body));
        case 'POST confirm':
          status = 200;
          return json(res, status, registry.confirm(body));
        case 'POST alias':
          status = 200;
          return json(res, status, registry.alias(body));
        case 'POST retire':
          status = 200;
          return json(res, status, registry.retire(body));
        case 'GET by-target':
          status = 200;
          return json(res, status, registry.byTarget({
            companyId: url.searchParams.get('companyId') ?? '',
            assetId: url.searchParams.get('assetId') ?? '',
          }));
        case 'GET status':
          status = 200;
          return json(res, status, registry.status({
            code: url.searchParams.get('code') ?? '',
            companyId: url.searchParams.get('companyId') ?? '',
            assetId: url.searchParams.get('assetId') ?? '',
          }));
        case 'GET resolve':
          status = 200;
          return json(res, status, registry.resolve({ code: url.searchParams.get('code') ?? '' }));
        case 'GET export':
          status = 200;
          return json(res, status, registry.exportSnapshot());
        case 'POST import': {
          status = 200;
          return json(
            res,
            status,
            registry.importSnapshot(body.snapshot, {
              mode: body.mode ?? 'replace',
              allowEmpty: body.allowEmpty === true,
            }),
          );
        }
        case 'GET routing':
          status = 200;
          return json(res, status, {
            entries: registry.routingEntries(),
            generatedAt: new Date().toISOString(),
          });
        case 'GET routing/nginx-map': {
          const body = renderNginxMap(registry.routingEntries(), { source: 'equipment-registry' });
          status = 200;
          return text(res, status, body);
        }
        default: {
          const allowed = METHODS[route];
          if (!allowed) {
            status = 404;
            return json(res, status, { error: 'not_found' });
          }
          status = 405;
          return json(res, status, { error: 'method_not_allowed' });
        }
      }
    } catch (error) {
      if (error instanceof RegistryError) {
        status = error.status;
        return json(res, status, { error: error.code });
      }
      status = 500;
      return json(res, status, { error: 'internal_error' });
    } finally {
      // Only the route name and outcome: codes and targets never enter the log.
      log(`${req.method} ${route || '/'} ${status} ${Date.now() - started}ms`);
    }
  });
  return server;
}
