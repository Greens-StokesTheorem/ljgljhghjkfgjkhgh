import { useState, useEffect, useRef } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import { X } from 'lucide-react';
import { api } from '../api.js';
import { applyEntityPatch } from '../events.js';
import useEntityChange from '../hooks/useEntityChange.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function fmtDate(str) {
	if (!str) return '';
	return new Date(str).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	});
}

export default function DatabaseViewComponent({ node, deleteNode, onNavigate }) {
	const [entities, setEntities] = useState([]);
	const changeVersionRef = useRef(0);
	const mountedRef = useRef(true);

	useEffect(
		() => () => {
			mountedRef.current = false;
		},
		[],
	);

	const refresh = () => {
		const version = changeVersionRef.current;
		api.getEntities({ type: 'note' })
			.then((data) => {
				if (!mountedRef.current) return;
				if (changeVersionRef.current !== version) {
					refresh();
					return;
				}
				setEntities(data);
			})
			.catch(() => {});
	};

	useEffect(() => {
		mountedRef.current = true;
		refresh();
	}, []);

	// Scoped metadata events patch the one row locally (title/icon/type/
	// updated_at); rows entering/leaving the notebook-style list do so through
	// the updated entity in the event. Content-only autosaves don't change the
	// displayed columns, so they're skipped rather than refetching every note.
	useEntityChange(
		(detail, kind) => {
			if (kind === 'patch') {
				setEntities((prev) =>
					applyEntityPatch(prev, detail, {
						upsert: true,
						accept: (e) => e.type === 'note' && !DATE_RE.test(e.title || ''),
					}),
				);
			}
			return true;
		},
		refresh,
		changeVersionRef,
	);

	const shown = entities.slice(0, 30);

	return (
		<NodeViewWrapper className="database-block" data-database-view="">
			<div className="database-block-header">
				<span className="database-block-title">
					Database · {entities.length} note{entities.length === 1 ? '' : 's'}
				</span>
				<button
					className="database-block-delete"
					title="Remove block"
					onClick={() => deleteNode()}
				>
					<X size={12} />
				</button>
			</div>
			<table className="database-table">
				<thead>
					<tr>
						<th>Title</th>
						<th>Type</th>
						<th>Updated</th>
					</tr>
				</thead>
				<tbody>
					{shown.length === 0 ? (
						<tr>
							<td className="database-empty" colSpan={3}>
								No notes yet.
							</td>
						</tr>
					) : (
						shown.map((e) => (
							<tr
								key={e.id}
								onClick={(ev) =>
									onNavigate?.(e.id, e.title, e.type || 'note', null, ev.shiftKey)
								}
							>
								<td>
									{e.icon ? (
										<span className="note-card-icon">{e.icon}</span>
									) : null}
									{e.title}
								</td>
								<td>{e.type}</td>
								<td>{fmtDate(e.updated_at)}</td>
							</tr>
						))
					)}
				</tbody>
			</table>
		</NodeViewWrapper>
	);
}
