import { useState, useEffect, useCallback } from 'react';
import { X, RotateCcw, Download, Plus } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useConfirm } from '../confirm.jsx';
import { useToast } from '../toast.jsx';

function fmtDate(ms) {
	return new Date(ms).toLocaleString('en-US', {
		month: 'short',
		day: 'numeric',
		year: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
	});
}

function fmtSize(bytes) {
	return bytes > 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${bytes} B`;
}

export default function BackupManager({ onClose }) {
	const [backups, setBackups] = useState([]);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const confirm = useConfirm();
	const toast = useToast();

	const load = useCallback(() => {
		api.getBackups()
			.then(setBackups)
			.catch(() => {})
			.finally(() => setLoading(false));
	}, []);
	useEffect(load, [load]);

	async function backupNow() {
		setBusy(true);
		try {
			const r = await api.createBackup();
			toast(`Backup saved (${r.file})`, 'success');
			await load();
		} catch (err) {
			toast(`Backup failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	async function restore(b) {
		const ok = await confirm(
			`Restore "${b.file}"? Current data will be replaced by this backup.`,
			{ title: 'Restore backup', confirmLabel: 'Restore' },
		);
		if (!ok) return;
		setBusy(true);
		try {
			await api.restoreBackup(b.file);
			toast('Backup restored', 'success');
			dispatchEntityChanged();
			window.location.reload();
		} catch (err) {
			toast(`Restore failed: ${err.message}`, 'error');
		}
		setBusy(false);
	}

	function download(b) {
		const a = document.createElement('a');
		a.href = `/api/backups/${b.file}`;
		a.download = b.file;
		a.click();
	}

	return (
		<div className="overlay" onClick={onClose}>
			<div className="overlay-modal" onClick={(e) => e.stopPropagation()}>
				<div className="overlay-header">
					<h2>Backups</h2>
					<button className="overlay-close-btn" onClick={onClose}>
						<X size={16} />
					</button>
				</div>
				<div className="overlay-body">
					<button
						className="task-add-submit backup-now"
						onClick={backupNow}
						disabled={busy}
					>
						<Plus size={14} /> Backup now
					</button>
					{loading ? (
						<div className="loading">Loading backups...</div>
					) : backups.length === 0 ? (
						<div className="empty-state">
							<div className="empty-state-icon">B</div>
							<div className="empty-state-text">
								No backups yet. Backups are created automatically on startup and
								daily.
							</div>
						</div>
					) : (
						<div className="backup-list">
							{backups.map((b) => (
								<div key={b.file} className="backup-row">
									<div className="backup-info">
										<div className="backup-name">{b.file}</div>
										<div className="backup-meta">
											{fmtDate(b.mtime)} · {fmtSize(b.size)}
										</div>
									</div>
									<div className="backup-actions">
										<button
											className="trash-btn"
											title="Restore"
											onClick={() => restore(b)}
										>
											<RotateCcw size={13} />
										</button>
										<button
											className="trash-btn"
											title="Download"
											onClick={() => download(b)}
										>
											<Download size={13} />
										</button>
									</div>
								</div>
							))}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
