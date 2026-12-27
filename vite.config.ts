import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const panel = 'http://127.0.0.1:7340';

export default defineConfig({
	root: 'src/web',
	plugins: [react(), tailwindcss()],
	// inlined fonts would be data: URLs, which the CSP blocks
	build: { assetsInlineLimit: 0, outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 700 },
	server: {
		// Host is forwarded unchanged, so the panel's Host and Origin checks still hold in dev
		proxy: {
			'/api': { target: panel, changeOrigin: false },
			'/ws': { target: panel, changeOrigin: false, ws: true },
		},
	},
});
