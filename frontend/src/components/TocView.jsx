import { useState, useEffect } from 'react';
import { NodeViewWrapper } from '@tiptap/react';
import { X } from 'lucide-react';

export default function TocView({ editor, deleteNode }) {
	const [headings, setHeadings] = useState([]);

	useEffect(() => {
		function update() {
			const hs = [];
			editor.state.doc.descendants((node) => {
				if (node.type.name === 'heading') {
					hs.push({ level: node.attrs?.level || 1, text: node.textContent });
				}
			});
			setHeadings(hs);
		}
		update();
		editor.on('update', update);
		return () => editor.off('update', update);
	}, [editor]);

	return (
		<NodeViewWrapper className="toc-block">
			<div className="toc-block-header">
				<span className="toc-block-title">Table of contents</span>
				<button
					className="database-block-delete"
					title="Remove"
					onClick={() => deleteNode()}
				>
					<X size={12} />
				</button>
			</div>
			{headings.length === 0 ? (
				<div className="toc-empty">No headings yet.</div>
			) : (
				<ul className="toc-list">
					{headings.map((h, i) => (
						<li key={i} style={{ paddingLeft: `${(h.level - 1) * 0.9}rem` }}>
							{h.text || 'Heading'}
						</li>
					))}
				</ul>
			)}
		</NodeViewWrapper>
	);
}
