import { useState, useEffect } from 'react';
import { X, Plus } from 'lucide-react';
import { api } from '../api.js';
import { useTabs } from '../contexts/TabContext.jsx';
import { useToast } from '../toast.jsx';
import { dispatchEntityChanged } from '../events.js';

export default function TemplatesManager({ onClose }) {
	const toast = useToast();
	const { openEntity } = useTabs();
	const [templates, setTemplates] = useState([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		api.getTemplates()
			.then(setTemplates)
			.catch(() => {})
			.finally(() => setLoading(false));
	}, []);

	async function useTemplate(t) {
		try {
			const e = await api.createEntity({ type: 'note', template_id: t.id });
			dispatchEntityChanged();
			onClose();
			openEntity(e.id, e.title, 'note', null, false);
		} catch (err) {
			toast(`Failed to create from template: ${err.message}`, 'error');
		}
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Templates</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body">
					{loading ? (
						<div className="loading">Loading templates…</div>
					) : (
						<div className="templates-grid">
							{templates.map((t) => (
								<div key={t.id} className="template-card">
									<div className="template-icon">{t.icon || '📄'}</div>
									<div className="template-name">{t.name}</div>
									{t.description && (
										<div className="template-desc">{t.description}</div>
									)}
									<button className="template-use" onClick={() => useTemplate(t)}>
										<Plus size={12} /> Use
									</button>
								</div>
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
