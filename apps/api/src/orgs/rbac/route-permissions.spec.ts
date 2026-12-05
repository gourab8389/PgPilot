import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PERMISSIONS } from '@pg-pilot/types';
import { PermissionsGuard, REQUIRED_PERMISSION_KEY } from './permissions.guard';

// Metadata keys written by @nestjs/common's @Controller(), route decorators and @UseGuards().
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';
const GUARDS_METADATA = '__guards__';
const CONTROLLER_WATERMARK = '__controller__';

type Class = abstract new (...args: never[]) => unknown;

interface Route {
  controller: string;
  handler: string;
  path: string;
  permission: unknown;
  guards: unknown[];
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

/** Collects every HTTP route declared by every controller under src/. */
function allRoutes(): Route[] {
  const srcDir = join(__dirname, '..', '..');
  const routes: Route[] = [];
  for (const file of controllerFiles(srcDir)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- dynamic scan of all controllers
    const exported = Object.values(require(file) as Record<string, unknown>);
    for (const candidate of exported) {
      if (typeof candidate !== 'function') continue;
      const controller = candidate as Class;
      if (!Reflect.getMetadata(CONTROLLER_WATERMARK, controller)) continue;

      const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
        routes.push({
          controller: controller.name,
          handler: name,
          path: `/${[base, sub].filter((part) => part && part !== '/').join('/')}`,
          permission:
            Reflect.getMetadata(REQUIRED_PERMISSION_KEY, handler) ??
            Reflect.getMetadata(REQUIRED_PERMISSION_KEY, controller),
          guards: [
            ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[]) ?? []),
            ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? []),
          ],
        });
      }
    }
  }
  return routes;
}

describe('org-scoped route permissions', () => {
  const orgRoutes = allRoutes().filter((route) => route.path.startsWith('/orgs/:orgId'));

  it('finds the organization routes', () => {
    expect(orgRoutes.length).toBeGreaterThanOrEqual(13);
  });

  it('declares a known @RequirePermission on every route under /orgs/:orgId', () => {
    const missing = orgRoutes
      .filter((route) => !PERMISSIONS.includes(route.permission as never))
      .map((route) => `${route.controller}.${route.handler} (${route.path})`);
    expect(missing).toEqual([]);
  });

  it('enforces permissions with PermissionsGuard on every route under /orgs/:orgId', () => {
    const unguarded = orgRoutes
      .filter((route) => !route.guards.includes(PermissionsGuard))
      .map((route) => `${route.controller}.${route.handler} (${route.path})`);
    expect(unguarded).toEqual([]);
  });
});
