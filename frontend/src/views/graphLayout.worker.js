import { layoutGraph } from './graphLayout.js';

// Runs graphLayout.js off the main thread so large graphs never freeze the UI.
self.onmessage = (e) => {
	const msg = e.data;
	if (!msg || msg.type !== 'layout') return;
	const { id, n, edgeSrc, edgeDst } = msg;
	const res = layoutGraph(n, edgeSrc, edgeDst);
	self.postMessage({ type: 'layout', id, n, x: res.x, y: res.y, iterations: res.iterations }, [
		res.x.buffer,
		res.y.buffer,
	]);
};
