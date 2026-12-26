import { useState, useEffect, useCallback } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useToast } from '../toast.jsx';

// Editor panel for QuickNote. Split out so the TipTap editor bundle is only
// fetched/initialised when the user actually opens QuickNote.
export default function QuickNotePanel({ open, onClose }) {
	const toast = useToast();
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
			onClose();
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
			// Keep the note open so the text isn't lost
		} finally {
			setSaving(false);
		}
	}, [editor, saving, inboxId, onClose, toast]);

	function handleKeyDown(e) {
		if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Enter') {
			e.preventDefault();
			handleSave();
		}
	}

	if (!open) return null;

	return (
		<div className="quick-note-panel" onKeyDown={handleKeyDown}>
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
	);
}
