import { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Pause, Square, Timer } from 'lucide-react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';
import { useToast } from '../toast.jsx';

function formatClock(totalSeconds) {
	const s = Math.max(0, Math.floor(totalSeconds));
	const m = Math.floor(s / 60);
	return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export default function FocusTimer({ open, onToggle }) {
	const toast = useToast();
	const [preset, setPreset] = useState('25');
	const [customMinutes, setCustomMinutes] = useState('30');
	const [active, setActive] = useState(false);
	const [running, setRunning] = useState(false);
	const [elapsed, setElapsed] = useState(0);
	const [todayMinutes, setTodayMinutes] = useState(null);
	const sessionRef = useRef(null);
	const elapsedRef = useRef(0);

	useEffect(() => {
		elapsedRef.current = elapsed;
	}, [elapsed]);

	useEffect(() => {
		if (!running) return undefined;
		const iv = setInterval(() => setElapsed((s) => s + 1), 1000);
		return () => clearInterval(iv);
	}, [running]);

	const refreshStats = useCallback(() => {
		api.getFocusStats()
			.then((s) => setTodayMinutes(Math.round(s.todayMinutes ?? 0)))
			.catch(() => {});
	}, []);

	useEffect(() => {
		refreshStats();
	}, [refreshStats]);

	async function start() {
		try {
			const session = await api.startFocus();
			sessionRef.current = session.id;
		} catch (err) {
			toast(`Could not start focus session: ${err.message}`, 'error');
			return;
		}
		setElapsed(0);
		setActive(true);
		setRunning(true);
	}

	function pause() {
		setRunning(false);
	}

	function resume() {
		setRunning(true);
	}

	async function stop() {
		setRunning(false);
		const seconds = elapsedRef.current;
		const sessionId = sessionRef.current;
		sessionRef.current = null;
		setActive(false);
		setElapsed(0);
		if (!sessionId) return;
		try {
			await api.stopFocus(sessionId, seconds);
			toast(`Focus session logged — ${Math.max(1, Math.round(seconds / 60))} min`, 'success');
			dispatchEntityChanged();
			refreshStats();
		} catch (err) {
			toast(`Could not save session: ${err.message}`, 'error');
		}
	}

	const targetSeconds =
		preset === 'custom'
			? Math.max(1, parseInt(customMinutes, 10) || 30) * 60
			: parseInt(preset, 10) * 60;
	const overtime = active && elapsed >= targetSeconds;

	return (
		<div className="focus-timer">
			{open && (
				<div className="focus-popover">
					<div className={`focus-clock${overtime ? ' overtime' : ''}`}>
						{overtime
							? `+${formatClock(elapsed - targetSeconds)}`
							: formatClock(targetSeconds - elapsed)}
					</div>
					<div className="focus-duration-row">
						<select
							className="focus-duration-select"
							value={preset}
							disabled={active}
							onChange={(e) => setPreset(e.target.value)}
						>
							<option value="25">25 min</option>
							<option value="50">50 min</option>
							<option value="custom">Custom</option>
						</select>
						{preset === 'custom' && (
							<input
								className="focus-custom-minutes"
								type="number"
								min="1"
								max="180"
								value={customMinutes}
								disabled={active}
								onChange={(e) => setCustomMinutes(e.target.value)}
								title="Minutes"
							/>
						)}
					</div>
					<div className="focus-buttons">
						{!active ? (
							<button className="focus-btn primary" onClick={start}>
								<Play size={13} />
								Start
							</button>
						) : running ? (
							<button className="focus-btn" onClick={pause}>
								<Pause size={13} />
								Pause
							</button>
						) : (
							<button className="focus-btn primary" onClick={resume}>
								<Play size={13} />
								Resume
							</button>
						)}
						<button className="focus-btn stop" onClick={stop} disabled={!active}>
							<Square size={12} />
							Stop
						</button>
					</div>
					<div className="focus-stats-line">
						today:{' '}
						{todayMinutes === null ? (
							<span className="focus-stats-dash">—</span>
						) : todayMinutes === 0 ? (
							'no focus yet'
						) : (
							`${todayMinutes}m`
						)}
					</div>
				</div>
			)}
			<button
				className={`focus-pill${active && running ? ' running' : ''}`}
				onClick={onToggle}
				title="Focus timer (Alt+F)"
			>
				<Timer size={16} strokeWidth={2} />
				{active ? formatClock(elapsed) : 'Focus'}
			</button>
		</div>
	);
}
