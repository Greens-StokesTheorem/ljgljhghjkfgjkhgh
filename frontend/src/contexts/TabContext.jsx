import { createContext, useContext, useReducer, useCallback, useEffect, useState } from 'react';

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

const saved = loadSaved();

const initialState = {
	tabs: saved.tabs || [],
	activeTabId: saved.activeTabId || null,
	tabBarPos: 'top-content',
};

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
	const [state, dispatch] = useReducer(reducer, initialState);
	const [categoryFilter, setCategoryFilter] = useState(null);

	useEffect(() => {
		save(state);
	}, [state.tabs, state.activeTabId]);

	const openTab = useCallback((data) => {
		dispatch({ type: 'OPEN_TAB', payload: { id: genId(), ...data } });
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

	// Sidebar nav helper: creates/reuses page tabs only when tabs already exist
	const sidebarNavigate = useCallback(
		(page, title) => {
			if (state.tabs.length === 0) return;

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
			const tab = { type: 'page', page, title };
			openTab(tab);
			return tab.id;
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
