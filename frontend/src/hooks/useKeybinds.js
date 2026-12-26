import { useEffect, useRef } from 'react';

const PAGE_MAP = {
	D: { page: 'dashboard', title: 'Dashboard', route: '/' },
	d: { page: 'dashboard', title: 'Dashboard', route: '/' },
	N: { page: 'notes', title: 'Notes', route: '/notes' },
	n: { page: 'notes', title: 'Notes', route: '/notes' },
	B: { page: 'board', title: 'Board', route: '/board' },
	b: { page: 'board', title: 'Board', route: '/board' },
	C: { page: 'calendar', title: 'Calendar', route: '/calendar' },
	c: { page: 'calendar', title: 'Calendar', route: '/calendar' },
	J: { page: 'daily', title: 'Daily', route: '/daily' },
	j: { page: 'daily', title: 'Daily', route: '/daily' },
	G: { page: 'graph', title: 'Graph', route: '/graph' },
	g: { page: 'graph', title: 'Graph', route: '/graph' },
	R: { page: 'review', title: 'Review', route: '/review' },
	r: { page: 'review', title: 'Review', route: '/review' },
	A: { page: 'agenda', title: 'Agenda', route: '/agenda' },
	a: { page: 'agenda', title: 'Agenda', route: '/agenda' },
	Y: { page: 'review', title: 'Flashcards', route: '/review?mode=browse' },
	y: { page: 'review', title: 'Flashcards', route: '/review?mode=browse' },
};

const PAGE_CODE_MAP = {
	KeyD: { page: 'dashboard', title: 'Dashboard', route: '/' },
	KeyN: { page: 'notes', title: 'Notes', route: '/notes' },
	KeyB: { page: 'board', title: 'Board', route: '/board' },
	KeyC: { page: 'calendar', title: 'Calendar', route: '/calendar' },
	KeyA: { page: 'agenda', title: 'Agenda', route: '/agenda' },
	KeyY: { page: 'review', title: 'Flashcards', route: '/review?mode=browse' },
	KeyJ: { page: 'daily', title: 'Daily', route: '/daily' },
	KeyG: { page: 'graph', title: 'Graph', route: '/graph' },
	KeyR: { page: 'review', title: 'Review', route: '/review' },
};

function currentTabID(tabs, activeTabId) {
	if (!tabs || tabs.length === 0 || !activeTabId) return 0;
	const idx = tabs.findIndex((t) => t.id === activeTabId);
	return idx === -1 ? 0 : idx;
}

