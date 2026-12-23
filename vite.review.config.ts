import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** The review copy is one HTML file, so its script, styles and fonts are built as two files the server puts inside it. */
export default defineConfig({
  root: 'web',
  plugins: [react(), {
    name: 'woff2-only', enforce: 'pre',
    transform: (code, id) => (id.includes('katex.min.css') ? code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[a-z]+"\)/g, '') : null),
  }],
  build: {
    outDir: '../dist/review', emptyOutDir: true, assetsInlineLimit: 1e9, cssCodeSplit: false, chunkSizeWarningLimit: 4000, modulePreload: false,
    rollupOptions: { input: 'web/review.tsx', output: { entryFileNames: 'review.js', assetFileNames: 'review[extname]', codeSplitting: false } },
  },
})
