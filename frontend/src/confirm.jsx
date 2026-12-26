import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';

const ConfirmContext = createContext(() => Promise.resolve(false));

export function ConfirmProvider({ children }) {
	const [state, setState] = useState(null);
	const resolveRef = useRef(null);

	const confirm = useCallback(
		(message, { title = 'Are you sure?', confirmLabel = 'Delete', danger = true } = {}) =>
			new Promise((resolve) => {
				resolveRef.current = resolve;
				setState({ message, title, confirmLabel, danger });
			}),
		[],
	);

	const close = useCallback((result) => {
		setState(null);
		if (resolveRef.current) {
			resolveRef.current(result);
			resolveRef.current = null;
		}
	}, []);

	return (
		<ConfirmContext.Provider value={confirm}>
			{children}
			{state && (
				<div className="confirm-overlay" onMouseDown={() => close(false)}>
					<div
						className={`confirm-modal${state.danger ? ' confirm-danger' : ''}`}
						role="dialog"
						aria-modal="true"
						onMouseDown={(e) => e.stopPropagation()}
					>
						<div className="confirm-head">
							<div className={`confirm-icon${state.danger ? ' danger' : ''}`}>
								{state.danger ? <Trash2 size={16} /> : <AlertTriangle size={16} />}
							</div>
							<div className="confirm-copy">
								<div className="confirm-title">{state.title}</div>
								<div className="confirm-message">{state.message}</div>
							</div>
						</div>
						<div className="confirm-actions">
							<button className="btn btn-ghost" onClick={() => close(false)}>
								Cancel
							</button>
							<button
								className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`}
								onClick={() => close(true)}
								autoFocus
							>
								{state.confirmLabel}
							</button>
						</div>
					</div>
				</div>
			)}
		</ConfirmContext.Provider>
	);
}

export function useConfirm() {
	return useContext(ConfirmContext);
}