export default function useKeybinds({
	navigate,
	pathname,
	tabs,
	activeTabId,
	activateTab,
	updateTab,
	closeTab,
	onToggleHelp,
	newDashboardTab,
	sidebarNavigate,
	onTogglePalette,
	onOpenCommandLine,
	onToggleFocus,
}) {
	const lastTabId = useRef(null);

	// Entity navigation history (back/forward through entities visited, like a browser)
	const entityHistory = useRef([]);
	const entityHistoryIdx = useRef(-1);
	const skipEntityNav = useRef(0);

	// Track previous active tab for Alt+Tab
	const prevActive = useRef(activeTabId);
	if (activeTabId && activeTabId !== prevActive.current) {
		lastTabId.current = prevActive.current;
		prevActive.current = activeTabId;
	}

	// Watch entity URL changes to build entity navigation history
	useEffect(() => {
		const match = pathname.match(/^\/entity\/([^/]+)$/);
		if (!match) return;
		const entityId = match[1];

		if (skipEntityNav.current > 0) {
			skipEntityNav.current--;
			return;
		}

		// Skip if this entity is already at the current history position
		if (
			entityHistoryIdx.current >= 0 &&
			entityHistory.current[entityHistoryIdx.current] === entityId
		)
			return;

		// Truncate forward history if we're mid-stack
		if (entityHistoryIdx.current < entityHistory.current.length - 1) {
			entityHistory.current = entityHistory.current.slice(0, entityHistoryIdx.current + 1);
		}

		entityHistory.current.push(entityId);
		entityHistoryIdx.current = entityHistory.current.length - 1;
	}, [pathname]);

	function goBack() {
		if (entityHistoryIdx.current <= 0) return;
		entityHistoryIdx.current--;
		const prevId = entityHistory.current[entityHistoryIdx.current];
		skipEntityNav.current++;
		navigate(`/entity/${prevId}`, { replace: true });
	}

	function goForward() {
		if (entityHistoryIdx.current >= entityHistory.current.length - 1) return;
		entityHistoryIdx.current++;
		const nextId = entityHistory.current[entityHistoryIdx.current];
		skipEntityNav.current++;
		navigate(`/entity/${nextId}`, { replace: true });
	}

	useEffect(() => {
		function handler(e) {
			// Command palette — Alt+K (pure Alt, prevent  character insertion on Mac)
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'KeyK' || e.key.toLowerCase() === 'k') &&
				onTogglePalette
			) {
				e.preventDefault();
				onTogglePalette();
				return;
			}

			// ex-command mode — Alt+; (with or without Shift, so ':' works on
			// US/UK layouts) opens the palette pre-loaded with ':'
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				e.code === 'Semicolon' &&
				onOpenCommandLine
			) {
				e.preventDefault();
				onOpenCommandLine();
				return;
			}

			// Alt+Shift+←/→ to switch tabs — global (works inside editor too, since Alt+Shift+Arrow isn't word-jump)
			if (
				e.altKey &&
				e.shiftKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				(e.key == 'ArrowLeft' || e.key == 'ArrowRight')
			) {
				if (tabs.length === 0) return;
				e.preventDefault();
				e.stopPropagation();
				const idx = currentTabID(tabs, activeTabId);
				if (e.key == 'ArrowLeft') {
					if (idx <= 0) {
						activateTab(tabs[tabs.length - 1].id);
						return;
					}
					activateTab(tabs[idx - 1].id);
					return;
				}
				if (e.key == 'ArrowRight') {
					if (idx >= tabs.length - 1) {
						activateTab(tabs[0].id);
						return;
					}
					activateTab(tabs[idx + 1].id);
					return;
				}
				return;
			}

			if (e.key === 'Escape') {
				onToggleHelp(true);
				return;
			}

			// Plain Alt+←/→ is intentionally left to the editor (word-jump). All other
			// global shortcuts below must fire even when focus is in an input/editor, so we
			// DON'T early-return on inEditable — each handler calls preventDefault to stop
			// Option+letter glyph insertion (∂/˜/∫/ç/†/∑ etc.).

			// Pages — pure Alt+D/N/B/C (no Shift) — use e.code to avoid Option special chars (∂/˜/∫/ç)
			if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
				const page = PAGE_CODE_MAP[e.code] || PAGE_MAP[e.key];
				if (page) {
					e.preventDefault();
					if (tabs.length > 0 && sidebarNavigate) sidebarNavigate(page.page, page.title);
					navigate(page.route);
					return;
				}
			}

			// new tab — Alt+T (pure Alt, prevent † insertion) — use e.code
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'KeyT' || e.key.toLowerCase() === 't')
			) {
				e.preventDefault();
				if (newDashboardTab) newDashboardTab();
				return;
			}

			// close tab — Alt+W (pure Alt, prevent ∑ insertion)
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'KeyW' || e.key.toLowerCase() === 'w')
			) {
				e.preventDefault();
				if (activeTabId) closeTab(activeTabId);
				return;
			}

			// focus timer — Alt+F (pure Alt, prevent ƒ insertion)
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'KeyF' || e.key.toLowerCase() === 'f')
			) {
				e.preventDefault();
				if (onToggleFocus) onToggleFocus();
				return;
			}

			// Alt+1-9 to switch tabs (pure Alt, prevent ¡/™/£ etc.) — use e.code Digit1-9
			if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
				let digit = null;
				if (e.code && /^Digit[1-9]$/.test(e.code)) digit = e.code[5];
				else if (/^[1-9]$/.test(e.key)) digit = e.key;
				if (digit) {
					e.preventDefault();
					const idx = parseInt(digit, 10) - 1;
					if (idx < tabs.length) activateTab(tabs[idx].id);
					return;
				}
			}

			// Alt+[ and Alt+] for entity history (pure Alt, prevent “/‘ insertion) — use e.code
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'BracketLeft' || e.key === '[')
			) {
				e.preventDefault();
				goBack();
				return;
			}
			if (
				e.altKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.shiftKey &&
				(e.code === 'BracketRight' || e.key === ']')
			) {
				e.preventDefault();
				goForward();
				return;
			}

			// open tooltip — ? or Alt+/ (pure Alt, prevent ÷)
			if (
				e.key === '?' ||
				(e.altKey &&
					!e.metaKey &&
					!e.ctrlKey &&
					!e.shiftKey &&
					(e.code === 'Slash' || e.key === '/'))
			) {
				e.preventDefault();
				onToggleHelp();
				return;
			}

			// Alt+Tab back to last active tab
			if (e.altKey && e.key === 'Tab') {
				e.preventDefault();
				if (lastTabId.current && lastTabId.current !== activeTabId) {
					const exists = tabs.some((t) => t.id === lastTabId.current);
					if (exists) {
						activateTab(lastTabId.current);
					}
				}
				return;
			}
		}

		window.addEventListener('keydown', handler);
		return () => window.removeEventListener('keydown', handler);
	}, [
		navigate,
		tabs,
		activeTabId,
		activateTab,
		closeTab,
		onToggleHelp,
		newDashboardTab,
		sidebarNavigate,
		onTogglePalette,
		onOpenCommandLine,
		onToggleFocus,
	]);
}
