import { useState, useEffect } from 'react';
import { X, CloudUpload, CloudDownload } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useToast } from '../toast.jsx';

export default function SyncManager({ onClose }) {
	const toast = useToast();
	const [token, setToken] = useState('');
	const [gistId, setGistId] = useState('');
	const [savedGist, setSavedGist] = useState('');
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		api.getSyncConfig()
			.then((cfg) => {
				setGistId(cfg.gistId || '');
				setSavedGist(cfg.gistId || '');
			})
			.catch(() => {});
	}, []);

	async function saveConfig() {
		setBusy(true);
		try {
			await api.saveSyncConfig({ token: token.trim(), gistId: gistId.trim() });
			setSavedGist(gistId.trim());
			toast('Sync settings saved', 'success');
		} catch (err) {
			toast(`Save failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	async function push() {
		setBusy(true);
		try {
			const r = await api.syncPush();
			setGistId(r.gistId);
			setSavedGist(r.gistId);
			toast('Pushed to gist', 'success');
		} catch (err) {
			toast(`Push failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	async function pull() {
		setBusy(true);
		try {
			const r = await api.syncPull();
			toast(r.message, 'success');
			dispatchEntityChanged();
			window.location.reload();
		} catch (err) {
			toast(`Pull failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Sync</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body sync-body">
					<p className="sync-desc">
						Back up your workspace to a private GitHub Gist and restore it from
						anywhere. Needs a classic PAT with the <code>gist</code> scope.
					</p>
					<label className="sync-label">GitHub token (classic PAT, gist scope)</label>
					<input
						className="sync-input"
						type="password"
						value={token}
						placeholder="ghp_…"
						onChange={(e) => setToken(e.target.value)}
					/>
					<label className="sync-label">Gist ID (optional — auto-created on push)</label>
					<input
						className="sync-input"
						value={gistId}
						placeholder="e.g. 1a2b3c4d…"
						onChange={(e) => setGistId(e.target.value)}
					/>
					{savedGist && <div className="sync-status">Linked gist: {savedGist}</div>}
					<div className="sync-actions">
						<button
							className="task-add-submit backup-now"
							onClick={saveConfig}
							disabled={busy}
						>
							Save settings
						</button>
						<button
							className="task-add-submit backup-now"
							onClick={push}
							disabled={busy}
						>
							<CloudUpload size={14} /> Push to gist
						</button>
						<button
							className="task-add-submit backup-now"
							onClick={pull}
							disabled={busy}
						>
							<CloudDownload size={14} /> Pull &amp; restore
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
