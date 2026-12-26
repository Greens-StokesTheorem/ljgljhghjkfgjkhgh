import { useState, useEffect } from 'react';
import { X, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useConfirm } from '../confirm.jsx';
import { useToast } from '../toast.jsx';

export default function Trash({ onClose }) {
	const [items, setItems] = useState([]);
	const [loading, setLoading] = useState(true);
	const confirm = useConfirm();
	const toast = useToast();

	useEffect(() => {
		api.getEntities({ trashed: 1 })
			.then(setItems)
			.catch(() => {})
			.finally(() => setLoading(false));
	}, []);

	async function restore(id) {
		try {
			await api.restoreEntity(id);
			setItems((prev) => prev.filter((i) => i.id !== id));
			toast('Restored', 'success');
			dispatchEntityChanged();
		} catch {}
	}

	async function purge(id) {
		const ok = await confirm('Permanently delete? This cannot be undone.', {
			title: 'Delete forever',
			confirmLabel: 'Delete forever',
		});
		if (!ok) return;
		try {
			await api.permanentDelete(id);
			setItems((prev) => prev.filter((i) => i.id !== id));
			toast('Deleted permanently', 'success');
			dispatchEntityChanged();
		} catch {}
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Trash</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body">
					{loading ? (
						<div className="loading">Loading trash...</div>
					) : items.length === 0 ? (
						<div className="empty-state">
							<div className="empty-state-icon">T</div>
							<div className="empty-state-text">Trash is empty.</div>
						</div>
					) : (
						<div className="trash-list">
							{items.map((item) => (
								<div key={item.id} className="trash-row">
									<span className={`entity-type-badge-mini ${item.type}`}>
										{item.type}
									</span>
									<span className="trash-title">{item.title}</span>
									<span className="trash-date">
										{new Date(item.deleted_at).toLocaleDateString('en-US', {
											month: 'short',
											day: 'numeric',
										})}
									</span>
									<div className="trash-actions">
										<button
											className="trash-btn restore"
											title="Restore"
											onClick={() => restore(item.id)}
										>
											<RotateCcw size={13} />
										</button>
										<button
											className="trash-btn delete"
											title="Delete permanently"
											onClick={() => purge(item.id)}
										>
											<Trash2 size={13} />
										</button>
									</div>
								</div>
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
