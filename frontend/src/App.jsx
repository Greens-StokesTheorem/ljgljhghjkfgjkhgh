import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from 'react';
import { Routes, Route, useNavigate, useLocation } from 'react-router-dom';
import { useTabs, TabProvider } from './contexts/TabContext.jsx';
import { onEntityChanged, dispatchEntityChanged, onSaveNow, dispatchSaveNow } from './events.js';
import Sidebar from './components/Sidebar.jsx';
import TabBar from './components/TabBar.jsx';
import KeybindHelp from './components/KeybindHelp.jsx';
import CategoryManager from './components/CategoryManager.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import Trash from './components/Trash.jsx';
import BackupManager from './components/BackupManager.jsx';
import SyncManager from './components/SyncManager.jsx';
import Settings from './components/Settings.jsx';
import Onboarding from './components/Onboarding.jsx';
import TemplatesManager from './components/TemplatesManager.jsx';
import useReminders from './hooks/useReminders.js';
import useKeybinds from './hooks/useKeybinds.js';
import ErrorBoundary from './ErrorBoundary.jsx';
import { Menu } from 'lucide-react';
import { api } from './api.js';

// Views are code-split so only the active one loads on first paint
const Workspace = lazy(() => import('./views/Workspace.jsx'));
const Notes = lazy(() => import('./views/Notes.jsx'));
const EntityDetail = lazy(() => import('./views/EntityDetail.jsx'));
const KanbanBoard = lazy(() => import('./components/KanbanBoard.jsx'));
const CalendarView = lazy(() => import('./components/CalendarView.jsx'));
const AgendaView = lazy(() => import('./views/AgendaView.jsx'));
const PreviewGallery = lazy(() => import('./views/PreviewGallery.jsx'));
const Changelog = lazy(() => import('./views/Changelog.jsx'));
const DailyNote = lazy(() => import('./views/DailyNote.jsx'));
const GraphView = lazy(() => import('./views/GraphView.jsx'));
const Review = lazy(() => import('./views/Review.jsx'));
const Ask = lazy(() => import('./views/Ask.jsx'));
// QuickNote pulls in the TipTap editor bundle, so defer it off the critical path
const QuickNote = lazy(() => import('./components/QuickNote.jsx'));
const FocusTimer = lazy(() => import('./components/FocusTimer.jsx'));
import { flushDrafts } from './drafts.js';
import { useToast } from './toast.jsx';

const HEALTH_POLL_MS = 5000;
const HEALTH_OFFLINE_MIN_MS = 15000;
const HEALTH_OFFLINE_MAX_MS = 60000;
const HEALTH_TIMEOUT_MS = 4000;

const PAGE_COMPONENTS = {
	dashboard: Workspace,
	notes: Notes,
	board: KanbanBoard,
	calendar: CalendarView,
	agenda: AgendaView,
	preview: PreviewGallery,
	changelog: Changelog,
	daily: DailyNote,
	graph: GraphView,
	review: Review,
	ask: Ask,
};

const PAGE_ROUTES = {
	dashboard: '/',
	notes: '/notes',
	board: '/board',
	calendar: '/calendar',
	agenda: '/agenda',
	preview: '/preview',
	changelog: '/changelog',
	daily: '/daily',
	graph: '/graph',
	review: '/review',
	ask: '/ask',
};

