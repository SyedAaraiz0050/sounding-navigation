import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  build: { outDir: 'public', emptyOutDir: true, target: 'es2022' },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    fs: { strict: true },
    proxy: { '/api': { target: 'http://127.0.0.1:4174' } },
  },
})
