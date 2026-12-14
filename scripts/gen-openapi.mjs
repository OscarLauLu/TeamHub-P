// Genera docs/openapi.yaml (OpenAPI 3.1) a partir de las rutas declaradas en cada microservicio.
import fs from 'node:fs';
const SERVICES = { auth: 'Identidad y SSO', user: 'Usuarios, equipos y roles', productivity: 'Productividad', finance: 'Finanzas', document: 'Boletas y archivos', analytics: 'Dashboards, búsqueda y exportaciones', notification: 'Notificaciones' };
const PUBLIC = /^\/api\/v1\/auth\/(login|refresh|logout|mfa\/challenge|password\/(forgot|reset|policy-check)|providers|sso|invitations|\.well-known)|^\/api\/v1\/files\/(upload|download)\//;
const paths = {};
for (const [svc, tag] of Object.entries(SERVICES)) {
  const src = fs.readFileSync(`services/${svc}/index.js`, 'utf8');
  const re = /app\.(get|post|put|patch|delete)\(\s*[`'"](\/api\/v1\/[^`'"]+)[`'"]/g;
  let m;
  while ((m = re.exec(src))) {
    const p = m[2].replace(/\$\{action\}|\$\{decision\}|\$\{path\}/g, '{accion}').replace(/:([a-zA-Z]+)\??/g, '{$1}');
    const method = m[1];
    const params = [...p.matchAll(/\{([a-zA-Z]+)\}/g)].map((x) => ({ name: x[1], in: 'path', required: true, schema: { type: 'string' } }));
    paths[p] ||= {};
    paths[p][method] = { tags: [tag], summary: `${method.toUpperCase()} ${p.replace('/api/v1', '')}`, ...(params.length ? { parameters: params } : {}), ...(PUBLIC.test(p) ? { security: [] } : {}),
      responses: { 200: { description: 'OK' }, 401: { $ref: '#/components/responses/Problem' }, 403: { $ref: '#/components/responses/Problem' }, 422: { $ref: '#/components/responses/Problem' } } };
  }
}
const doc = {
  openapi: '3.1.0',
  info: { title: 'TeamHub API', version: '1.0.0', description: 'API REST de TeamHub expuesta por el API Gateway. Errores en formato RFC 7807 (application/problem+json).' },
  servers: [{ url: '/', description: 'API Gateway' }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT (RS256, 15 min)' } },
    responses: { Problem: { description: 'Error RFC 7807', content: { 'application/problem+json': { schema: { type: 'object', properties: { type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' }, code: { type: 'string' }, field: { type: 'string' }, correlationId: { type: 'string' } } } } } } },
  },
  paths,
};
const toYaml = (o, ind = 0) => {
  const pad = '  '.repeat(ind);
  if (Array.isArray(o)) return o.length ? o.map((v) => (typeof v === 'object' && v !== null ? `${pad}-\n${toYaml(v, ind + 1)}` : `${pad}- ${JSON.stringify(v)}`)).join('\n') : `${pad}[]`;
  return Object.entries(o).map(([k, v]) => {
    const key = /^[a-zA-Z0-9_$]+$/.test(k) ? k : JSON.stringify(k);
    if (v !== null && typeof v === 'object') { const inner = toYaml(v, ind + 1); return Array.isArray(v) && !v.length ? `${pad}${key}: []` : !Array.isArray(v) && !Object.keys(v).length ? `${pad}${key}: {}` : `${pad}${key}:\n${inner}`; }
    return `${pad}${key}: ${JSON.stringify(v)}`;
  }).join('\n');
};
fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync('docs/openapi.yaml', toYaml(doc) + '\n');
console.log(`docs/openapi.yaml generado con ${Object.keys(paths).length} rutas.`);
