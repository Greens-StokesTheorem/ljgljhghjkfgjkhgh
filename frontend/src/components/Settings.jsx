import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { api } from '../api.js';
import { useToast } from '../toast.jsx';
import { dispatchEntityChanged } from '../events.js';

const FONT_SIZES = { small: '14px', medium: '16px', large: '19px' };

export default function Settings({ onClose, onRemindersChanged }) {
	const toast = useToast();
	const [settings, setSettings] = useState({});
	const [vaultPath, setVaultPath] = useState('');
	const [busy, setBusy] = useState(false);
	const [ai, setAi] = useState({ baseUrl: '', model: '', configured: false });
	const [aiKey, setAiKey] = useState('');
	const [aiBusy, setAiBusy] = useState(false);

	useEffect(() => {
		api.getSettings()
			.then(setSettings)
			.catch(() => {});
		api.vaultConfig()
			.then((c) => setVaultPath(c.path || ''))
			.catch(() => {});
		api.getAiConfig()
			.then((c) =>
				setAi({
					baseUrl: c.baseUrl || '',
					model: c.model || '',
					configured: !!c.configured,
				}),
			)
			.catch(() => {});
	}, []);

	async function saveAi() {
		setAiBusy(true);
		try {
			const next = await api.saveAiConfig({
				baseUrl: ai.baseUrl.trim(),
				model: ai.model.trim(),
				apiKey: aiKey.trim(),
			});
			setAi({
				baseUrl: next.baseUrl || '',
				model: next.model || '',
				configured: !!next.configured,
			});
			setAiKey('');
			toast('AI settings saved', 'success');
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
		}
		setAiBusy(false);
	}

	function applyFontSize(size) {
		document.documentElement.style.fontSize = FONT_SIZES[size] || FONT_SIZES.medium;
	}
	useEffect(() => {
		applyFontSize(settings.font_size || 'medium');
	}, [settings.font_size]);

	async function set(k, v) {
		const next = { ...settings, [k]: v };
		setSettings(next);
		try {
			await api.updateSettings({ [k]: v });
			if (k === 'reminders_enabled') onRemindersChanged?.(v === 'true');
		} catch {}
		if (k === 'reminders_enabled' && v === 'true') {
			if ('Notification' in window && Notification.permission !== 'granted') {
				Notification.requestPermission().catch(() => {});
			}
		}
	}

	async function saveVault() {
		setBusy(true);
		try {
			await api.saveVaultConfig(vaultPath.trim());
			toast('Vault folder saved', 'success');
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}
	async function vaultExport() {
		setBusy(true);
		try {
			const r = await api.vaultExport();
			toast(`Exported ${r.written} notes to the vault`, 'success');
		} catch (err) {
			toast(`Export failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}
	async function vaultImport() {
		setBusy(true);
		try {
			const r = await api.vaultImport();
			toast(`Imported ${r.imported}, updated ${r.updated}`, 'success');
			dispatchEntityChanged();
		} catch (err) {
			toast(`Import failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Settings</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body settings-body">
					<section className="settings-group">
						<h3>Appearance</h3>
						<div className="settings-row">
							<span>Font size</span>
							<select
								value={settings.font_size || 'medium'}
								onChange={(e) => set('font_size', e.target.value)}
							>
								<option value="small">Small</option>
								<option value="medium">Medium</option>
								<option value="large">Large</option>
							</select>
						</div>
					</section>

					<section className="settings-group">
						<h3>Defaults</h3>
						<div className="settings-row">
							<span>Default Notes view</span>
							<select
								value={settings.default_notes_view || 'grid'}
								onChange={(e) => set('default_notes_view', e.target.value)}
							>
								<option value="grid">Grid</option>
								<option value="list">List</option>
								<option value="table">Table</option>
								<option value="gallery">Gallery</option>
							</select>
						</div>
						<div className="settings-row">
							<span>Reminders (notifications)</span>
							<input
								type="checkbox"
								checked={settings.reminders_enabled === 'true'}
								onChange={(e) =>
									set('reminders_enabled', e.target.checked ? 'true' : 'false')
								}
							/>
						</div>
					</section>

					<section className="settings-group">
						<h3>AI (optional)</h3>
						<p className="settings-help">
							Powers <strong>Ask your workspace</strong> and AI-generated flashcards.
							Any OpenAI-compatible endpoint works (OpenAI, OpenRouter, Groq, or a
							local Ollama server at <code>http://localhost:11434/v1</code>). The key
							is stored on your backend in <code>backend/ai-config.json</code> and
							never sent to the browser.
						</p>
						<div className="settings-row">
							<span>Base URL</span>
							<input
								className="sync-input"
								value={ai.baseUrl}
								placeholder="https://api.openai.com/v1"
								onChange={(e) => setAi((a) => ({ ...a, baseUrl: e.target.value }))}
							/>
						</div>
						<div className="settings-row">
							<span>Model</span>
							<input
								className="sync-input"
								value={ai.model}
								placeholder="gpt-4o-mini"
								onChange={(e) => setAi((a) => ({ ...a, model: e.target.value }))}
							/>
						</div>
						<div className="settings-row">
							<span>API key</span>
							<input
								className="sync-input"
								type="password"
								value={aiKey}
								placeholder={
									ai.configured
										? '•••••••• (configured — leave blank to keep)'
										: 'sk-…'
								}
								onChange={(e) => setAiKey(e.target.value)}
							/>
						</div>
						<div className="sync-actions">
							<button
								className="task-add-submit backup-now"
								onClick={saveAi}
								disabled={aiBusy}
							>
								{aiBusy ? 'Saving…' : 'Save AI settings'}
							</button>
							<span className="settings-help" style={{ alignSelf: 'center' }}>
								{ai.configured ? 'Connected' : 'Not configured'}
							</span>
						</div>
					</section>

					<section className="settings-group">
						<h3>Markdown vault</h3>
						<p className="settings-help">
							Sync your notes to a local folder of <code>.md</code> files so other
							tools can read them.
						</p>
						<input
							className="sync-input"
							value={vaultPath}
							placeholder="/path/to/vault-folder"
							onChange={(e) => setVaultPath(e.target.value)}
						/>
						<div className="sync-actions">
							<button
								className="task-add-submit backup-now"
								onClick={saveVault}
								disabled={busy}
							>
								Save folder
							</button>
							<button
								className="task-add-submit backup-now"
								onClick={vaultExport}
								disabled={busy}
							>
								Export to folder
							</button>
							<button
								className="task-add-submit backup-now"
								onClick={vaultImport}
								disabled={busy}
							>
								Import from folder
							</button>
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}
