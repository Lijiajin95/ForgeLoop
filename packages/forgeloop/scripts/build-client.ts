import { build } from 'esbuild'

await build({
  entryPoints: ['src/client/parts/zzzz-register.ts'],
  outfile: 'client.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2023',
  external: ['react'],
  legalComments: 'none',
  logLevel: 'info',
})
