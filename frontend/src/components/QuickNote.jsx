import { useState, lazy, Suspense } from 'react';
import { Plus, X } from 'lucide-react';

// The editor panel pulls in TipTap, so it's only loaded on first open.
const QuickNotePanel = lazy(() => import('./QuickNotePanel.jsx'));

// Tiny always-light launcher: floating button + open state only.
export default function QuickNote() {
	const [open, setOpen] = useState(false);
	const [everOpened, setEverOpened] = useState(false);

	function toggle() {
		if (!open) setEverOpened(true);
		setOpen(!open);
	}

	return (
		<div className="quick-note-overlay">
			{everOpened && (
				<Suspense
					fallback={
						open ? (
							<div className="quick-note-panel quick-note-loading">
								Loading editor…
							</div>
						) : null
					}
				>
					<QuickNotePanel open={open} onClose={() => setOpen(false)} />
				</Suspense>
			)}
			<button
				className="quick-note-toggle"
				onClick={toggle}
				title={open ? 'Close quick note' : 'New quick note'}
				aria-label={open ? 'Close quick note' : 'New quick note'}
			>
				{open ? <X size={20} /> : <Plus size={20} />}
			</button>
		</div>
	);
}