function AppInner() {
	const {
		tabs,
		activeTabId,
		activateTab,
		closeTab,
		tabBarPos,
		openTab,
		updateTab,
		deactivate,
		newDashboardTab,
		sidebarNavigate,
		openEntity,
		openPage,
	} = useTabs();
	const navigate = useNavigate();
	const location = useLocation();
	const [helpOpen, setHelpOpen] = useState(false);
	const [catManagerOpen, setCatManagerOpen] = useState(false);
	const [trashOpen, setTrashOpen] = useState(false);
	const [backupsOpen, setBackupsOpen] = useState(false);
	const [syncOpen, setSyncOpen] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [templatesOpen, setTemplatesOpen] = useState(false);
	const [showOnboarding, setShowOnboarding] = useState(false);
	const [remindersEnabled, setRemindersEnabled] = useState(false);
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [initialized, setInitialized] = useState(false);
	const [backendOnline, setBackendOnline] = useState(true);
	const [quickNoteReady, setQuickNoteReady] = useState(false);
	const [focusOpen, setFocusOpen] = useState(false);
	const toast = useToast();

	// Defer mounting the QuickNote editor widget until after first paint
	useEffect(() => {
		const t = setTimeout(() => setQuickNoteReady(true), 1200);
		return () => clearTimeout(t);
	}, []);

	// Close the mobile sidebar drawer with Escape
	useEffect(() => {
		function handleKey(e) {
			if (e.key === 'Escape') setSidebarOpen(false);
		}
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, []);

	// Surface uncaught errors / rejections as a toast instead of dying silently
	useEffect(() => {
		function handleAppError() {
			toast('Something went wrong — see the browser console', 'error');
		}
		window.addEventListener('app-error', handleAppError);
		return () => window.removeEventListener('app-error', handleAppError);
	}, [toast]);

	// Integrity check: flag /uploads/ references whose files are missing
	useEffect(() => {
		api.checkUploads()
			.then(({ missing }) => {
				if (missing.length > 0) {
					toast(
						`${missing.length} image${missing.length === 1 ? '' : 's'} referenced in notes are missing from uploads`,
						'warning',
					);
				}
			})
			.catch(() => {});
	}, [toast]);

	// Load settings: onboarding gate + reminders toggle + font size.
	useEffect(() => {
		api.getSettings()
			.then(async (s) => {
				if (s.onboarding_done !== 'true') {
					// Only onboard a genuinely empty workspace.
					try {
						const ents = await api.getEntities();
						if (ents.length === 0) setShowOnboarding(true);
					} catch {}
				}
				setRemindersEnabled(s.reminders_enabled === 'true');
				const fs = s.font_size;
				if (fs && ['small', 'medium', 'large'].includes(fs)) {
					document.documentElement.style.fontSize = {
						small: '14px',
						medium: '16px',
						large: '19px',
					}[fs];
				}
			})
			.catch(() => {});
	}, []);
	useReminders(remindersEnabled);

	// Poll backend health so the UI can warn when it's offline. Polls back off
	// while the backend is down (5s online → 15s → 30s → 60s cap), pause entirely
	// while the tab is hidden, and re-check immediately on `online` /
	// visibilitychange so reconnect flushing stays prompt.
	useEffect(() => {
		let cancelled = false;
		let wasOnline = true;
		let timer = null;
		let inFlight = false;
		let runAgain = false;
		let offlineDelay = HEALTH_OFFLINE_MIN_MS;

		function schedule(delay) {
			if (timer) clearTimeout(timer);
			timer = setTimeout(runCheck, delay);
		}

		async function runCheck() {
			timer = null;
			if (cancelled) return;
			// Hidden tab: no polling. visibilitychange → visible re-checks now.
			if (document.hidden) return;
			if (inFlight) {
				runAgain = true;
				return;
			}
			inFlight = true;
			let online = false;
			try {
				const ctrl = new AbortController();
				const timeout = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
				try {
					const res = await fetch('/api/health', {
						cache: 'no-store',
						signal: ctrl.signal,
					});
					online = res.ok;
				} finally {
					clearTimeout(timeout);
				}
			} catch {
				online = false;
			}
			inFlight = false;
			if (cancelled) return;
			setBackendOnline(online);
			const reconnected = online && !wasOnline;
			wasOnline = online;
			if (online) {
				offlineDelay = HEALTH_OFFLINE_MIN_MS;
				schedule(HEALTH_POLL_MS);
			} else {
				schedule(offlineDelay);
				offlineDelay = Math.min(offlineDelay * 2, HEALTH_OFFLINE_MAX_MS);
			}
			// On reconnect, flush any drafts saved while offline
			if (reconnected) {
				flushDrafts(api)
					.then((n) => {
						if (!cancelled && n > 0) {
							toast(`Synced ${n} offline change${n === 1 ? '' : 's'}`, 'success');
						}
					})
					.catch(() => {});
			}
			if (runAgain) {
				runAgain = false;
				checkNow();
			}
		}

		function checkNow() {
			if (cancelled) return;
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			if (inFlight) {
				runAgain = true;
				return;
			}
			runCheck();
		}

		function handleOnline() {
			offlineDelay = HEALTH_OFFLINE_MIN_MS;
			checkNow();
		}

		function handleVisibility() {
			if (!document.hidden) checkNow();
		}

		runCheck();
		window.addEventListener('online', handleOnline);
		document.addEventListener('visibilitychange', handleVisibility);
		return () => {
			cancelled = true;
			if (timer) clearTimeout(timer);
			window.removeEventListener('online', handleOnline);
			document.removeEventListener('visibilitychange', handleVisibility);
		};
	}, [toast]);

	// On first render, create a tab if URL is /entity/:id with no existing tabs
	useEffect(() => {
		if (tabs.length === 0) {
			const match = window.location.pathname.match(/^\/entity\/([^/]+)$/);
			if (match) {
				openTab({
					type: 'entity',
					entityId: match[1],
					title: 'Loading...',
					entityType: 'note',
					status: null,
				});
			}
		}
		setInitialized(true);
	}, []);

	// Sync URL changes back to tab system (browser back/forward)
	useEffect(() => {
		if (!initialized) return;
		const path = location.pathname;

		// Entity route — find or reuse matching tab
		const entityMatch = path.match(/^\/entity\/([^/]+)$/);
		if (entityMatch) {
			const entityId = entityMatch[1];
			const existing = tabs.find((t) => t.type === 'entity' && t.entityId === entityId);
			if (existing) {
				activateTab(existing.id);
			} else if (activeTabId) {
				// Reuse current tab instead of creating a new one
				updateTab(activeTabId, {
					type: 'entity',
					entityId,
					title: 'Loading...',
					entityType: 'note',
					status: null,
				});
			} else {
				openTab({
					type: 'entity',
					entityId,
					title: 'Loading...',
					entityType: 'note',
					status: null,
				});
			}
			return;
		}

		// Page route — find matching page tab
		const pageEntry = Object.entries(PAGE_ROUTES).find(([, route]) => route === path);
		if (pageEntry) {
			const [page] = pageEntry;
			const existing = tabs.find((t) => t.type === 'page' && t.page === page);
			if (existing) {
				activateTab(existing.id);
			} else if (activeTabId) {
				updateTab(activeTabId, {
					type: 'page',
					page,
					title: page.charAt(0).toUpperCase() + page.slice(1),
				});
			} else {
				openTab({
					type: 'page',
					page,
					title: page.charAt(0).toUpperCase() + page.slice(1),
				});
			}
		}
	}, [location.pathname]);

	const firstNav = useRef(true);

	const activeContentKey = useMemo(() => {
		const t = tabs.find((tab) => tab.id === activeTabId);
		if (!t) return null;
		return t.type === 'entity' ? `entity:${t.entityId}` : `page:${t.page}`;
	}, [tabs, activeTabId]);

	// Sync active tab to URL — fires on tab switch or tab content change
	useEffect(() => {
		if (!initialized) return;
		if (activeTabId) {
			const tab = tabs.find((t) => t.id === activeTabId);
			if (tab) {
				const url =
					tab.type === 'entity'
						? `/entity/${tab.entityId}`
						: PAGE_ROUTES[tab.page] || '/';
				if (location.pathname !== url) {
					navigate(url, { replace: firstNav.current });
				}
			}
		} else if (tabs.length === 0 && location.pathname !== '/') {
			const pageEntry = Object.entries(PAGE_ROUTES).find(
				([, route]) => route === location.pathname,
			);
			if (pageEntry) {
				const [page] = pageEntry;
				openTab({
					type: 'page',
					page,
					title: page.charAt(0).toUpperCase() + page.slice(1),
				});
			} else {
				navigate('/', { replace: firstNav.current });
			}
		}
		firstNav.current = false;
	}, [activeContentKey, initialized]);

	const togglePalette = useCallback((close) => {
		setPaletteOpen((v) => (close ? false : !v));
	}, []);

	// Alt+; opens the palette pre-loaded in command mode (`:` ex-commands).
	const [paletteInitial, setPaletteInitial] = useState('');
	const openCommandLine = useCallback(() => {
		setPaletteInitial(':');
		setPaletteOpen(true);
	}, []);
	const closeCommandLine = useCallback(() => {
		setPaletteOpen(false);
		setPaletteInitial('');
	}, []);

	const toggleHelp = useCallback((close) => {
		setHelpOpen((v) => (close ? false : !v));
	}, []);

	const toggleFocus = useCallback(() => {
		setFocusOpen((v) => !v);
	}, []);

	// Tab stepping for :tabnext / :tabprev
	const stepTab = useCallback(
		(dir) => {
			if (tabs.length === 0) return;
			const idx = tabs.findIndex((t) => t.id === activeTabId);
			const next = tabs[(idx + dir + tabs.length) % tabs.length];
			if (next) activateTab(next.id);
		},
		[tabs, activeTabId, activateTab],
	);

	// Context handed to ex-command run() functions.
	const cmdCtx = useMemo(
		() => ({
			navigate,
			openPage,
			openEntity,
			closeTab,
			activateTab,
			tabs,
			activeTabId,
			stepTab,
			api,
			toast,
			dispatchEntityChanged,
			dispatchSaveNow,
			newDashboardTab,
			toggleHelp,
			toggleFocus,
			openExport: () => window.open('/api/export', '_blank'),
			openTrash: () => setTrashOpen(true),
			openSettings: () => setSettingsOpen(true),
			openCategories: () => setCatManagerOpen(true),
			openBackups: () => setBackupsOpen(true),
			openTemplates: () => setTemplatesOpen(true),
			openSync: () => setSyncOpen(true),
		}),
		[
			navigate,
			openPage,
			openEntity,
			closeTab,
			activateTab,
			tabs,
			activeTabId,
			stepTab,
			toast,
			newDashboardTab,
			toggleHelp,
			toggleFocus,
		],
	);

	useKeybinds({
		navigate,
		pathname: location.pathname,
		tabs,
		activeTabId,
		activateTab,
		updateTab,
		closeTab,
		onToggleHelp: toggleHelp,
		newDashboardTab,
		sidebarNavigate,
		onTogglePalette: togglePalette,
		onOpenCommandLine: openCommandLine,
		onToggleFocus: toggleFocus,
	});

	const mainRef = useRef(null);

	// Focus the main content area on tab switch
	useEffect(() => {
		if (mainRef.current) {
			mainRef.current.focus({ preventScroll: true });
		}
	}, [activeTabId]);

	function renderTabContent(tab) {
		let content;
		if (tab.type === 'entity') {
			content = (
				<EntityDetail
					key={tab.id}
					entityId={tab.entityId}
					tabId={tab.id}
					isActive={tab.id === activeTabId}
				/>
			);
		} else {
			const PageComp = PAGE_COMPONENTS[tab.page];
			content = PageComp ? <PageComp key={tab.id} /> : null;
		}
		return (
			<ErrorBoundary key={`${tab.id}-boundary`} label={`Tab "${tab.title || 'Untitled'}"`}>
				<Suspense fallback={<div className="loading">Loading...</div>}>{content}</Suspense>
			</ErrorBoundary>
		);
	}

	return (
		<div className="app-layout">
			{sidebarOpen && (
				<div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} />
			)}
			<Sidebar
				onToggleHelp={toggleHelp}
				onOpenCategoryManager={() => setCatManagerOpen(true)}
				onOpenTrash={() => setTrashOpen(true)}
				onOpenBackups={() => setBackupsOpen(true)}
				onOpenSync={() => setSyncOpen(true)}
				onOpenSettings={() => setSettingsOpen(true)}
				open={sidebarOpen}
				onClose={() => setSidebarOpen(false)}
			/>
			<div className="app-right">
				<button
					className="menu-toggle"
					onClick={() => setSidebarOpen((v) => !v)}
					title="Menu"
					aria-label="Toggle menu"
				>
					<Menu size={18} />
				</button>
				{!backendOnline && (
					<div className="offline-banner" role="alert">
						<span className="offline-dot" />
						Backend offline — changes are being held locally and will retry. Start the
						server with <code>npm start</code>.
					</div>
				)}
				<TabBar />
				<main className="main-content" tabIndex={-1} ref={mainRef}>
					<ErrorBoundary label="The current view">
						<Suspense fallback={<div className="loading">Loading...</div>}>
							<Routes>
								<Route
									path="/"
									element={tabs.length === 0 ? <Workspace /> : null}
								/>
								<Route
									path="/notes"
									element={tabs.length === 0 ? <Notes /> : null}
								/>
								<Route
									path="/board"
									element={tabs.length === 0 ? <KanbanBoard /> : null}
								/>
								<Route
									path="/calendar"
									element={tabs.length === 0 ? <CalendarView /> : null}
								/>
								<Route
									path="/agenda"
									element={tabs.length === 0 ? <AgendaView /> : null}
								/>
								<Route
									path="/preview"
									element={tabs.length === 0 ? <PreviewGallery /> : null}
								/>
								<Route
									path="/changelog"
									element={tabs.length === 0 ? <Changelog /> : null}
								/>
								<Route
									path="/daily"
									element={tabs.length === 0 ? <DailyNote /> : null}
								/>
								<Route
									path="/graph"
									element={tabs.length === 0 ? <GraphView /> : null}
								/>
								<Route
									path="/review"
									element={tabs.length === 0 ? <Review /> : null}
								/>
								<Route path="/ask" element={tabs.length === 0 ? <Ask /> : null} />
								<Route path="/entity/:id" element={null} />
							</Routes>
						</Suspense>
					</ErrorBoundary>
					{tabs.length > 0 &&
						tabs.map((tab) => (
							<div
								key={tab.id}
								className="tab-content"
								style={{ display: tab.id === activeTabId ? '' : 'none' }}
							>
								{renderTabContent(tab)}
							</div>
						))}
				</main>
			</div>
			{quickNoteReady && (
				<Suspense fallback={null}>
					<QuickNote />
				</Suspense>
			)}
			<Suspense fallback={null}>
				<FocusTimer open={focusOpen} onToggle={toggleFocus} />
			</Suspense>
			<CommandPalette
				open={paletteOpen}
				onClose={closeCommandLine}
				initialPrefix={paletteInitial}
				cmdCtx={cmdCtx}
			/>
			<KeybindHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
			{catManagerOpen && <CategoryManager onClose={() => setCatManagerOpen(false)} />}
			{trashOpen && <Trash onClose={() => setTrashOpen(false)} />}
			{backupsOpen && <BackupManager onClose={() => setBackupsOpen(false)} />}
			{syncOpen && <SyncManager onClose={() => setSyncOpen(false)} />}
			{settingsOpen && (
				<Settings
					onClose={() => setSettingsOpen(false)}
					onRemindersChanged={setRemindersEnabled}
				/>
			)}
			{templatesOpen && <TemplatesManager onClose={() => setTemplatesOpen(false)} />}
			{showOnboarding && <Onboarding onDone={() => setShowOnboarding(false)} />}
		</div>
	);
}

export default function App() {
	return (
		<TabProvider>
			<AppInner />
		</TabProvider>
	);
}
