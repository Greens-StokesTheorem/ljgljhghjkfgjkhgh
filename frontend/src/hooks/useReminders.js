import { useEffect, useRef } from 'react';
import { api } from '../api.js';

function parseDue(str) {
	if (!str) return null;
	if (str.includes('T')) return new Date(str);
	const [y, m, d] = str.split('-').map(Number);
	if (!y || !m || !d) return null;
	return new Date(y, m - 1, d);
}

// Fires native notifications for due-today/overdue tasks and remind_at times.
export default function useReminders(enabled) {
	const notifiedRef = useRef(new Set());
	useEffect(() => {
		try {
			notifiedRef.current = new Set(
				JSON.parse(localStorage.getItem('ss-reminders-notified') || '[]'),
			);
		} catch {}
	}, []);

	useEffect(() => {
		if (!enabled) return;
		if (!('Notification' in window)) return;

		let cancelled = false;
		async function check() {
			try {
				const list = await api.getReminders();
				if (cancelled) return;
				const now = new Date();
				const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
				for (const e of list) {
					if (e.completed) continue;
					let fire = false;
					let label = '';
					if (e.remind_at) {
						const at = new Date(e.remind_at);
						if (
							!isNaN(at) &&
							at <= now &&
							at.getTime() > now.getTime() - 10 * 60 * 1000
						) {
							fire = true;
							label = `Reminder: ${e.title}`;
						}
					} else if (e.due_date) {
						const due = parseDue(e.due_date);
						if (due && !isNaN(due) && due.getTime() < today.getTime() + 86400000) {
							const overdue = due.getTime() < today.getTime();
							fire = true;
							label = `${overdue ? 'Overdue' : 'Due today'}: ${e.title}`;
						}
					}
					if (!fire) continue;
					const key = `${e.id}:${e.remind_at || e.due_date}`;
					if (notifiedRef.current.has(key)) continue;
					notifiedRef.current.add(key);
					try {
						// Keep every notified key: trimming to the last 200 made
						// older overdue items re-notify after every reload.
						localStorage.setItem(
							'ss-reminders-notified',
							JSON.stringify([...notifiedRef.current]),
						);
					} catch {}
					const opts = { body: label };
					try {
						const reg = await navigator.serviceWorker?.getRegistration?.();
						if (reg) reg.showNotification('SyncedSpace', opts);
						else new Notification('SyncedSpace', opts);
					} catch {
						try {
							new Notification('SyncedSpace', opts);
						} catch {}
					}
				}
			} catch {}
		}
		if (Notification.permission === 'granted') check();
		const t = setInterval(() => {
			if (Notification.permission === 'granted') check();
		}, 60000);
		return () => {
			cancelled = true;
			clearInterval(t);
		};
	}, [enabled]);
}
