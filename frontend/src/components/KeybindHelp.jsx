import { X } from 'lucide-react';

const SHORTCUTS = [
	{ keys: 'Alt + T', label: 'New dashboard tab' },
	{ keys: 'Alt + W', label: 'Close current tab' },
	{ keys: 'Alt + 1–9', label: 'Switch to tab' },
	{ keys: 'Alt + Shift + ← / →', label: 'Previous / next tab' },
	{ keys: 'Alt + [ / ]', label: 'Back / forward in tab history' },
	{ keys: 'Alt + Tab', label: 'Switch to last tab' },
	{ keys: 'Alt + D', label: 'Dashboard' },
	{ keys: 'Alt + N', label: 'Notes' },
	{ keys: 'Alt + B', label: 'Tasks' },
	{ keys: 'Alt + C', label: 'Calendar' },
	{ keys: '? / Alt + /', label: 'Toggle this help' },
	{ keys: 'Esc', label: 'Close this help' },
	{ keys: 'Alt + P', label: 'Toggle markdown preview' },
	{ keys: 'Alt + K', label: 'Command palette' },
	{ keys: 'Alt + ;', label: 'Command line (:notes, :q, :w, :e …)' },
	{ keys: 'Alt + Enter', label: 'Save quick note' },
	{ keys: 'Alt + F', label: 'Toggle focus timer' },
];

export default function KeybindHelp({ open, onClose }) {
	if (!open) return null;

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Keyboard Shortcuts</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body">
					<div className="overlay-section-title">Navigation</div>
					{SHORTCUTS.slice(0, 6).map((s) => (
						<div key={s.keys} className="overlay-shortcut">
							<span>{s.label}</span>
							<kbd>{s.keys}</kbd>
						</div>
					))}
					<div className="overlay-section-title">Pages</div>
					{SHORTCUTS.slice(6, 10).map((s) => (
						<div key={s.keys} className="overlay-shortcut">
							<span>{s.label}</span>
							<kbd>{s.keys}</kbd>
						</div>
					))}
					<div className="overlay-section-title">Editing</div>
					{SHORTCUTS.slice(10, 13).map((s) => (
						<div key={s.keys} className="overlay-shortcut">
							<span>{s.label}</span>
							<kbd>{s.keys}</kbd>
						</div>
					))}
					<div className="overlay-section-title">Shortcuts</div>
					{SHORTCUTS.slice(13).map((s) => (
						<div key={s.keys} className="overlay-shortcut">
							<span>{s.label}</span>
							<kbd>{s.keys}</kbd>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
