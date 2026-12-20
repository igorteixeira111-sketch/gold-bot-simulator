import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// base relativa: funciona em https://USUARIO.github.io/REPOSITORIO/ (GitHub Pages). Roteamento por hash (#/rota).
export default defineConfig({ base: './', plugins: [react(), tailwindcss()], build: { outDir: 'dist', sourcemap: false } });
