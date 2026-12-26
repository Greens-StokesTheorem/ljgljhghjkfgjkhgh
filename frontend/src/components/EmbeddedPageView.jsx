import { useState, useEffect } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import { FileText, X } from 'lucide-react';
import { api } from '../api.js';
import {
	dispatchEntityChanged,
	isScopedPatchDetail,
} from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';
import { useToast } from '../toast.jsx';

export default function EmbeddedPageView({ node, deleteNode, onNavigate }) {
	const toast = useToast();
	const [entity, setEntity] = useState(null);
	const [deleted, setDeleted] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);

	useEffect(() => {
		let cancelled = false;
		api.getEntity(node.attrs.id)
			.then((data) => {
				if (cancelled) return;
				setEntity(data);
				setDeleted(false);
			})
			.catch(() => {
				if (!cancelled) setDeleted(true);
			});
		return () => {
			cancelled = true;
		};
	}, [node.attrs.id]);

	const refresh = () => {
		api.getEntity(node.attrs.id)
			.then((data) => {
				setEntity(data);
				setDeleted(false);
			})
			.catch(() => setDeleted(true));
	};

	// Keep the live title/icon in sync (rename, unfavorite, etc.). Scoped
	// metadata events for this note patch title/icon locally; events for other
	// entities, content saves and link/reorder events are ignored. Plain events
	// (delete/restore/import…) still re-fetch this card.
	useEntityChange((detail) => {
		if (detail.timelineOnly || detail.contentOnly) return true;
		if (detail.action) return true;
		if (isScopedPatchDetail(detail)) {
			if (detail.entityId === node.attrs.id) {
				setEntity((prev) =>
					prev
						? { ...prev, ...detail.patch }
						: detail.entity
							? { ...detail.entity }
							: prev,
				);
				setDeleted(false);
			}
			return true;
		}
		return false;
	}, refresh);

	const title = entity?.title || node.attrs.title || 'Deleted page';

	function removeAndDelete() {
		api.deleteEntity(node.attrs.id)
			.then(() => {
				dispatchEntityChanged();
				toast(`Deleted "${title}"`, 'success', {
					label: 'Undo',
					onClick: () =>
						api
							.restoreEntity(node.attrs.id)
							.then(() => dispatchEntityChanged())
							.catch(() => {}),
				});
			})
			.catch(() => {});
		deleteNode();
	}

	return (
		<NodeViewWrapper className="embedded-page-block" data-embedded-page="">
			<div
				className="embedded-page-row"
				onClick={(ev) =>
					onNavigate?.(node.attrs.id, title, node.attrs.type || 'note', null, ev.shiftKey)
				}
			>
				<span className="embedded-page-icon">
					{entity?.icon ? entity.icon : <FileText size={14} />}
				</span>
				<span className={`embedded-page-title${deleted ? ' is-deleted' : ''}`}>
					{title}
				</span>
				<span className={`entity-type-badge-mini ${node.attrs.type || 'note'}`}>
					{node.attrs.type || 'note'}
				</span>
				<button
					className="database-block-delete"
					title="Remove block"
					onClick={(e) => {
						e.stopPropagation();
						setMenuOpen(true);
					}}
				>
					<X size={12} />
				</button>
			</div>

			{menuOpen && (
				<div className="overlay" onClick={() => setMenuOpen(false)}>
					<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
						<div className="overlay-header">
							<h2>Embedded page</h2>
							<button
								className="overlay-close-btn"
								onClick={() => setMenuOpen(false)}
							>
								<X size={16} />
							</button>
						</div>
						<div className="overlay-body">
							<p className="sync-desc">
								Remove this block? You can also delete the note{' '}
								<strong>“{title}”</strong> it points to (it goes to Trash, with
								Undo).
							</p>
							<div className="sync-actions">
								<button
									className="task-add-submit backup-now"
									onClick={() => {
										setMenuOpen(false);
										removeAndDelete();
									}}
								>
									Remove &amp; delete note
								</button>
								<button
									className="task-add-submit backup-now"
									onClick={() => {
										setMenuOpen(false);
										deleteNode();
									}}
								>
									Remove block only
								</button>
								<button
									className="task-add-submit backup-now"
									onClick={() => setMenuOpen(false)}
								>
									Cancel
								</button>
							</div>
						</div>
					</div>
				</div>
			)}
		</NodeViewWrapper>
	);
}
