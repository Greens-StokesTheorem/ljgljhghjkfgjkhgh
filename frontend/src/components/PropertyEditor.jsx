import { useState, useEffect, useRef } from 'react';
import { Plus, X, ChevronDown } from 'lucide-react';

function guessType(v) {
	if (v === 'true' || v === 'false') return 'checkbox';
	if (v === '' || v === null || v === undefined) return 'text';
	if (/^\d{4}-\d{2}-\d{2}/.test(String(v))) return 'date';
	if (!isNaN(Number(v))) return 'number';
	return 'text';
}

export default function PropertyEditor({ props: initialProps = {}, onChange }) {
	const [props, setProps] = useState(initialProps);
	const [drafts, setDrafts] = useState({});
	const [open, setOpen] = useState(false);
	const [adding, setAdding] = useState(false);
	const [newKey, setNewKey] = useState('');
	const [newVal, setNewVal] = useState('');
	const keyRef = useRef(null);

	useEffect(() => {
		setProps(initialProps);
	}, [initialProps]);

	useEffect(() => {
		if (adding && keyRef.current) keyRef.current.focus();
	}, [adding]);

	function commit(next) {
		setProps(next);
		onChange(next);
	}

	function setDraft(key, value) {
		setDrafts((d) => ({ ...d, [key]: value }));
	}

	function commitRow(key) {
		if (!(key in drafts)) return;
		commit({ ...props, [key]: drafts[key] });
		setDrafts((d) => {
			const next = { ...d };
			delete next[key];
			return next;
		});
	}

	function removeProp(key) {
		const next = { ...props };
		delete next[key];
		commit(next);
	}

	function addProp() {
		const key = newKey.trim();
		if (!key) return;
		commit({ ...props, [key]: newVal.trim() });
		setNewKey('');
		setNewVal('');
		setAdding(false);
	}

	const keys = Object.keys(props);

	return (
		<div className="prop-editor">
			<div className="prop-editor-header" onClick={() => setOpen(!open)}>
				<span className={`prop-editor-chev${open ? ' open' : ''}`}>
					<ChevronDown size={12} />
				</span>
				<span className="prop-editor-title">
					Properties{keys.length > 0 && ` (${keys.length})`}
				</span>
				<button
					className="prop-add-btn"
					title="Add property"
					onClick={(e) => {
						e.stopPropagation();
						setAdding(!adding);
						setOpen(true);
					}}
				>
					<Plus size={12} /> Add
				</button>
			</div>
			{open && (
				<div className="prop-editor-body">
					{keys.length === 0 && !adding && (
						<div className="prop-editor-empty">
							No properties yet. Track custom fields like Course, Due date, or Status.
						</div>
					)}
					{adding && (
						<div className="prop-row prop-row-add">
							<input
								ref={keyRef}
								className="prop-input prop-key-input"
								placeholder="Property name"
								value={newKey}
								onChange={(e) => setNewKey(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') addProp();
									if (e.key === 'Escape') setAdding(false);
								}}
							/>
							<input
								className="prop-input"
								placeholder="Value"
								value={newVal}
								onChange={(e) => setNewVal(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === 'Enter') addProp();
								}}
							/>
							<button className="prop-row-add-btn" onClick={addProp}>
								Add
							</button>
							<button className="prop-row-cancel" onClick={() => setAdding(false)}>
								Cancel
							</button>
						</div>
					)}
					{keys.map((key) => {
						const value = key in drafts ? drafts[key] : props[key];
						const type = guessType(value);
						return (
							<div key={key} className="prop-row">
								<span className="prop-key" title={key}>
									{key}
								</span>
								{type === 'checkbox' ? (
									<label className="prop-checkbox">
										<input
											type="checkbox"
											checked={value === 'true'}
											onChange={(e) =>
												commit({
													...props,
													[key]: e.target.checked ? 'true' : 'false',
												})
											}
										/>
										<span className="detail-checkbox-visual" />
									</label>
								) : type === 'date' ? (
									<input
										className="prop-input"
										type="date"
										value={value}
										onChange={(e) => setDraft(key, e.target.value)}
										onBlur={() => commitRow(key)}
									/>
								) : type === 'number' ? (
									<input
										className="prop-input"
										type="number"
										value={value}
										onChange={(e) => setDraft(key, e.target.value)}
										onBlur={() => commitRow(key)}
										onKeyDown={(e) => {
											if (e.key === 'Enter') e.currentTarget.blur();
										}}
									/>
								) : (
									<input
										className="prop-input"
										type="text"
										value={value}
										onChange={(e) => setDraft(key, e.target.value)}
										onBlur={() => commitRow(key)}
										onKeyDown={(e) => {
											if (e.key === 'Enter') e.currentTarget.blur();
										}}
									/>
								)}
								<button
									className="prop-row-remove"
									title="Remove property"
									onClick={() => removeProp(key)}
								>
									<X size={12} />
								</button>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
