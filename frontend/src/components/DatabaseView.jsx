import { useState, useEffect, useMemo } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import { X } from 'lucide-react';
import { api } from '../api.js';
import useEntityRefresh from '../hooks/useEntityRefresh.js';
import useContentPatches from '../hooks/useContentPatches.js';

function fmtDate(str) {
	if (!str) return '';
	return new Date(str).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	});
}

export default function DatabaseViewComponent({ node, deleteNode, onNavigate }) {
	const [rawEntities, setEntities] = useState([]);
	// Content-only saves patch the matching row's updated_at locally and re-sort
	// (active tab updates immediately; hidden tab merges on its activation render).
	const {
		merged: entities,
		onContentOnly,
		mergeFetched,
	} = useContentPatches(rawEntities, { withContent: false });

	useEffect(() => {
		let cancelled = false;
		api.getEntities({ type: 'note' })
			.then((data) => !cancelled && setEntities(mergeFetched(data)))
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [mergeFetched]);

	// Metadata changes / deletes still refetch immediately; content-only saves
	// are handled locally via the summary (no whole-list refetch).
	const refresh = () => {
		api.getEntities({ type: 'note' })
			.then((data) => setEntities(mergeFetched(data)))
			.catch(() => {});
	};
	useEntityRefresh(refresh, { onContentOnly });

	// Same order as the server list (position ASC, updated_at DESC), recomputed
	// locally after a content-only patch moves a row's updated_at.
	const shown = useMemo(() => {
		const ordered = [...entities].sort((a, b) => {
			const pa = a.position ?? -Infinity;
			const pb = b.position ?? -Infinity;
			if (pa !== pb) return pa - pb;
			const au = a.updated_at || '';
			const bu = b.updated_at || '';
			return bu < au ? -1 : bu > au ? 1 : 0;
		});
		return ordered.slice(0, 30);
	}, [entities]);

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
