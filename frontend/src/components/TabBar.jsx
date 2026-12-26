import { useState, useRef } from 'react';
import { X, Plus, LayoutDashboard, FileText, CheckSquare, Calendar } from 'lucide-react';
import { useTabs } from '../contexts/TabContext.jsx';

export default function TabBar() {
	const { tabs, activeTabId, activateTab, closeTab, newDashboardTab, reorderTabs } = useTabs();
	const [dragIdx, setDragIdx] = useState(null);
	const [insertIdx, setInsertIdx] = useState(null);
	const barRef = useRef(null);

	if (tabs.length === 0) return null;

	function getInsertIndex(e, idx) {
		const rect = e.currentTarget.getBoundingClientRect();
		const midX = rect.left + rect.width / 2;
		return e.clientX < midX ? idx : idx + 1;
	}

	function handleDragStart(e, idx) {
		setDragIdx(idx);
		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData('text/plain', '');
		requestAnimationFrame(() => {
			e.target.classList.add('tab-dragging');
		});
	}

	function handleDragOver(e, idx) {
		e.preventDefault();
		e.dataTransfer.dropEffect = 'move';
		setInsertIdx(getInsertIndex(e, idx));
	}

	function handleDragLeave(e, idx) {
		if (getInsertIndex(e, idx) !== insertIdx) return;
		setInsertIdx(null);
	}

	function handleDrop(e, idx) {
		e.preventDefault();
		if (dragIdx === null) {
			setInsertIdx(null);
			return;
		}
		const targetIdx = getInsertIndex(e, idx);
		let insertAt = targetIdx;
		// If dragged from before target, adjust for removal shift
		if (dragIdx < targetIdx) insertAt = targetIdx - 1;
		if (dragIdx === insertAt) {
			setDragIdx(null);
			setInsertIdx(null);
			return;
		}
		const reordered = tabs.filter((_, i) => i !== dragIdx);
		reordered.splice(insertAt, 0, tabs[dragIdx]);
		reorderTabs(reordered);
		setDragIdx(null);
		setInsertIdx(null);
	}

	function handleDragEnd() {
		setDragIdx(null);
		setInsertIdx(null);
	}

	return (
		<div className="tab-bar">
			<div className="tab-bar-tabs" ref={barRef}>
				{tabs.map((tab, idx) => (
					<div
						key={tab.id}
						className={`tab${tab.id === activeTabId ? ' active' : ''}${dragIdx === idx ? ' tab-dragging' : ''}${insertIdx === idx ? ' insert-before' : ''}`}
						onClick={() => activateTab(tab.id)}
						draggable
						onDragStart={(e) => handleDragStart(e, idx)}
						onDragOver={(e) => handleDragOver(e, idx)}
						onDragLeave={(e) => handleDragLeave(e, idx)}
						onDrop={(e) => handleDrop(e, idx)}
						onDragEnd={handleDragEnd}
					>
						{tab.type === 'entity' ? (
							<span className={`tab-ic is-entity ${tab.entityType || 'note'}`}>
								{tab.entityType === 'note' ? (
									<FileText size={12} />
								) : tab.entityType === 'task' ? (
									<CheckSquare size={12} />
								) : (
									<Calendar size={12} />
								)}
							</span>
						) : (
							<span
								className={`tab-ic ${
									tab.page === 'dashboard'
										? 'is-dash'
										: tab.page === 'notes'
											? 'is-notes'
											: tab.page === 'board'
												? 'is-tasks'
												: tab.page === 'calendar'
													? 'is-cal'
													: tab.page === 'preview'
														? 'is-preview'
														: ''
								}`}
							>
								{tab.page === 'dashboard' ? (
									<LayoutDashboard size={12} />
								) : tab.page === 'notes' ? (
									<FileText size={12} />
								) : tab.page === 'board' ? (
									<CheckSquare size={12} />
								) : tab.page === 'calendar' ? (
									<Calendar size={12} />
								) : (
									<FileText size={12} />
								)}
							</span>
						)}
						<span>{tab.title}</span>
						<button
							className="tab-close"
							title="Close tab"
							aria-label="Close tab"
							onClick={(e) => {
								e.stopPropagation();
								closeTab(tab.id);
							}}
						>
							<X size={12} />
						</button>
					</div>
				))}
				{insertIdx !== null && insertIdx >= tabs.length && (
					<div className="tab-insert-indicator" />
				)}
				<button className="tab-add" onClick={newDashboardTab} title="New tab (Alt+T)">
					<Plus size={18} />
				</button>
			</div>
		</div>
	);
}
