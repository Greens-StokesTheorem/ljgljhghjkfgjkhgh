import { createContext, useContext, useReducer, useCallback, useEffect, useState } from 'react';
import { pageFromPath, pageTitle } from '../pages.js';

const STORAGE_KEY = 'syncedspace_tabs';

const TabContext = createContext(null);
// Whether the enclosing tab is the active (visible) one. Root page routes
// (no tabs) and overlays default to true.
export const TabActiveContext = createContext(true);
export function useTabActive() {
	return useContext(TabActiveContext);
}

function loadSaved() {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (raw) return JSON.parse(raw);
	} catch {}
	return { tabs: [], activeTabId: null };
}

function save(state) {
	try {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({ tabs: state.tabs, activeTabId: state.activeTabId }),
		);
	} catch {}
}

let nextId = 1;
function genId() {
	return 'tab_' + Date.now() + '_' + nextId++;
}

// Hydrate from localStorage; when there are no saved tabs, a direct load of a
// page route (e.g. /notes) opens its page tab up front so the first render
// lands in tab-content instead of Route → URL-sync remount. `/` stays tab-less
// so the dashboard renders through the dashboard route.
function initState() {
	const saved = loadSaved();
	const tabs = Array.isArray(saved.tabs) ? saved.tabs : [];
	const activeTabId = saved.activeTabId || null;
	if (tabs.length === 0 && typeof window !== 'undefined') {
		const page = pageFromPath(window.location.pathname);
		if (page && page !== 'dashboard') {
			const tab = { id: genId(), type: 'page', page, title: pageTitle(page) };
			return { tabs: [tab], activeTabId: tab.id, tabBarPos: 'top-content' };
		}
	}
	return { tabs, activeTabId, tabBarPos: 'top-content' };
}

function reducer(state, action) {
	switch (action.type) {
		case 'OPEN_TAB': {
			return {
				...state,
				tabs: [...state.tabs, action.payload],
				activeTabId: action.payload.id,
			};
		}
		case 'CLOSE_TAB': {
			const tabs = state.tabs.filter((t) => t.id !== action.id);
			let activeTabId = state.activeTabId;
			if (activeTabId === action.id) {
				const idx = state.tabs.findIndex((t) => t.id === action.id);
				if (tabs.length === 0) activeTabId = null;
				else if (idx >= tabs.length) activeTabId = tabs[tabs.length - 1].id;
				else activeTabId = tabs[idx].id;
			}
			return { ...state, tabs, activeTabId };
		}
		case 'ACTIVATE_TAB': {
			return { ...state, activeTabId: action.id };
		}
		case 'UPDATE_TAB': {
			const tabs = state.tabs.map((t) =>
				t.id === action.id ? { ...t, ...action.payload } : t,
			);
			return { ...state, tabs };
		}
		case 'REORDER_TABS': {
			return { ...state, tabs: action.tabs };
		}
		case 'SET_TAB_BAR_POS': {
			return { ...state, tabBarPos: action.pos };
		}
		case 'DEACTIVATE': {
			return { ...state, activeTabId: null };
		}
		default:
			return state;
	}
}

export function TabProvider({ children }) {
	const [state, dispatch] = useReducer(reducer, undefined, initState);
	const [categoryFilter, setCategoryFilter] = useState(null);

	useEffect(() => {
		save(state);
	}, [state.tabs, state.activeTabId]);

	const openTab = useCallback((data) => {
		const id = data.id || genId();
		dispatch({ type: 'OPEN_TAB', payload: { ...data, id } });
		return id;
	}, []);

	const closeTab = useCallback((id) => {
		dispatch({ type: 'CLOSE_TAB', id });
	}, []);

	const activateTab = useCallback((id) => {
		dispatch({ type: 'ACTIVATE_TAB', id });
	}, []);

	const updateTab = useCallback((id, payload) => {
		dispatch({ type: 'UPDATE_TAB', id, payload });
	}, []);

	const setTabBarPos = useCallback((pos) => {
		dispatch({ type: 'SET_TAB_BAR_POS', pos });
	}, []);

	const reorderTabs = useCallback((tabs) => {
		dispatch({ type: 'REORDER_TABS', tabs });
	}, []);

	const deactivate = useCallback(() => {
		dispatch({ type: 'DEACTIVATE' });
	}, []);

	// Entity click handler: reuse active tab (or create new on shift+click)
	const openEntity = useCallback(
		(entityId, title, entityType, status, shiftKey) => {
			if (shiftKey) {
				openTab({
					type: 'entity',
					entityId,
					title,
					entityType: entityType || 'note',
					status: status || null,
				});
			} else if (state.tabs.length > 0 && state.activeTabId) {
				updateTab(state.activeTabId, {
					type: 'entity',
					entityId,
					title,
					entityType: entityType || 'note',
					status: status || null,
				});
			} else {
				openTab({
					type: 'entity',
					entityId,
					title,
					entityType: entityType || 'note',
					status: status || null,
				});
			}
		},
		[state.tabs, state.activeTabId, openTab, updateTab],
	);

	// Sidebar nav helper: creates/reuses page tabs. With no tabs yet (initial
	// dashboard at `/`), open the page tab immediately so the page mounts once
	// inside tab-content instead of first through Route and then remounting.
	const sidebarNavigate = useCallback(
		(page, title) => {
			if (state.tabs.length === 0) {
				if (page === 'dashboard') return;
				openTab({ type: 'page', page, title });
				return;
			}

			const activeTab = state.tabs.find((t) => t.id === state.activeTabId);

			// If a page tab for this page already exists, activate it
			const existing = state.tabs.find((t) => t.type === 'page' && t.page === page);
			if (existing) {
				activateTab(existing.id);
				return;
			}

			// If active tab is a page tab, reuse it for the new page
			if (activeTab && activeTab.type === 'page') {
				updateTab(activeTab.id, { page, title });
			} else {
				openTab({ type: 'page', page, title });
			}
		},
		[state.tabs, state.activeTabId, openTab, updateTab, activateTab],
	);

	// Open a page: activate existing page tab, else open a new one and make it active.
	// Returns the new/existing tab id so callers can navigate to its route.
	const openPage = useCallback(
		(page, title) => {
			const existing = state.tabs.find((t) => t.type === 'page' && t.page === page);
			if (existing) {
				activateTab(existing.id);
				return existing.id;
			}
			return openTab({ type: 'page', page, title });
		},
		[state.tabs, openTab, activateTab],
	);

	// "+" button: new Dashboard tab
	const newDashboardTab = useCallback(() => {
		openTab({ type: 'page', page: 'dashboard', title: 'Dashboard' });
	}, [openTab]);

	return (
		<TabContext.Provider
			value={{
				...state,
				categoryFilter,
				setCategoryFilter,
				openTab,
				openEntity,
				closeTab,
				activateTab,
				updateTab,
				setTabBarPos,
				reorderTabs,
				deactivate,
				sidebarNavigate,
				openPage,
				newDashboardTab,
			}}
		>
			{children}
		</TabContext.Provider>
	);
}

export function useTabs() {
	const ctx = useContext(TabContext);
	if (!ctx) throw new Error('useTabs must be used within TabProvider');
	return ctx;
}
