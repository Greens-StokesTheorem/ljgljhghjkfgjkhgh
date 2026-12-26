import { Component } from 'react';

export default class ErrorBoundary extends Component {
	constructor(props) {
		super(props);
		this.state = { error: null };
	}

	static getDerivedStateFromError(error) {
		return { error };
	}

	componentDidCatch(error, info) {
		console.error(`[ErrorBoundary] ${this.props.label || 'section'} crashed:`, error, info);
	}

	handleReset = () => this.setState({ error: null });

	handleReload = () => window.location.reload();

	async handleDownload() {
		try {
			const res = await fetch('/api/export', { cache: 'no-store' });
			const data = await res.json();
			const blob = new Blob([JSON.stringify(data, null, 2)], {
				type: 'application/json',
			});
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = `syncedspace-export-${new Date().toISOString().slice(0, 10)}.json`;
			a.click();
			URL.revokeObjectURL(url);
		} catch {}
	}

	render() {
		if (this.state.error) {
			return (
				<div className="error-boundary" role="alert">
					<div className="error-boundary-icon">!</div>
					<div className="error-boundary-title">Something went wrong</div>
					<div className="error-boundary-label">
						{this.props.label || 'This part of the app'} couldn't be shown.
					</div>
					<pre className="error-boundary-msg">
						{String(this.state.error?.message || this.state.error)}
					</pre>
					<div className="error-boundary-actions">
						<button className="btn" onClick={this.handleReset}>
							Try again
						</button>
						<button className="btn" onClick={this.handleReload}>
							Reload app
						</button>
						<button className="btn btn-danger" onClick={this.handleDownload}>
							Download data
						</button>
					</div>
				</div>
			);
		}
		return this.props.children;
	}
}
