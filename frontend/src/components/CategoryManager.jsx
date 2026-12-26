import { useState, useEffect, useRef } from 'react';
import { X, Plus, Pencil, Trash2, Check, AlertTriangle } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { HUES, toHslFixed, catColor } from '../color.js';

// Category picker: a row of fixed HSL hues. Saturation/lightness are NOT
// stored — they're pinned per theme at render time (see color.js), so every
// hue stays on-brand in light and dark mode.
const CAT_COLORS = HUES.map((h) => toHslFixed(h));

export default function CategoryManager({ onClose }) {
	const [categories, setCategories] = useState([]);
	const [loading, setLoading] = useState(true);
	const [editingId, setEditingId] = useState(null);
	const [editName, setEditName] = useState('');
	const [colorPickerId, setColorPickerId] = useState(null);
	const [adding, setAdding] = useState(false);
	const [newName, setNewName] = useState('');
	const [newColor, setNewColor] = useState(CAT_COLORS[0]);
	const [saving, setSaving] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(null);
	const inputRef = useRef(null);
	const addRef = useRef(null);
	const newRef = useRef(null);

	useEffect(() => {
		api.getCategories()
			.then(setCategories)
			.catch(() => {})
			.finally(() => setLoading(false));
	}, []);

	useEffect(() => {
		if (editingId && inputRef.current) inputRef.current.focus();
	}, [editingId]);

	useEffect(() => {
		if (adding && addRef.current) addRef.current.focus();
	}, [adding]);

	async function handleRename(id) {
		if (!editName.trim()) {
			setEditingId(null);
			return;
		}
		setSaving(true);
		try {
			await api.updateCategory(id, { name: editName.trim() });
			setCategories((prev) =>
				prev.map((c) => (c.id === id ? { ...c, name: editName.trim() } : c)),
			);
			dispatchEntityChanged();
		} catch {}
		setSaving(false);
		setEditingId(null);
	}

	async function handleColorChange(id, color) {
		const cat = categories.find((c) => c.id === id);
		if (!cat) return;
		setSaving(true);
		try {
			await api.updateCategory(id, { name: cat.name, color });
			setCategories((prev) => prev.map((c) => (c.id === id ? { ...c, color } : c)));
			dispatchEntityChanged();
		} catch {}
		setSaving(false);
		setColorPickerId(null);
	}

	async function handleDelete(id) {
		setSaving(true);
		try {
			await api.deleteCategory(id);
			setCategories((prev) => prev.filter((c) => c.id !== id));
			setConfirmDelete(null);
			dispatchEntityChanged();
		} catch {}
		setSaving(false);
	}

	async function handleAdd() {
		if (!newName.trim()) return;
		setSaving(true);
		try {
			const cat = await api.createCategory({ name: newName.trim(), color: newColor });
			setCategories((prev) => [...prev, cat]);
			setNewName('');
			setNewColor(CAT_COLORS[0]);
			setAdding(false);
			dispatchEntityChanged();
		} catch {}
		setSaving(false);
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Manage Categories</h2>
					<button className="overlay-close-btn" onClick={onClose} disabled={saving}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body">
					{loading ? (
						<div className="loading">Loading categories...</div>
					) : (
						<div className="cat-manager-list">
							{categories.map((cat) => (
								<div key={cat.id} className="cat-manager-row">
									<div className="cat-manager-color-wrap">
										<button
											className="cat-manager-dot"
											style={{ background: catColor(cat) }}
											onClick={() =>
												setColorPickerId(
													colorPickerId === cat.id ? null : cat.id,
												)
											}
											disabled={saving}
										/>
										{colorPickerId === cat.id && (
											<div className="cat-manager-color-popover">
												{CAT_COLORS.map((clr) => (
													<button
														key={clr}
														className="cat-manager-swatch"
														style={{ background: clr }}
														onClick={() =>
															handleColorChange(cat.id, clr)
														}
													/>
												))}
											</div>
										)}
									</div>

									{editingId === cat.id ? (
										<input
											ref={inputRef}
											className="cat-manager-input"
											value={editName}
											onChange={(e) => setEditName(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === 'Enter') handleRename(cat.id);
												if (e.key === 'Escape') setEditingId(null);
											}}
											onBlur={() => handleRename(cat.id)}
										/>
									) : (
										<span
											className="cat-manager-name"
											onClick={() => {
												setEditingId(cat.id);
												setEditName(cat.name);
											}}
										>
											{cat.name}
										</span>
									)}

									<button
										className="cat-manager-rename"
										onClick={() => {
											setEditingId(cat.id);
											setEditName(cat.name);
											setColorPickerId(null);
										}}
										title="Rename"
									>
										<Pencil size={12} />
									</button>

									{confirmDelete === cat.id ? (
										<div className="cat-manager-confirm">
											<AlertTriangle size={12} />
											<button
												className="cat-manager-confirm-yes"
												onClick={() => handleDelete(cat.id)}
												disabled={saving}
											>
												<Check size={12} />
											</button>
											<button
												className="cat-manager-confirm-no"
												onClick={() => setConfirmDelete(null)}
												disabled={saving}
											>
												<X size={12} />
											</button>
										</div>
									) : (
										<button
											className="cat-manager-delete"
											onClick={() => setConfirmDelete(cat.id)}
											title="Delete"
										>
											<Trash2 size={12} />
										</button>
									)}
								</div>
							))}
						</div>
					)}

					{adding ? (
						<div className="cat-manager-add-form">
							<button
								className="cat-manager-dot"
								style={{ background: newColor }}
								onClick={() => {
									const idx = CAT_COLORS.indexOf(newColor);
									setNewColor(CAT_COLORS[(idx + 1) % CAT_COLORS.length]);
								}}
							/>
							<input
								ref={addRef}
								className="cat-manager-input"
								placeholder="Category name..."
								value={newName}
								onChange={(e) => setNewName(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') handleAdd();
									if (e.key === 'Escape') {
										setAdding(false);
										setNewName('');
									}
								}}
							/>
							<button
								className="cat-manager-add-btn"
								onClick={handleAdd}
								disabled={saving || !newName.trim()}
							>
								Add
							</button>
							<button
								className="cat-manager-cancel"
								onClick={() => {
									setAdding(false);
									setNewName('');
								}}
								disabled={saving}
							>
								Cancel
							</button>
						</div>
					) : (
						<button className="cat-manager-add-trigger" onClick={() => setAdding(true)}>
							<Plus size={14} />
							Add category
						</button>
					)}
				</div>
			</div>
		</div>
	);
}
