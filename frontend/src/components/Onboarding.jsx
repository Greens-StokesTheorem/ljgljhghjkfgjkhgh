import { useState } from 'react';
import { api } from '../api.js';
import { dispatchEntityChanged } from '../events.js';

export default function Onboarding({ onDone }) {
	const [step, setStep] = useState(0);
	const [busy, setBusy] = useState(false);

	async function seed() {
		setBusy(true);
		try {
			const sample = [
				{
					type: 'note',
					title: 'Welcome to SyncedSpace',
					content: JSON.stringify({
						type: 'doc',
						content: [
							{
								type: 'heading',
								attrs: { level: 1 },
								content: [{ type: 'text', text: 'Welcome 👋' }],
							},
							{
								type: 'paragraph',
								content: [
									{
										type: 'text',
										text: 'Everything lives locally. Type / for blocks, @ or [[ to link pages, and use the sidebar to organize your pages.',
									},
								],
							},
							{
								type: 'taskList',
								content: [
									{
										type: 'taskItem',
										attrs: { checked: false },
										content: [
											{
												type: 'paragraph',
												content: [
													{
														type: 'text',
														text: 'Create your first note',
													},
												],
											},
										],
									},
									{
										type: 'taskItem',
										attrs: { checked: false },
										content: [
											{
												type: 'paragraph',
												content: [
													{
														type: 'text',
														text: 'Try a template from the + menu',
													},
												],
											},
										],
									},
								],
							},
						],
					}),
					icon: '👋',
				},
				{
					type: 'note',
					title: 'Ideas',
					icon: '💡',
				},
			];
			for (const s of sample) await api.createEntity(s);
			await api.updateSettings({ onboarding_done: 'true' });
			dispatchEntityChanged();
		} catch {}
		setBusy(false);
		onDone();
	}

	async function skip() {
		await api.updateSettings({ onboarding_done: 'true' }).catch(() => {});
		onDone();
	}

	return (
		<div className="onboarding-overlay">
			<div className="onboarding-card">
				{step === 0 ? (
					<>
						<h1>Welcome to SyncedSpace</h1>
						<p>
							Your local workspace for notes, tasks, and calendars — with
							bidirectional linking.
						</p>
						<div className="onboarding-actions">
							<button
								className="btn btn-primary"
								onClick={() => {
									setStep(1);
								}}
							>
								Continue
							</button>
							<button className="btn btn-ghost" onClick={skip}>
								Skip
							</button>
						</div>
					</>
				) : (
					<>
						<h1>Get started</h1>
						<p>Seed a small sample workspace to explore, or start empty.</p>
						<div className="onboarding-actions">
							<button className="btn btn-primary" onClick={seed} disabled={busy}>
								{busy ? 'Creating…' : 'Seed sample workspace'}
							</button>
							<button className="btn btn-ghost" onClick={skip}>
								Start empty
							</button>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
