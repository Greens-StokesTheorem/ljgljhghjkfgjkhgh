import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: './e2e',
	timeout: 30000,
	retries: 1,
	workers: 1,
	reporter: [
		['line'],
		['html', { outputFolder: 'playwright-report', open: 'never' }],
	],
	use: {
		baseURL: 'http://localhost:5173',
		viewport: { width: 1280, height: 800 },
		trace: 'retain-on-failure',
	},
	webServer: [
		{
			command: 'npm run dev --prefix backend',
			url: 'http://localhost:3001/api/health',
			reuseExistingServer: true,
			timeout: 30000,
		},
		{
			command: 'npm run dev --prefix frontend',
			url: 'http://localhost:5173',
			reuseExistingServer: true,
			timeout: 30000,
		},
	],
});
