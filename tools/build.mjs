// Builds dist/: the runtime code (plugin and nodes) as CommonJS bundles that Node-RED can require,
// the editor .html files beside them, and the pane page (src/pane, when present) as one browser
// ES module with three.js inside.
import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const dist = join(root, 'dist');

await rm(dist, { recursive: true, force: true });

// Node-RED requires each file named in package.json "node-red"; dev dependencies are bundled in,
// package.json "dependencies" (the MCP SDK, zod) are not: npm installs them beside the package.
const { dependencies = {} } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const external = Object.keys(dependencies).flatMap((name) => [name, `${name}/*`]);
await build({
  absWorkingDir: root,
  entryPoints: {
    'plugin/index': 'src/plugin/index.ts',
    'nodes/ps-in': 'src/nodes/ps-in.ts',
    'nodes/ps-out': 'src/nodes/ps-out.ts',
    'nodes/ps-play': 'src/nodes/ps-play.ts',
    'nodes/ps-account': 'src/nodes/ps-account.ts',
    'nodes/ps-pane': 'src/nodes/ps-pane.ts',
    'nodes/ps-frames': 'src/nodes/ps-frames.ts',
    'nodes/ps-trial': 'src/nodes/ps-trial.ts',
    'bin/ps-nodered-mcp': 'src/bin/ps-nodered-mcp.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external,
  logLevel: 'warning',
});

// Node-RED loads the editor side from the .html file with the same base name as the .js file.
await mkdir(join(dist, 'plugin'), { recursive: true });
await cp(join(src, 'plugin', 'editor.html'), join(dist, 'plugin', 'index.html'));
for (const name of await readdir(join(src, 'nodes'))) {
  if (name.endsWith('.html')) await cp(join(src, 'nodes', name), join(dist, 'nodes', name));
}
// Node-RED reads each node's message catalog and help from locales/<lang>/ beside its .js file.
await cp(join(src, 'nodes', 'locales'), join(dist, 'nodes', 'locales'), { recursive: true });

// The pane page, served by the plugin: index.html plus one bundled module.
if (existsSync(join(src, 'pane', 'main.ts'))) {
  await build({
    absWorkingDir: root,
    entryPoints: { 'pane/main': 'src/pane/main.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    logLevel: 'warning',
  });
  await cp(join(src, 'pane', 'index.html'), join(dist, 'pane', 'index.html'));
  // The Draco decoder a public background's buildings need (Apache-2.0, Google), as three ships it:
  // served beside main.js as pane/static/draco/ (stage.ts finds it from main.js's own address)
  await mkdir(join(dist, 'pane', 'draco'), { recursive: true });
  for (const name of ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']) {
    await cp(join(root, 'node_modules', 'three', 'examples', 'jsm', 'libs', 'draco', 'gltf', name), join(dist, 'pane', 'draco', name));
  }
}
