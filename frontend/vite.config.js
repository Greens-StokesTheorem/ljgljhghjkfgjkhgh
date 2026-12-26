import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
	plugins: [react()],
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
