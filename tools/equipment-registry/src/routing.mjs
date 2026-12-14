// The published routing view. Only verified codes appear; the proxy fragment
// in proxy/nginx/equipment-go.conf includes the generated file and nothing
// else. The map is a copy for routing — the SQLite file stays the only
// arbiter of uniqueness.
export const ROUTING_CONFIG_VERSION = 1;

/** Canonical text of the generated nginx map, deterministic for one input. */
export function renderNginxMap(entries, { generatedAt, source } = {}) {
  const lines = [
    '# equipment-routes.map — generated file, do not edit.',
    `# config version ${ROUTING_CONFIG_VERSION}`,
    `# generated at ${generatedAt ?? new Date().toISOString()}`,
    `# source ${source ?? 'equipment-registry'}`,
    '# re-included by proxy/nginx/equipment-go.conf; regenerate after every confirm/alias/retire.',
    'map $uri $equipment_go_path {',
    '    default "";',
  ];
  for (const entry of entries) {
    lines.push(`    "${entry.code}" "${entry.path}";`);
  }
  lines.push('}', '');
  return lines.join('\n');
}

/** Caddy equivalent, for an installation that does not run nginx. */
export function renderCaddyFragment(entries, { targetHost } = {}) {
  const host = targetHost || 'it.example.invalid';
  const lines = [
    '# equipment-go.caddy — generated fragment, do not edit.',
    `# config version ${ROUTING_CONFIG_VERSION}`,
    '# include inside the site block of the fixed identifier host only.',
    ...entries.map(
      (entry) =>
        `handle /${entry.code} {\n    header Cache-Control "no-store"\n    redir https://${host}${entry.path} 302\n}`,
    ),
    '',
  ];
  return lines.join('\n');
}
