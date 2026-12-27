import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
	plugins: [react()],
	// Keep the dev optimizer cache inside this checkout instead of the shared
	// node_modules/.vite (worktrees symlink node_modules and would clobber it).
	cacheDir: '.vite-cache',
	optimizeDeps: {
		// Pre-bundle the lowlight grammars TipTapEditor registers so Vite's dev
		// optimizer doesn't discover them mid-session and reload the page.
		include: [
			'highlight.js/lib/languages/javascript',
			'highlight.js/lib/languages/typescript',
			'highlight.js/lib/languages/python',
			'highlight.js/lib/languages/css',
			'highlight.js/lib/languages/xml',
			'highlight.js/lib/languages/json',
			'highlight.js/lib/languages/bash',
			'highlight.js/lib/languages/sql',
			'highlight.js/lib/languages/markdown',
			'highlight.js/lib/languages/plaintext',
		],
	},
	server: {
		port: 5173,
		proxy: {
			'/api': 'http://localhost:3001',
			// Uploaded images live on the backend — without this, <img>
			// src="/uploads/…" 404s in dev while working in prod
			'/uploads': 'http://localhost:3001',
		},
	},
	build: {
		// The editor chunk bundles TipTap + prosemirror + highlight.js and is
		// deferred behind lazy imports, so its size is expected.
		chunkSizeWarningLimit: 650,
		rollupOptions: {
			output: {
				// Split the editor/vendor code out of the app bundle so it can be
				// cached separately and lazy-loaded views stay lean.
				manualChunks(id) {
					if (id.includes('node_modules')) {
						if (
							id.includes('@tiptap') ||
							id.includes('prosemirror') ||
							id.includes('lowlight') ||
							id.includes('highlight.js')
						) {
							return 'editor';
						}
						if (id.includes('lucide-react')) return 'lucide';
						if (
							id.includes('react') ||
							id.includes('scheduler') ||
							id.includes('react-router')
						) {
							return 'react';
						}
					}
				},
			},
		},
	},
});
