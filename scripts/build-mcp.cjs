const { resolve } = require('node:path')
const { build } = require('vite')

const root = resolve(__dirname, '..')

build({
  root,
  configFile: false,
  resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
  build: {
    ssr: resolve(root, 'src/mcp/index.ts'),
    outDir: 'out/mcp',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      external: [/^node:/],
      output: { format: 'cjs', entryFileNames: 'studynext-mcp.cjs', inlineDynamicImports: true }
    }
  },
  ssr: { noExternal: true }
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
