import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const file = path => fileURLToPath(new URL(path, import.meta.url));
const packages = ['browser-host', 'compiler', 'core-api', 'core-js', 'core-wasm', 'webgl'];
await build({
  configFile: false,
  resolve: { alias: Object.fromEntries(packages.map(name => [`@refral/${name}`, file(`../packages/${name}/src/index.ts`)])) },
  build: {
    ssr: file('../packages/node/src/index.ts'),
    outDir: file('../artifacts/node-dawn'),
    emptyOutDir: false,
    sourcemap: true,
    target: 'node24',
    rolldownOptions: { output: { entryFileNames: 'refral-node.mjs' } },
  },
  ssr: { noExternal: [/^@refral\//] },
});
