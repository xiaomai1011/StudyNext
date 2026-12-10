const { resolve } = require('node:path')
const { build } = require('vite')

const root = resolve(__dirname, '..')

build({
  root,
  configFile: false,
  // The standalone build always uses unpdf’s embedded PDF.js, not external pdfjs-dist assets.
  define: { 'import.meta.resolve': 'undefined' },
  resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
  build: {
    ssr: resolve(root, 'src/mcp/index.ts'),
    outDir: 'out/mcp',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      external: [/^node:/],
      output: { format: 'cjs', entryFileNames: 'studynext-mcp.cjs', codeSplitting: false }
    }
  },
  ssr: { noExternal: true }
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
