import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import matter from 'gray-matter';
import MiniSearch from 'minisearch';
import ts from 'typescript';
import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import * as constants from '../../../packages/types/dist/index.js';
const root = resolve(import.meta.dirname, '../../..'),
  content = resolve(root, 'docs-content');
const readText = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const walk = (dir, filter) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(resolve(dir, e.name), filter)
      : filter(e.name)
        ? [resolve(dir, e.name)]
        : [],
  );
export const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
const sections = [
  'Getting started',
  'Database',
  'Data API',
  'Realtime',
  'Storage',
  'SDK',
  'Organizations and access',
  'Guides',
  'Reference',
  'Coming soon',
];
const pages = walk(content, (n) => n.endsWith('.mdx'))
  .map((file) => {
    const raw = readText(file),
      { data, content: body } = matter(raw);
    for (const key of ['title', 'description', 'order', 'section'])
      if (data[key] === undefined) throw new Error(`${relative(root, file)} missing ${key}`);
    if (
      typeof data.title !== 'string' ||
      typeof data.description !== 'string' ||
      typeof data.order !== 'number' ||
      !sections.includes(data.section)
    )
      throw new Error(`Invalid frontmatter: ${file}`);
    const slug = relative(content, file)
      .replaceAll('\\', '/')
      .replace(/\.mdx$/, '')
      .replace(/^index$/, '');
    const url = '/docs' + (slug ? '/' + slug : '');
    const ast = createProcessor({ remarkPlugins: [remarkGfm] }).parse(body);
    const nodes = [];
    const visit = (node) => {
      nodes.push(node);
      for (const child of node.children ?? []) visit(child);
    };
    visit(ast);
    const plain = (node) =>
      node.type === 'code'
        ? node.value
        : (node.value ?? (node.children ?? []).map(plain).join(' '));
    const proseText = (node) =>
      node.type === 'code'
        ? ''
        : node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression'
          ? ''
          : (node.value ?? (node.children ?? []).map(proseText).join(' '));
    const counts = new Map();
    const headings = nodes
      .filter((n) => n.type === 'heading' && [2, 3].includes(n.depth))
      .map((n) => {
        const headingText = (node) => node.value ?? (node.children ?? []).map(headingText).join('');
        const text = headingText(n).trim(),
          base = slugify(text),
          count = counts.get(base) ?? 0;
        counts.set(base, count + 1);
        return { id: base + (count ? `-${count}` : ''), text };
      });
    const text = plain(ast).replace(/\s+/g, ' ').trim();
    const prose = proseText(ast);
    const wordCount = (prose.match(/[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*/gu) ?? []).length;
    const definitions = new Map(
      nodes.filter((n) => n.type === 'definition').map((n) => [n.identifier, n.url]),
    );
    const links = nodes
      .flatMap((n) =>
        n.type === 'link'
          ? [n.url]
          : n.type === 'linkReference'
            ? [definitions.get(n.identifier)]
            : n.type === 'mdxJsxFlowElement' || n.type === 'mdxJsxTextElement'
              ? (n.attributes ?? [])
                  .filter((a) => a.name === 'href' && typeof a.value === 'string')
                  .map((a) => a.value)
              : [],
      )
      .filter(Boolean);
    const samples = nodes
      .filter((n) => n.type === 'code')
      .map((n) => {
        const meta = n.meta ?? '',
          id = /\bverify=([\w-]+)/.exec(meta)?.[1],
          illustrative = /\billustrative\b/.test(meta);
        if (!id && !illustrative) throw new Error(`Untagged code fence in ${slug}`);
        return {
          language: n.lang ?? 'text',
          id: id ?? null,
          illustrative,
          code: n.value.trimEnd(),
        };
      });
    if (/\bTODO\b|\bTBD\b/.test(prose) || /lorem ipsum|placeholder text/i.test(prose))
      throw new Error(`Unfinished prose in ${slug}`);
    if (/\/p\/[a-z0-9]{20}\b|eyJhbGciOi[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(raw))
      throw new Error(`Real-looking ref/token in ${slug}`);
    return {
      slug,
      url,
      title: data.title,
      description: data.description,
      section: data.section,
      order: data.order,
      headings,
      text,
      wordCount,
      samples,
      links,
      file: relative(root, file).replaceAll('\\', '/'),
      body,
    };
  })
  .sort(
    (a, b) =>
      sections.indexOf(a.section) - sections.indexOf(b.section) ||
      a.order - b.order ||
      a.slug.localeCompare(b.slug),
  );
const seenIds = new Set();
for (const p of pages)
  for (const s of p.samples)
    if (s.id) {
      if (seenIds.has(s.id)) throw new Error(`Duplicate sample ${s.id}`);
      seenIds.add(s.id);
    }
const appRoutes = walk(resolve(root, 'apps/web/src/app'), (n) => n === 'page.tsx')
  .map((file) =>
    relative(resolve(root, 'apps/web/src/app'), dirname(file))
      .replaceAll('\\', '/')
      .split('/')
      .filter((part) => !part.startsWith('('))
      .join('/'),
  )
  .map((path) => '/' + path);
for (const page of pages)
  for (const link of page.links) {
    if (link.startsWith('/') && !link.startsWith('//') && !link.startsWith('/docs')) {
      if (!appRoutes.includes(link.split(/[?#]/)[0]))
        throw new Error(`Broken internal link ${link} in ${page.slug}`);
      continue;
    }
    if (!link.startsWith('/docs') && !link.startsWith('#')) continue;
    const [path, hash] = link.split('#');
    const target = pages.find((p) => p.url === (path || page.url));
    if (!target) throw new Error(`Broken docs link ${link} in ${page.slug}`);
    if (hash && !target.headings.some((h) => h.id === decodeURIComponent(hash)))
      throw new Error(`Broken anchor ${link} in ${page.slug}`);
  }
const sourceFiles = [
  ...walk(resolve(root, 'packages/types/src'), (n) => n.endsWith('.ts')),
  ...walk(
    resolve(root, 'apps/api/src'),
    (n) => n.endsWith('.controller.ts') || n.endsWith('.dto.ts'),
  ),
  ...walk(resolve(root, 'apps/gateway/src'), (n) =>
    ['storage.ts', 'env.ts', 'auth.ts', 'route-catalog.ts'].includes(n),
  ),
  ...walk(resolve(root, 'packages/sdk/src'), (n) => n.endsWith('.ts')),
].sort();
sourceFiles.push(
  resolve(root, 'apps/api/src/orgs/orgs.constants.ts'),
  resolve(root, 'apps/api/src/throttling/throttling.module.ts'),
  resolve(root, 'apps/agent/src/config/env.ts'),
);
const hash = createHash('sha256');
for (const file of sourceFiles) {
  hash.update(relative(root, file).replaceAll('\\', '/'));
  hash.update(readText(file));
}
hash.update(readText(import.meta.filename));
const decorators = (node) => (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []);
const call = (d) => (ts.isCallExpression(d.expression) ? d.expression : null);
const name = (d) => call(d)?.expression.getText() ?? d.expression.getText();
const arg = (d) => {
  const n = call(d)?.arguments[0];
  return n && ts.isStringLiteral(n) ? n.text : undefined;
};
const dtoMap = new Map(),
  dtoBases = new Map(),
  trees = [];
for (const file of [
  ...walk(
    resolve(root, 'apps/api/src'),
    (n) => n.endsWith('.controller.ts') || n.endsWith('.dto.ts'),
  ),
  ...walk(resolve(root, 'apps/agent/src'), (n) => n.endsWith('.controller.ts')),
]) {
  const tree = ts.createSourceFile(file, readText(file), ts.ScriptTarget.Latest, true);
  trees.push({ file, tree });
  ts.forEachChild(tree, (n) => {
    if (!ts.isClassDeclaration(n) || !n.name) return;
    dtoBases.set(
      n.name.text,
      (n.heritageClauses ?? []).flatMap((c) => c.types.map((t) => t.expression.getText(tree))),
    );
    dtoMap.set(
      n.name.text,
      n.members.filter(ts.isPropertyDeclaration).map((m) => ({
        name: m.name.getText(tree).replace(/[!?]/g, ''),
        type: m.type?.getText(tree) ?? 'unknown',
        required:
          !m.questionToken &&
          !decorators(m).some((d) => ['IsOptional', 'ApiPropertyOptional'].includes(name(d))),
        description: decorators(m)
          .map((d) => d.getText(tree).replace(/^@/, ''))
          .filter((d) => !d.startsWith('Transform') && !d.startsWith('ApiProperty'))
          .join('; '),
      })),
    );
  });
}
function inherited(name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const all = (dtoBases.get(name) ?? [])
    .flatMap((base) => inherited(base, new Set(seen)))
    .concat(dtoMap.get(name) ?? []);
  return [...new Map(all.map((p) => [p.name, p])).values()];
}
for (const name of dtoMap.keys()) dtoMap.set(name, inherited(name));
const routes = [];
for (const { file, tree } of trees)
  ts.forEachChild(tree, (cls) => {
    if (!ts.isClassDeclaration(cls)) return;
    const controller = decorators(cls).find((d) => name(d) === 'Controller');
    if (!controller) return;
    const prefix = arg(controller) ?? '';
    for (const m of cls.members) {
      if (!ts.isMethodDeclaration(m)) continue;
      const dec = decorators(m),
        http = dec.find((d) =>
          ['Get', 'Post', 'Put', 'Patch', 'Delete', 'Head', 'Options', 'All'].includes(name(d)),
        );
      if (!http) continue;
      const internal = file.includes(
        `${process.platform === 'win32' ? '\\' : '/'}agent${process.platform === 'win32' ? '\\' : '/'}`,
      );
      let path = '/' + [prefix, arg(http) ?? ''].filter(Boolean).join('/');
      if (!internal && !['/health', '/health/ready'].includes(path)) path = '/v1' + path;
      const permission = arg(
        dec.find((d) => name(d) === 'RequirePermission') ?? {
          expression: ts.factory.createIdentifier('none'),
        },
      );
      const isPublic = [...decorators(cls), ...dec].some((d) => name(d) === 'Public');
      const params = [];
      for (const param of m.parameters) {
        for (const d of decorators(param)) {
          if (['Param', 'Query', 'Body'].includes(name(d))) {
            const key = arg(d);
            if (key)
              params.push({
                name: key,
                type: param.type?.getText(tree) ?? 'string',
                required: !param.questionToken,
                in: name(d).toLowerCase(),
              });
            else {
              const type = param.type?.getText(tree);
              for (const p of dtoMap.get(type) ?? [])
                params.push({ ...p, in: name(d).toLowerCase() });
            }
          }
        }
      }
      const operation = dec.find((d) => name(d) === 'ApiOperation');
      let summary = '';
      const options = call(operation ?? { expression: ts.factory.createIdentifier('none') })
        ?.arguments[0];
      if (options && ts.isObjectLiteralExpression(options)) {
        const prop = options.properties.find(
          (p) => ts.isPropertyAssignment(p) && p.name.getText(tree) === 'summary',
        );
        if (prop && ts.isPropertyAssignment(prop) && ts.isStringLiteral(prop.initializer))
          summary = prop.initializer.text;
      }
      for (const match of path.matchAll(/:([a-zA-Z][a-zA-Z0-9]*)/g))
        if (!params.some((p) => p.name === match[1] && p.in === 'param'))
          params.unshift({ name: match[1], type: 'string', required: true, in: 'param' });
      routes.push({
        method: name(http).toUpperCase(),
        path,
        permission: permission ?? null,
        auth: internal
          ? isPublic
            ? 'Public operational liveness'
            : 'Internal HMAC'
          : isPublic
            ? 'Public platform'
            : 'Platform session / bearer',
        internal,
        summary,
        parameters: params,
        source: relative(root, file).replaceAll('\\', '/'),
      });
    }
  });
const gatewayFile = resolve(root, 'apps/gateway/src/route-catalog.ts');
const gatewayCompiled = ts.transpileModule(readText(gatewayFile), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { GATEWAY_ROUTE_CATALOG } = await import(
  'data:text/javascript;base64,' + Buffer.from(gatewayCompiled).toString('base64')
);
const errors = [];
const add = (status, code, source) => {
  if (!errors.some((e) => e.code === code && e.status === status))
    errors.push({ status, code, source });
};
for (const file of walk(resolve(root, 'packages/sdk/src'), (n) => n.endsWith('.ts')).concat(
  walk(resolve(root, 'apps/gateway/src'), (n) => n.endsWith('.ts') && !n.includes('.spec.')),
)) {
  const raw = readText(file);
  for (const m of raw.matchAll(/(?:fail|new StorageFailure)\((\d+),\s*'([^']+)'/g))
    add(Number(m[1]), m[2], relative(root, file).replaceAll('\\', '/'));
  for (const m of raw.matchAll(/new SpernixError\(\s*'([^']+)'/g))
    add(null, m[1], relative(root, file).replaceAll('\\', '/'));
  if (file.endsWith('errors.ts'))
    for (const m of raw.matchAll(/\b(\d{3}):\s*'([^']+)'/g))
      add(Number(m[1]), m[2], 'packages/sdk/src/errors.ts');
}
const flattened = [];
function flatten(value, path) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, v] of Object.entries(value)) flatten(v, path + '.' + key);
  } else flattened.push({ name: path, value });
}
for (const key of [
  'QUOTA',
  'TRANSFER',
  'PROJECT_TIER_RESOURCES',
  'STORAGE_LIMITS',
  'STORAGE',
  'DATA_API_LIMITS',
  'REALTIME_LIMITS',
  'QUERY_LIMITS',
  'BACKUP_LIMITS',
])
  if (constants[key]) flatten(constants[key], key);
const orgCode = ts.transpileModule(readText(resolve(root, 'apps/api/src/orgs/orgs.constants.ts')), {
  compilerOptions: { module: ts.ModuleKind.ESNext },
}).outputText;
const orgLimits = await import(
  'data:text/javascript;base64,' + Buffer.from(orgCode).toString('base64')
);
for (const [key, value] of Object.entries(orgLimits)) flatten(value, 'ORGANIZATIONS.' + key);
for (const key of [
  'MAX_PROJECTS_PER_ORG',
  'REGION_DEFAULT',
  'POSTGRES_VERSIONS',
  'REALTIME_MAX_PAYLOAD_BYTES',
])
  if (constants[key] !== undefined) flatten(constants[key], key);

for (const [file, label] of [
  ['apps/gateway/src/env.ts', 'GATEWAY_DEFAULTS'],
  ['apps/agent/src/config/env.ts', 'AGENT_DEFAULTS'],
]) {
  const tree = ts.createSourceFile(
    file,
    readText(resolve(root, file)),
    ts.ScriptTarget.Latest,
    true,
  );
  const scan = (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      !/(?:SECRET|PASSWORD|TOKEN|DATABASE_URL|SMTP)/.test(node.name.getText(tree))
    ) {
      let found;
      const inspect = (n) => {
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === 'default' &&
          n.arguments[0] &&
          ts.isNumericLiteral(n.arguments[0])
        )
          found = Number(n.arguments[0].text);
        ts.forEachChild(n, inspect);
      };
      inspect(node.initializer);
      if (found !== undefined) flatten(found, label + '.' + node.name.getText(tree));
    }
    ts.forEachChild(node, scan);
  };
  scan(tree);
}
const storageRaw = readText(resolve(root, 'apps/gateway/src/storage.ts'));
const active = /project\.tier === 'STARTER' \? (\d+) : (\d+)/.exec(storageRaw),
  expiry = /expires: Date\.now\(\) \+ ([\d_]+)/.exec(storageRaw);
if (!active || !expiry)
  throw new Error('Storage limit extraction needs updating for the current implementation');
flatten(
  { STARTER: Number(active[1]), DEDICATED: Number(active[2]) },
  'STORAGE_GATEWAY.activeUploads',
);
flatten(Number(expiry[1].replaceAll('_', '')), 'STORAGE_GATEWAY.multipartSessionMs');
const rateRaw = readText(resolve(root, 'apps/api/src/throttling/throttling.module.ts')),
  rateTree = ts.createSourceFile('rates.ts', rateRaw, ts.ScriptTarget.Latest, true);
let rateText = '';
ts.forEachChild(rateTree, (n) => {
  if (
    ts.isVariableStatement(n) &&
    n.declarationList.declarations.some((d) => d.name.getText(rateTree) === 'RATE_LIMITS')
  )
    rateText = n.getText(rateTree);
});
const rateCode = ts.transpileModule(rateText, {
  compilerOptions: { module: ts.ModuleKind.ESNext },
}).outputText;
const { RATE_LIMITS } = await import(
  'data:text/javascript;base64,' + Buffer.from(rateCode).toString('base64')
);
flatten(RATE_LIMITS, 'PLATFORM_RATE_LIMITS');
const globalRate = /throttlers:\s*\[\{[^}]*ttl:\s*([\d_]+),\s*limit:\s*([\d_]+)/.exec(rateRaw);
if (!globalRate) throw new Error('Global platform rate extraction needs updating');
flatten(
  {
    ttl: Number(globalRate[1].replaceAll('_', '')),
    limit: Number(globalRate[2].replaceAll('_', '')),
  },
  'PLATFORM_RATE_LIMITS.global',
);
const payload = {
  gatewayRoutes: GATEWAY_ROUTE_CATALOG,
  version: '0.1 beta',
  sourceHash: hash.digest('hex'),
  sections,
  pages: pages.map(({ body: _body, samples, ...p }) => ({
    ...p,
    samples: samples.map(({ code: _code, ...s }) => s),
  })),
  permissions: constants.PERMISSIONS.map((permission) => ({
    permission,
    ...Object.fromEntries(
      constants.ORG_ROLES.map((role) => [
        role,
        constants.ROLE_PERMISSIONS[role].includes(permission),
      ]),
    ),
  })),
  limits: flattened,
  plans: {
    resources: constants.PROJECT_TIER_RESOURCES,
    storage: constants.STORAGE_LIMITS,
    realtime: constants.REALTIME_LIMITS,
  },
  errors: errors.sort((a, b) => a.code.localeCompare(b.code)),
  routes: routes.sort(
    (a, b) =>
      a.internal - b.internal || a.path.localeCompare(b.path) || a.method.localeCompare(b.method),
  ),
  auditActions: constants.AUDIT_ACTIONS ?? [],
};
const index = new MiniSearch({
  fields: ['title', 'text'],
  storeFields: ['title', 'url', 'section', 'description', 'text'],
});
index.addAll(pages.map((p) => ({ id: p.url, ...p })));
const navigation = {
  sections,
  pages: pages.map(({ url, title, section }) => ({ url, title, section })),
  searchVersion: createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16),
};
const outputs = new Map([
  [
    resolve(root, 'apps/web/src/lib/docs/navigation.json'),
    JSON.stringify(navigation, null, 2) + '\n',
  ],
  [resolve(root, 'apps/web/src/lib/docs/generated.json'), JSON.stringify(payload, null, 2) + '\n'],
  [resolve(root, 'apps/web/public/docs-search.json'), JSON.stringify(index.toJSON()) + '\n'],
]);
for (const [file, value] of outputs) {
  mkdirSync(dirname(file), { recursive: true });
  if (process.argv.includes('--check')) {
    let old = '';
    try {
      old = readText(file);
    } catch {
      /* Optional cache/storage may be unavailable. */
    }
    if (old !== value)
      throw new Error(
        `Stale generated docs: ${relative(root, file)}. Run pnpm --filter @pg-pilot/web docs:generate.`,
      );
  } else writeFileSync(file, value);
}
console.log(
  `Docs verified: ${pages.length} pages, ${routes.length} routes, ${seenIds.size} executable samples, ${pages.reduce((n, p) => n + p.wordCount, 0)} prose words; links/anchors/frontmatter valid.`,
);
