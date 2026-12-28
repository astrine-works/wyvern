import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const panel = 'http://127.0.0.1:7340';

/** The text font is needed at once, so it is asked for along with the scripts, not after the first render. */
const preloadFont: Plugin = {
	name: 'preload-font',
	transformIndexHtml: {
		order: 'post',
		handler: (_html, { bundle }) =>
			Object.keys(bundle ?? {})
				.filter((file) => /InterVariable-subset.*\.woff2$/.test(file))
				.map((file) => ({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: `/${file}` }, injectTo: 'head' })),
	},
};

export default defineConfig({
	root: 'src/web',
	plugins: [react(), tailwindcss(), preloadFont],
	build: {
		// inlined fonts would be data: URLs, which the CSP blocks
		assetsInlineLimit: 0,
		outDir: '../../dist/web',
		emptyOutDir: true,
		chunkSizeWarningLimit: 700,
		// React changes far less often than the panel, so an update leaves it in the browser's cache
		rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }] } } },
	},
	server: {
		// Host is forwarded unchanged, so the panel's Host and Origin checks still hold in dev
		proxy: {
			'/api': { target: panel, changeOrigin: false },
			'/ws': { target: panel, changeOrigin: false, ws: true },
		},
	},
});
