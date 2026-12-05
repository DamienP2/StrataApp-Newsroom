// L'interface de Strata Newsroom. `npm run dev` : avec strata-newsroom lancé à côté (NEWSROOM,
// sinon http://127.0.0.1:8104). `npm run build` : dist/, embarqué dans le binaire strata-newsroom.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const newsroom = process.env.NEWSROOM ?? 'http://127.0.0.1:8104';

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ['react', 'react-dom', 'zustand', 'lucide-react'] },
  build: { assetsDir: 'assets' },
  server: { proxy: { '/api': { target: newsroom, ws: true } } },
});
