import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { wordConverterAssets, wordConverterHeaders } from './scripts/wordConverterAssets.js'

export default defineConfig({
  plugins: [react(), tailwindcss(), wordConverterAssets()],
  optimizeDeps: {
    include: ['@silurus/ooxml/docx', '@silurus/ooxml/chart-ex', '@silurus/ooxml/tiff'],
  },
  server: { headers: wordConverterHeaders },
  preview: { headers: wordConverterHeaders },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.js',
    css: true,
  },
})
