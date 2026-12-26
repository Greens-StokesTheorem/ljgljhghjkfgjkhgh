import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { ToastProvider } from './toast.jsx';
import { ConfirmProvider } from './confirm.jsx';
import './index.css';

// Keep the app alive through unexpected errors: log, then surface a toast
// via a lightweight event the App component listens for.
window.addEventListener('error', (e) => {
	console.error('Uncaught error:', e.error || e.message);
	window.dispatchEvent(new CustomEvent('app-error', { detail: e.error || e.message }));
});
window.addEventListener('unhandledrejection', (e) => {
	console.error('Unhandled rejection:', e.reason);
	window.dispatchEvent(new CustomEvent('app-error', { detail: e.reason }));
});

// Register the service worker in production so the app can install as a PWA
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
	window.addEventListener('load', () => {
		navigator.serviceWorker.register('/sw.js').catch(() => {});
	});
}

ReactDOM.createRoot(document.getElementById('root')).render(
	<BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
		<ToastProvider>
			<ConfirmProvider>
				<ErrorBoundary label="The app">
					<App />
				</ErrorBoundary>
			</ConfirmProvider>
		</ToastProvider>
	</BrowserRouter>,
);
