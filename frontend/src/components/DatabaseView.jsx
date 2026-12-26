import { useState, useEffect } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import { X } from 'lucide-react';
import { api } from '../api.js';
import { onEntityChanged } from '../events.js';

function fmtDate(str) {
	if (!str) return '';
	return new Date(str).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	});
}

export default function DatabaseViewComponent({ node, deleteNode, onNavigate }) {
	const [entities, setEntities] = useState([]);

	useEffect(() => {
		let cancelled = false;
		api.getEntities({ type: 'note' })
			.then((data) => !cancelled && setEntities(data))
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(
		() =>
			onEntityChanged((e) => {
				if (e?.detail?.timelineOnly) return;
				api.getEntities({ type: 'note' })
					.then(setEntities)
					.catch(() => {});
			}),
		[],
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
