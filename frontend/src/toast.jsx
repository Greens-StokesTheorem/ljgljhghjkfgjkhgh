import { createContext, useCallback, useContext, useState } from 'react';

const ToastContext = createContext(() => {});

export function ToastProvider({ children }) {
	const [toasts, setToasts] = useState([]);

	const push = useCallback((message, type = 'info', action) => {
		const id = Math.random().toString(36).slice(2);
		setToasts((prev) => [...prev, { id, message, type, action }]);
		setTimeout(() => {
			setToasts((prev) => prev.filter((t) => t.id !== id));
		}, 5000);
	}, []);

	function dismiss(id) {
		setToasts((prev) => prev.filter((t) => t.id !== id));
	}

	return (
		<ToastContext.Provider value={push}>
			{children}
			<div className="toast-stack" role="status" aria-live="polite">
				{toasts.map((t) => (
					<div key={t.id} className={`toast toast-${t.type}`}>
						<span className="toast-message">{t.message}</span>
						{t.action && (
							<button
								className="toast-action"
								onClick={() => {
									t.action.onClick();
									dismiss(t.id);
								}}
							>
								{t.action.label}
							</button>
						)}
					</div>
				))}
			</div>
		</ToastContext.Provider>
	);
}

export function useToast() {
	return useContext(ToastContext);
}
