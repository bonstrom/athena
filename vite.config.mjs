import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const { homepage } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig(({ command, isPreview, mode }) => {
  const { REACT_APP_VERSION } = loadEnv(mode, process.cwd(), 'REACT_APP_VERSION');
  const base = command === 'build' || isPreview ? `${new URL(homepage).pathname.replace(/\/$/, '')}/` : '/';

  return {
    base,
    plugins: [react()],
    define: {
      'process.env.PUBLIC_URL': JSON.stringify(base.slice(0, -1)),
      'process.env.REACT_APP_VERSION': JSON.stringify(REACT_APP_VERSION ?? 'unknown'),
    },
    server: { port: 3000, strictPort: true },
    build: { outDir: 'build' },
  };
});
