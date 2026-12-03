import { build } from 'esbuild'
import { chmod } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

await build({
  entryPoints: [resolve(__dirname, 'src/index.ts')],
  outfile: resolve(__dirname, 'dist/index.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { createRequire as __ownwardCreateRequire } from 'node:module';",
      "import { fileURLToPath as __ownwardFileURLToPath } from 'node:url';",
      'const require = __ownwardCreateRequire(import.meta.url);',
      'const __filename = __ownwardFileURLToPath(import.meta.url);',
    ].join('\n'),
  },
})

if (process.platform !== 'win32') {
  await chmod(resolve(__dirname, 'dist/index.js'), 0o755)
}
