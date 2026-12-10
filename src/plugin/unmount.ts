// Taking the plugin's routes off the admin app (2026-12-10). Node-RED keeps its admin app when the
// package is taken off in "Manage palette" and installed again, and runs the plugin again on it:
// routes added before come first in express, so the first copy (its hub, which knows none of the
// nodes deployed later) answered every request. The plugin's onremove takes its routes off, and a
// load takes off what one before it left (0.7.0 and before had no onremove).

/** The path every route of this plugin is under. */
export const ROUTE_ROOT = '/physical-sandbox';

/** Does this express layer belong to the plugin: a route under ROUTE_ROOT, or a middleware mounted there. */
function isOwn(layer: any): boolean {
  const path = layer?.route?.path;
  if (typeof path === 'string') return path === ROUTE_ROOT || path.startsWith(`${ROUTE_ROOT}/`);
  if (path instanceof RegExp) return path.source.startsWith('^\\/physical-sandbox\\/');
  // app.use(path, fn): only a layer mounted at a path, not one that runs for every request
  const re: any = layer?.regexp;
  if (layer?.route || !(re instanceof RegExp) || (re as any).fast_slash || (re as any).fast_star) return false;
  return re.test(`${ROUTE_ROOT}/`) && !re.test('/');
}

/** The app's router, or none yet (express 4 makes it at the first route, and throws on `app.router`). */
function routerOf(app: any): any {
  if (!app) return undefined;
  if (app._router) return app._router;
  try { return app.router; } catch { return undefined; }
}

/** Takes the plugin's routes off `app` (express 4: app._router; 5: app.router); returns how many. */
export function removeOwnRoutes(app: any): number {
  const stack: any[] | undefined = routerOf(app)?.stack;
  if (!Array.isArray(stack)) return 0;
  let removed = 0;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (isOwn(stack[i])) { stack.splice(i, 1); removed += 1; }
  }
  return removed;
}

/** Takes the plugin's routes off the runtime's admin app and the editor's app it sits in. */
export function removeAllOwnRoutes(app: any): number {
  let removed = removeOwnRoutes(app);
  if (app?.parent && app.parent !== app) removed += removeOwnRoutes(app.parent);
  return removed;
}
