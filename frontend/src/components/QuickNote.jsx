import { useState, useEffect, useCallback } from 'react';
import { Plus, X } from 'lucide-react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useToast } from '../toast.jsx';

export default function QuickNote() {
	const toast = useToast();
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const [inboxId, setInboxId] = useState(null);

	useEffect(() => {
		api.getCategories()
			.then((cats) => {
				const inbox = cats.find((c) => c.name.toLowerCase() === 'inbox');
				if (inbox) setInboxId(inbox.id);
			})
			.catch(() => {});
	}, []);

	const editor = useEditor({
		extensions: [StarterKit],
		content: '',
		editorProps: {
			attributes: { class: 'quick-note-editor' },
		},
	});

	useEffect(() => {
		if (open && editor) {
			editor.commands.focus();
		}
		if (!open && editor && !editor.isEmpty) {
			editor.commands.clearContent();
		}
	}, [open, editor]);

	const handleSave = useCallback(async () => {
		if (!editor || saving) return;
		const text = editor.getText().trim();
		if (!text) return;

		setSaving(true);
		try {
			const title = text.split('\n')[0];
			await api.createEntity({
				type: 'note',
				title,
				content: JSON.stringify(editor.getJSON()),
				category_id: inboxId,
			});
			toast('Note saved', 'success');
			dispatchEntityChanged();
			editor.commands.clearContent();
			setOpen(false);
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
			// Keep the note open so the text isn't lost
		} finally {
			setSaving(false);
		}
	}, [editor, saving]);

	function handleKeyDown(e) {
		if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Enter') {
			e.preventDefault();
			handleSave();
		}
	}

	return (
		<div className="quick-note-overlay" onKeyDown={handleKeyDown}>
			{open && (
				<div className="quick-note-panel">
					<div className="quick-note-editor-wrapper">
						<EditorContent editor={editor} />
					</div>
					<div className="quick-note-footer">
						<span>Alt+Enter to save</span>
						<button className="quick-note-save" onClick={handleSave} disabled={saving}>
							{saving ? 'Saving...' : 'Save'}
						</button>
					</div>
				</div>
			)}
			<button
				className="quick-note-toggle"
				onClick={() => setOpen(!open)}
				title={open ? 'Close quick note' : 'New quick note'}
				aria-label={open ? 'Close quick note' : 'New quick note'}
			>
				{open ? <X size={20} /> : <Plus size={20} />}
			</button>
		</div>
	);
}
