import {
	useEffect,
	useRef,
	useState,
	useCallback,
	useMemo,
	forwardRef,
	useImperativeHandle,
} from 'react';
import { useEditor, EditorContent, ReactNodeViewRenderer, NodeViewWrapper } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Highlight from '@tiptap/extension-highlight';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import Details from '@tiptap/extension-details';
import DetailsSummary from '@tiptap/extension-details-summary';
import DetailsContent from '@tiptap/extension-details-content';
import { Extension, Node } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { createLowlight } from 'lowlight';
// Register only the grammars the code-block language picker exposes (plus a
// plaintext fallback) instead of lowlight's 37-language `common` bundle.
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import css from 'highlight.js/lib/languages/css';
import xml from 'highlight.js/lib/languages/xml'; // also registers the `html` alias
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import markdown from 'highlight.js/lib/languages/markdown';
import plaintext from 'highlight.js/lib/languages/plaintext';
import Turndown from 'turndown';
import { marked } from 'marked';
import { api } from '../api.js';
import { useToast } from '../toast.jsx';
import { dispatchEntityChanged, onDraftFlushed } from '../events.js';
import DatabaseViewComponent from './DatabaseView.jsx';
import TocView from './TocView.jsx';
import EmbeddedPageView from './EmbeddedPageView.jsx';
import { ListTodo, Link as LinkIcon, Copy, Download, Plus, Minus, Trash2 } from 'lucide-react';

// Resizable image: stock Image node plus a persisted `width` (% of the
// column). Set via the size bar that appears when an image is selected;
// renders as an inline width style so it survives save/reload.
const ResizableImage = Image.extend({
	addAttributes() {
		return {
			...this.parent?.(),
			width: {
				default: null,
				parseHTML: (el) => el.getAttribute('data-width') || null,
				renderHTML: (attrs) => {
					if (!attrs.width) return {};
					return {
						'data-width': attrs.width,
						style: `width: ${attrs.width}%`,
					};
				},
			},
		};
	},
});

// Flashcard block for SRS (front/back, synced to /api/cards)
const Flashcard = Node.create({
	name: 'flashcard',
	group: 'block',
	atom: true,
	selectable: true,
	draggable: true,
	addAttributes() {
		return {
			front: { default: '' },
			back: { default: '' },
		};
	},
	parseHTML() {
		return [{ tag: 'div[data-flashcard]' }];
	},
	renderHTML({ node }) {
		return [
			'div',
			{
				'data-flashcard': '',
				'data-front': node.attrs.front,
				'data-back': node.attrs.back,
				class: 'flashcard-block',
			},
		];
	},
	addNodeView() {
		return ReactNodeViewRenderer((props) => {
			const front = props.node.attrs.front || '';
			const back = props.node.attrs.back || '';
			return (
				<NodeViewWrapper className="flashcard-node" data-flashcard="">
					<div className="flashcard-label">Flashcard</div>
					<input
						className="flashcard-input"
						placeholder="Front — question / prompt"
						value={front}
						onChange={(e) => props.updateAttributes({ front: e.target.value })}
					/>
					<input
						className="flashcard-input"
						placeholder="Back — answer"
						value={back}
						onChange={(e) => props.updateAttributes({ back: e.target.value })}
					/>
				</NodeViewWrapper>
			);
		});
	},
	addCommands() {
		return {
			insertFlashcard:
				(attrs) =>
				({ chain }) =>
					chain().insertContent({ type: 'flashcard', attrs }).run(),
		};
	},
});

// Cloze deletion block: one passage with {{c1::answer}} markers; expands into
// one card per marker at sync time (see extractCards in EntityDetail).
const ClozeCard = Node.create({
	name: 'clozeCard',
	group: 'block',
	atom: true,
	selectable: true,
	draggable: true,
	addAttributes() {
		return { text: { default: '' } };
	},
	parseHTML() {
		return [{ tag: 'div[data-cloze-card]' }];
	},
	renderHTML({ node }) {
		return [
			'div',
			{
				'data-cloze-card': '',
				'data-text': node.attrs.text,
				class: 'flashcard-block',
			},
		];
	},
	addNodeView() {
		return ReactNodeViewRenderer((props) => {
			const text = props.node.attrs.text || '';
			const matches = [...text.matchAll(/\{\{c\d+::([\s\S]*?)\}\}/g)];
			return (
				<NodeViewWrapper className="flashcard-node" data-cloze-card="">
					<div className="flashcard-label">Cloze</div>
					<input
						className="flashcard-input"
						placeholder="Passage with blanks — use {{c1::answer}}"
						value={text}
						onChange={(e) => props.updateAttributes({ text: e.target.value })}
					/>
					{matches.length > 0 && (
						<div className="cloze-preview">
							{matches.length} card{matches.length === 1 ? '' : 's'} ·{' '}
							{matches.map((m, i) => (
								<span key={i} className="cloze-preview-answer">
									{m[1]}
								</span>
							))}
						</div>
					)}
				</NodeViewWrapper>
			);
		});
	},
	addCommands() {
		return {
			insertClozeCard:
				(attrs) =>
				({ chain }) =>
					chain().insertContent({ type: 'clozeCard', attrs }).run(),
		};
	},
});

// Callout block (Notion-style info/tip/warning/danger box)
const Callout = Node.create({
	name: 'callout',
	group: 'block',
	content: 'block*',
	defining: true,
	addAttributes() {
		return {
			type: {
				default: 'info',
				parseHTML: (el) => el.getAttribute('data-callout') || 'info',
				renderHTML: (attrs) => ({ 'data-callout': attrs.type }),
			},
		};
	},
	parseHTML() {
		return [{ tag: 'div[data-callout]' }];
	},
	renderHTML({ node }) {
		return ['div', { 'data-callout': node.attrs.type, class: 'callout' }, 0];
	},
	addCommands() {
		return {
			// setNode only supports textblocks, so toggle callouts by replacing the
			// block directly (paragraph <-> callout).
			toggleCallout:
				(type = 'info') =>
				({ state, chain }) => {
					const { schema, selection } = state;
					const $from = selection.$from;
					const parent = $from.parent;
					const calloutType = schema.nodes.callout;
					if (parent.type.name === 'callout') {
						const pos = $from.before();
						const end = pos + parent.nodeSize;
						return chain()
							.insertContentAt({ from: pos, to: end }, parent.content.toJSON())
							.run();
					}
					if (parent.type.name !== 'paragraph') return false;
					const pos = $from.before();
					const end = pos + parent.nodeSize;
					const callout = calloutType.create({ type }, [
						schema.nodes.paragraph.create(null, parent.content),
					]);
					return chain().insertContentAt({ from: pos, to: end }, callout.toJSON()).run();
				},
		};
	},
});

const turndown = new Turndown({ headingStyle: 'atx', codeBlockStyle: 'fenced', fence: '```' });
turndown.addRule('entityChip', {
	filter: (node) =>
		node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-entity-chip'),
	replacement: (content, node) => {
		const id = node.getAttribute('data-id');
		const title = node.textContent || content;
		return id ? `[${title}](/entity/${id})` : content;
	},
});
turndown.addRule('flashcard', {
	filter: (node) =>
		node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-flashcard'),
	replacement: (content, node) => {
		const front = node.getAttribute('data-front') || '';
		const back = node.getAttribute('data-back') || '';
		if (!front && !back) return '';
		return `\n[card:${front}|${back}]\n`;
	},
});
turndown.addRule('clozeCard', {
	filter: (node) =>
		node.nodeType === 1 && node.hasAttribute && node.hasAttribute('data-cloze-card'),
	replacement: (content, node) => {
		const text = node.getAttribute('data-text') || '';
		if (!text) return '';
		return `\n[cloze:${text}]\n`;
	},
});

const lowlight = createLowlight({
	javascript,
	typescript,
	python,
	css,
	xml,
	json,
	bash,
	sql,
	markdown,
	plaintext,
});

const autoRenderKey = new PluginKey('autoRender');
const AutoRender = Extension.create({
	name: 'autoRender',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: autoRenderKey,
				appendTransaction(transactions, _oldState, newState) {
					if (!transactions.some((t) => t.docChanged)) return;
					const { doc, tr, schema, selection } = newState;
					const patterns = [
						{ open: '**', close: '**', markType: schema.marks.bold },
						{ open: '*', close: '*', markType: schema.marks.italic },
						{ open: '~~', close: '~~', markType: schema.marks.strike },
						{ open: '`', close: '`', markType: schema.marks.code },
						{
							open: '==',
							close: '==',
							markType: schema.marks.highlight,
							attrs: { color: '#ffec8a' },
						},
					];
					const mods = [];
					doc.descendants((node, pos, parent) => {
						if (!node.isText) return;
						if (parent.type.name === 'codeBlock') return;
						const text = node.text;
						for (const pat of patterns) {
							if (!schema.marks[pat.markType.name]) continue;
							let idx = 0;
							while (idx < text.length) {
								const o = text.indexOf(pat.open, idx);
								if (o === -1) break;
								const c = text.indexOf(pat.close, o + pat.open.length);
								if (c === -1) break;
								const inner = o + pat.open.length;
								if (c === inner) {
									idx = c + pat.close.length;
									continue;
								}
								const absO = pos + o;
								const absC = pos + c;
								const $inner = doc.resolve(absO + 1);
								if ($inner.marks().some((m) => m.type === pat.markType)) {
									idx = c + pat.close.length;
									continue;
								}
								mods.push({
									from: absO,
									to: absC + pat.close.length,
									innerFrom: absO + pat.open.length,
									innerTo: absC,
									markType: pat.markType,
									attrs: pat.attrs,
								});
								idx = c + pat.close.length;
							}
						}
					});
					if (mods.length > 0) {
						const accepted = [];
						mods.sort((a, b) => a.from - b.from);
						for (const m of mods) {
							if (accepted.some((a) => m.from < a.to && m.to > a.from)) continue;
							accepted.push(m);
						}
						accepted.sort((a, b) => b.from - a.from);
						for (const m of accepted) {
							const txt = newState.doc.textBetween(m.innerFrom, m.innerTo);
							if (!txt) continue;
							tr.replaceWith(
								m.from,
								m.to,
								schema.text(txt, [m.markType.create(m.attrs)]),
							);
						}
						return tr;
					}
					if (selection.empty && selection.$from.parent.content.size === 0) {
						// Only strip lingering markdown-shortcut marks (**bold**, *italic*, etc.)
						// so manually toggled marks like highlight survive on an empty paragraph.
						const autoNames = new Set(['bold', 'italic', 'strike', 'code']);
						const stored = tr.storedMarks || selection.$from.marks();
						const keep = stored.filter((m) => !autoNames.has(m.type.name));
						if (keep.length !== stored.length) tr.setStoredMarks(keep);
						return tr;
					}
				},
			}),
		];
	},
});

const EntityChip = Node.create({
	name: 'entityChip',
	group: 'inline',
	inline: true,
	atom: true,
	selectable: false,
	draggable: false,
	addAttributes() {
		return {
			id: { default: null },
			title: { default: '' },
			type: { default: 'note' },
		};
	},
	parseHTML() {
		return [{ tag: 'span[data-entity-chip]' }];
	},
	renderHTML({ node }) {
		return [
			'span',
			{
				'data-entity-chip': '',
				'data-id': node.attrs.id,
				'data-type': node.attrs.type || 'note',
				class: `entity-chip ${node.attrs.type || 'note'}`,
			},
			node.attrs.title,
		];
	},
});

function convertEntityLinksToChips(tr, schema) {
	let modified = false;
	const doc = tr.doc;
	const toReplace = [];
	doc.descendants((node, pos) => {
		if (!node.isText) return;
		const linkMark = node.marks.find(
			(m) => m.type.name === 'link' && m.attrs.href && m.attrs.href.startsWith('/entity/'),
		);
		if (!linkMark) return;
		const href = linkMark.attrs.href;
		const match = href.match(/^\/entity\/([^/]+)$/);
		if (!match) return;
		toReplace.push({ pos, end: pos + node.nodeSize, href, title: node.text });
	});
	if (!toReplace.length) return null;
	// Sort by pos and merge contiguous same href
	toReplace.sort((a, b) => a.pos - b.pos);
	const merged = [];
	for (const r of toReplace) {
		if (
			merged.length &&
			merged[merged.length - 1].href === r.href &&
			merged[merged.length - 1].end === r.pos
		) {
			merged[merged.length - 1].end = r.end;
			merged[merged.length - 1].title += r.title;
		} else {
			merged.push({ start: r.pos, end: r.end, href: r.href, title: r.title });
		}
	}
	merged.sort((a, b) => b.start - a.start);
	for (const r of merged) {
		const match = r.href.match(/^\/entity\/([^/]+)$/);
		if (!match) continue;
		const id = match[1];
		const chipType = schema.nodes.entityChip;
		if (!chipType) continue;
		const chipNode = chipType.create({ id, title: r.title.trim(), type: 'note' });
		tr = tr.replaceWith(r.start, r.end, chipNode);
		modified = true;
	}
	return modified ? tr : null;
}

const LANGUAGES = [
	'javascript',
	'typescript',
	'python',
	'css',
	'html',
	'xml',
	'json',
	'bash',
	'sql',
	'markdown',
];

const SLASH_ITEMS = [
	{ key: 'h1', label: 'Heading 1', icon: 'H1', group: 'Text' },
	{ key: 'h2', label: 'Heading 2', icon: 'H2', group: 'Text' },
	{ key: 'h3', label: 'Heading 3', icon: 'H3', group: 'Text' },
	{ key: 'bold', label: 'Bold', icon: 'B', group: 'Text' },
	{ key: 'italic', label: 'Italic', icon: 'I', group: 'Text' },
	{ key: 'strike', label: 'Strikethrough', icon: 'S', group: 'Text' },
	{ key: 'code', label: 'Inline Code', icon: '<>', group: 'Text' },
	{ key: 'highlight', label: 'Highlight', icon: '\u{1F58D}', group: 'Text' },
	{ key: 'bulletList', label: 'Bullet List', icon: '\u2022', group: 'List' },
	{ key: 'orderedList', label: 'Ordered List', icon: '1.', group: 'List' },
	{ key: 'taskList', label: 'Task List', icon: '\u2610', group: 'List' },
	{ key: 'blockquote', label: 'Blockquote', icon: '\u201C', group: 'List' },
	{ key: 'details', label: 'Toggle List', icon: '\u25B8', group: 'List' },
	{ key: 'callout', label: 'Callout', icon: '\u2757', group: 'List' },
	{ key: 'table', label: 'Table', icon: '\u25A6', group: 'Blocks' },
	{ key: 'database', label: 'Database', icon: '\u{1F5C4}', group: 'Blocks' },
	{ key: 'toc', label: 'Table of Contents', icon: '\u2630', group: 'Blocks' },
	{ key: 'embed', label: 'Embed', icon: '\u25B7', group: 'Blocks' },
	{ key: 'embeddedPage', label: 'Embed Page', icon: '\u29C9', group: 'Blocks' },
	{ key: 'horizontalRule', label: 'Divider', icon: '\u2014', group: 'Blocks' },
	{ key: 'codeBlock', label: 'Code Block', icon: '</>', group: 'Blocks' },
	{ key: 'image', label: 'Image', icon: '\u25A3', group: 'Media' },
	{ key: 'imageUrl', label: 'Image URL', icon: '\u{1F5BC}', group: 'Media' },
	{ key: 'link', label: 'Link', icon: '\u{1F517}', group: 'Media' },
	{ key: 'entityLink', label: 'Link Entity', icon: '\u2197', group: 'Media' },
	{ key: 'card', label: 'Flashcard', icon: '\u{1F0A1}', group: 'Study' },
	{ key: 'cloze', label: 'Cloze Card', icon: '\u2588', group: 'Study' },
];

function openInNewTab(url) {
	// A synthetic click on a target=_blank anchor carries NO modifier keys, so
	// the browser opens a new tab even while Shift is physically held.
	// (window.open inherits the held Shift on some browsers — e.g. Edge/Mac —
	// and opens a window instead.) Remove the anchor a tick later so the
	// navigation isn't aborted by an immediate removal.
	const a = document.createElement('a');
	a.href = url;
	a.target = '_blank';
	a.rel = 'noopener noreferrer';
	document.body.appendChild(a);
	a.click();
	setTimeout(() => a.remove(), 0);
}

// Find the doc range of the first text node carrying a link mark with the given
// href. Used by edit/remove so we never construct a selection at a raw DOM
// position (which can point into a non-inline node and throw).
function findLinkRange(doc, href) {
	let found = null;
	doc.descendants((node, pos) => {
		if (found) return false;
		if (node.isText) {
			const linkMark = node.marks.find(
				(m) => m.type.name === 'link' && m.attrs.href === href,
			);
			if (linkMark) {
				found = { from: pos, to: pos + node.nodeSize };
				return false;
			}
		}
	});
	return found;
}

// Local filtering for the entity-link / mention / embed picker. The workspace
// entity list is fetched once per picker open; query changes only re-filter
// that cached list, so typing never refetches the workspace.
function filterEntityLinkResults(list, query, isEmbed, mentionMode) {
	if (isEmbed) list = list.filter((e) => e.type === 'note');
	// Mentions (and /page embed): with an empty query, show a few recent pages.
	if (!query.trim()) {
		if (mentionMode || isEmbed) {
			return [...list]
				.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
				.slice(0, 8);
		}
		return [];
	}
	const q = query.toLowerCase();
	return list.filter((e) => e.title.toLowerCase().includes(q)).slice(0, 10);
}

// Guard against NaN coordinates (e.g. coordsAtPos on an edge position).
function coord(v, fallback = 0) {
	return Number.isFinite(v) ? v : fallback;
}

// Save retry backoff: 4s → 8s → 16s → 30s cap (reset on success / reconnect).
const SAVE_RETRY_BASE_MS = 4000;
const SAVE_RETRY_MAX_MS = 30000;

const TipTapEditor = forwardRef(function TipTapEditor(
	{ content, onSave, onSaveState, onEntityNavigate, entityId, zen = false },
	ref,
) {
	const [slashOpen, setSlashOpen] = useState(false);
	const [slashPos, setSlashPos] = useState({ x: 0, y: 0 });
	const [slashIndex, setSlashIndex] = useState(0);
	const [slashFilter, setSlashFilter] = useState('');
	const [codeBlocks, setCodeBlocks] = useState([]);
	const [openLangPos, setOpenLangPos] = useState(null);
	const [viewMode, setViewMode] = useState('display');
	const [rawDraft, setRawDraft] = useState('');
	const [saveState, setSaveState] = useState('idle'); // idle | saving | saved | error
	useEffect(() => {
		onSaveState?.(saveState);
	}, [saveState, onSaveState]);
	const [bubble, setBubble] = useState(null);
	const toast = useToast();
	const toastShownRef = useRef(false);
	const rawDraftRef = useRef('');
	const slashOpenRef = useRef(false);
	const slashFromRef = useRef(null);
	const slashIndexRef = useRef(0);
	const saveTimerRef = useRef(null);
	const retryTimerRef = useRef(null);
	const pendingContentRef = useRef(null);
	const saveInFlightRef = useRef(false);
	const failureCountRef = useRef(0);
	const onSaveRef = useRef(onSave);
	onSaveRef.current = onSave;
	const viewModeRef = useRef(viewMode);
	viewModeRef.current = viewMode;
	const initializedRef = useRef(false);
	const editorRef = useRef(null);
	const editorContentRef = useRef(null);
	const rawTextareaRef = useRef(null);
	const [entityLinkOpen, setEntityLinkOpen] = useState(false);
	const [entityLinkQuery, setEntityLinkQuery] = useState('');
	const [entityLinkResults, setEntityLinkResults] = useState([]);
	const [entityLinkIndex, setEntityLinkIndex] = useState(0);
	const entityLinkIndexRef = useRef(0);
	const entityLinkRef = useRef(null);
	const entityLinkCacheRef = useRef(null); // entity list, fetched once per picker open
	const entityLinkSessionRef = useRef(0);
	const entityLinkFetchRef = useRef(null); // { session, promise } in-flight list fetch
	const entityLinkQueryRef = useRef('');
	entityLinkQueryRef.current = entityLinkQuery;
	// Mentions: typing "@" or "[[" opens the same entity-link popup inline.
	const [mentionMode, setMentionMode] = useState(false);
	const mentionFromRef = useRef(null); // doc pos of the trigger's first char
	const mentionLenRef = useRef(1); // 1 for "@", 2 for "[["
	const mentionModeRef = useRef(false);
	// /page embed picker: when true, picking an entity inserts an embeddedPage block
	// (with backlink) instead of a chip; the picker is also scoped to notes.
	const pendingEmbedRef = useRef(false);
	const [urlPopup, setUrlPopup] = useState(null); // { mode: 'link' | 'image', x, y }
	const [urlInput, setUrlInput] = useState('');
	const urlRef = useRef(null);
	const cleanupSlashRef = useRef(null);
	const filteredRef = useRef(SLASH_ITEMS);
	const imageInputRef = useRef(null);

	// Upload an image file to the backend and return its /uploads URL
	const uploadImageFile = useCallback(
		async (file) => {
			try {
				const b64 = await new Promise((resolve, reject) => {
					const reader = new FileReader();
					reader.onload = () => resolve(String(reader.result).split(',')[1]);
					reader.onerror = reject;
					reader.readAsDataURL(file);
				});
				const res = await api.uploadImage({ name: file.name, data: b64 });
				return res.url;
			} catch (err) {
				toast(`Upload failed: ${err.message}`, 'error');
				return null;
			}
		},
		[toast],
	);

	const insertImageFile = useCallback(
		async (file) => {
			const url = await uploadImageFile(file);
			if (url) {
				const ed = editorRef.current;
				if (ed) ed.chain().focus().setImage({ src: url }).run();
			}
		},
		[uploadImageFile],
	);

	const openImagePicker = useCallback(() => {
		if (imageInputRef.current) imageInputRef.current.click();
	}, []);

	// Robust save: tracks latest content, retries on failure, never silently drops.
	// onSave must return a promise that rejects on failure (api.js aborts a hung
	// request after its timeout, so this loop can never wedge on "Saving…").
	const flushSave = useCallback(async () => {
		if (pendingContentRef.current === null || saveInFlightRef.current) return;
		const contentToSave = pendingContentRef.current;
		saveInFlightRef.current = true;
		setSaveState('saving');
		try {
			await onSaveRef.current(contentToSave);
			toastShownRef.current = false;
			failureCountRef.current = 0;
			if (
				pendingContentRef.current === contentToSave ||
				pendingContentRef.current === null
			) {
				pendingContentRef.current = null;
				setSaveState('saved');
			} else {
				// Newer content arrived while saving — keep saving state
				setSaveState('saving');
				retryTimerRef.current = setTimeout(flushSave, 800);
			}
		} catch {
			setSaveState('error');
			if (!toastShownRef.current) {
				toastShownRef.current = true;
				toast('Save failed — your changes are safe and will retry', 'error');
			}
			// Keep content pending and retry with exponential backoff until the
			// backend recovers (4s → 8s → 16s → 30s cap; first retry stays 4s)
			const delay = Math.min(
				SAVE_RETRY_BASE_MS * 2 ** failureCountRef.current,
				SAVE_RETRY_MAX_MS,
			);
			failureCountRef.current += 1;
			if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
			retryTimerRef.current = setTimeout(flushSave, delay);
		} finally {
			saveInFlightRef.current = false;
		}
	}, []);

	const scheduleSave = useCallback(
		(json) => {
			pendingContentRef.current = json;
			if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
			saveTimerRef.current = setTimeout(flushSave, 1500);
		},
		[flushSave],
	);

	// Network came back: reset the backoff and flush pending edits right away.
	useEffect(() => {
		function handleOnline() {
			failureCountRef.current = 0;
			if (pendingContentRef.current === null) return;
			if (saveTimerRef.current) {
				clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
			}
			if (retryTimerRef.current) {
				clearTimeout(retryTimerRef.current);
				retryTimerRef.current = null;
			}
			flushSave();
		}
		window.addEventListener('online', handleOnline);
		return () => window.removeEventListener('online', handleOnline);
	}, [flushSave]);

	// A reconnect flush already saved this pending content — acknowledge it so
	// the retry loop doesn't PUT the same draft again (and 409 against itself).
	useEffect(
		() =>
			onDraftFlushed((e) => {
				const d = e.detail;
				if (!d || d.content == null) return;
				if (entityId && d.entityId !== entityId) return;
				if (pendingContentRef.current !== d.content) return;
				pendingContentRef.current = null;
				failureCountRef.current = 0;
				toastShownRef.current = false;
				if (saveTimerRef.current) {
					clearTimeout(saveTimerRef.current);
					saveTimerRef.current = null;
				}
				if (retryTimerRef.current) {
					clearTimeout(retryTimerRef.current);
					retryTimerRef.current = null;
				}
				setSaveState('saved');
			}),
		[entityId],
	);

	const filteredItems = useMemo(() => {
		if (!slashFilter) return SLASH_ITEMS;
		// Normalize hyphens/spaces so "image-url" matches key "imageUrl" / label "Image URL"
		const norm = (s) => s.toLowerCase().replace(/[-_\s]/g, '');
		const q = norm(slashFilter);
		return SLASH_ITEMS.filter(
			(item) => norm(item.key).includes(q) || norm(item.label).includes(q),
		).sort((a, b) => {
			// Exact key/label matches win, so "/link" picks Link over Link Entity
			const aExact = norm(a.key) === q || norm(a.label) === q;
			const bExact = norm(b.key) === q || norm(b.label) === q;
			return (bExact ? 1 : 0) - (aExact ? 1 : 0);
		});
	}, [slashFilter]);

	filteredRef.current = filteredItems;

	const INLINE_DELIMS = {
		bold: '****',
		italic: '**',
		strike: '~~~~',
		code: '``',
		highlight: '====',
	};
	const INLINE_MID = {
		bold: 2,
		italic: 1,
		strike: 2,
		code: 1,
		highlight: 2,
	};

	const insertBlock = useCallback((type) => {
		const ed = editorRef.current;
		if (!ed || !slashFromRef.current) return;
		const curFrom = ed.state.selection.from;
		const slashPos = slashFromRef.current;

		const inline = INLINE_DELIMS[type];
		if (inline) {
			const delims = inline;
			const mid = INLINE_MID[type];
			const tr = ed.state.tr;
			tr.replaceWith(slashPos - 1, curFrom, ed.schema.text(delims));
			const cursorPos = slashPos - 1 + mid;
			tr.setSelection(TextSelection.create(tr.doc, cursorPos));
			ed.view.dispatch(tr);
			ed.view.focus();
			setSlashOpen(false);
			slashOpenRef.current = false;
			slashFromRef.current = null;
			return;
		}

		const chain = ed.chain().focus();
		chain.deleteRange({ from: slashPos - 1, to: curFrom });
		switch (type) {
			case 'h1':
				chain.toggleHeading({ level: 1 });
				break;
			case 'h2':
				chain.toggleHeading({ level: 2 });
				break;
			case 'h3':
				chain.toggleHeading({ level: 3 });
				break;
			case 'bulletList':
				chain.toggleBulletList();
				break;
			case 'taskList':
				chain.toggleTaskList();
				break;
			case 'blockquote':
				chain.toggleBlockquote();
				break;
			case 'codeBlock':
				chain.toggleCodeBlock();
				break;
			case 'orderedList':
				chain.toggleOrderedList();
				break;
			case 'horizontalRule':
				chain.setHorizontalRule();
				break;
			case 'entityLink': {
				// Compute the position synchronously — slashPos state can lag if
				// Enter lands before React commits the slash-open render.
				const ed0 = editorRef.current;
				if (ed0) {
					try {
						const coords = ed0.view.coordsAtPos(ed0.state.selection.from);
						if (Number.isFinite(coords.left)) {
							setSlashPos({ x: coords.left, y: coords.bottom });
						}
					} catch {}
				}
				chain.run();
				setSlashOpen(false);
				slashOpenRef.current = false;
				slashFromRef.current = null;
				setEntityLinkOpen(true);
				setEntityLinkQuery('');
				setEntityLinkResults([]);
				return;
			}
			case 'embeddedPage': {
				const ed0 = editorRef.current;
				if (ed0) {
					try {
						const coords = ed0.view.coordsAtPos(ed0.state.selection.from);
						if (Number.isFinite(coords.left)) {
							setSlashPos({ x: coords.left, y: coords.bottom });
						}
					} catch {}
				}
				chain.run();
				setSlashOpen(false);
				slashOpenRef.current = false;
				slashFromRef.current = null;
				pendingEmbedRef.current = true; // picker inserts an embeddedPage block
				setMentionMode(false);
				mentionModeRef.current = false;
				setEntityLinkOpen(true);
				setEntityLinkQuery('');
				setEntityLinkResults([]);
				return;
			}
			case 'link':
			case 'imageUrl': {
				let x = slashPos.x;
				let y = slashPos.y;
				const ed = editorRef.current;
				if (ed) {
					try {
						const coords = ed.view.coordsAtPos(ed.state.selection.from);
						if (Number.isFinite(coords.left)) {
							x = coords.left;
							y = coords.bottom;
						}
					} catch {}
				}
				chain.run();
				setSlashOpen(false);
				slashOpenRef.current = false;
				slashFromRef.current = null;
				setUrlPopup({
					mode: type === 'link' ? 'link' : 'image',
					x,
					y: y + 4,
				});
				setUrlInput('');
				return;
			}
			case 'callout':
				chain.toggleCallout('info');
				break;
			case 'details':
				chain.setDetails({ open: false });
				break;
			case 'table':
				chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true });
				break;
			case 'database':
				chain.insertContent({ type: 'databaseView' });
				break;
			case 'toc':
				chain.insertContent({ type: 'toc' });
				break;
			case 'embed': {
				let x = slashPos.x;
				let y = slashPos.y;
				const ed = editorRef.current;
				if (ed) {
					try {
						const coords = ed.view.coordsAtPos(ed.state.selection.from);
						if (Number.isFinite(coords.left)) {
							x = coords.left;
							y = coords.bottom;
						}
					} catch {}
				}
				chain.run();
				setSlashOpen(false);
				slashOpenRef.current = false;
				slashFromRef.current = null;
				setUrlPopup({ mode: 'embed', x, y: y + 4 });
				setUrlInput('');
				return;
			}
			case 'card':
				chain.insertFlashcard({ front: '', back: '' });
				break;
			case 'cloze':
				chain.insertClozeCard({ text: '' });
				break;
			case 'image': {
				chain.run();
				setSlashOpen(false);
				slashOpenRef.current = false;
				slashFromRef.current = null;
				openImagePicker();
				return;
			}
		}
		chain.run();
		setSlashOpen(false);
		slashOpenRef.current = false;
		slashFromRef.current = null;
	}, []);

	const rawSyncRef = useRef(null);
	const rawOriginalRef = useRef(null);

	const toggleView = useCallback(() => {
		const ed = editorRef.current;
		if (!ed) return;
		if (viewMode === 'display') {
			const html = ed.getHTML();
			const md = turndown.turndown(html);
			setRawDraft(md);
			rawDraftRef.current = md;
			rawOriginalRef.current = md;
			setViewMode('raw');
			// No doc change yet: toggling into raw must not schedule a save.
		} else {
			if (rawSyncRef.current) clearTimeout(rawSyncRef.current);
			const draft = rawDraftRef.current;
			const unchanged = draft === rawOriginalRef.current;
			rawOriginalRef.current = null;
			if (!unchanged) {
				if (draft === '') {
					const { state } = ed;
					const emptyPara = state.schema.nodes.paragraph.create();
					const tr = state.tr.replaceWith(0, state.doc.content.size, emptyPara);
					ed.view.dispatch(tr);
				} else if (draft) {
					const html = marked.parse(draft);
					ed.commands.setContent(html, true);
				}
			}
			setViewMode('display');
		}
	}, [viewMode]);

	const handleRawChange = useCallback((e) => {
		const md = e.target.value;
		setRawDraft(md);
		rawDraftRef.current = md;
		if (rawSyncRef.current) clearTimeout(rawSyncRef.current);
		rawSyncRef.current = setTimeout(() => {
			const ed = editorRef.current;
			if (!ed) return;
			if (md === '') {
				const { state } = ed;
				const emptyPara = state.schema.nodes.paragraph.create();
				const tr = state.tr.replaceWith(0, state.doc.content.size, emptyPara);
				ed.view.dispatch(tr);
			} else {
				const html = marked.parse(md);
				ed.commands.setContent(html, true);
			}
		}, 500);
	}, []);

	// Focus textarea or editor on view change
	useEffect(() => {
		if (viewMode === 'raw' && rawTextareaRef.current) {
			rawTextareaRef.current.focus();
		} else if (viewMode === 'display') {
			const ed = editorRef.current;
			if (ed) ed.commands.focus();
		}
	}, [viewMode]);

	// Alt+P (pure Alt) to toggle view mode — prevent π insertion — use e.code for Option
	useEffect(() => {
		function handleKey(e) {
			if (
				e.altKey &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.shiftKey &&
				(e.code === 'KeyP' || e.key.toLowerCase() === 'p')
			) {
				e.preventDefault();
				toggleView();
			}
		}
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, [toggleView]);

	const closeSlash = useCallback(() => {
		setSlashOpen(false);
		setSlashFilter('');
		slashOpenRef.current = false;
		slashFromRef.current = null;
	}, []);

	function insertEmbeddedPageNode(ed, from, entity) {
		ed.chain()
			.focus()
			.insertContentAt(from, {
				type: 'embeddedPage',
				attrs: {
					id: entity.id,
					title: entity.title,
					type: entity.type || 'note',
				},
			})
			.run();
		// Atom block inserted at `from`; park the cursor just after it so typing
		// continues below the card (Enter creates a new paragraph).
		try {
			const posAfter = from + 1;
			const safePos = Math.min(posAfter, ed.state.doc.content.size);
			const tr = ed.state.tr.setSelection(TextSelection.create(ed.state.doc, safePos));
			tr.setStoredMarks([]);
			ed.view.dispatch(tr);
			ed.view.focus();
		} catch {}
	}

	function closeEmbedPicker() {
		setEntityLinkOpen(false);
		setEntityLinkQuery('');
		setEntityLinkResults([]);
		pendingEmbedRef.current = false;
	}

	// Create a new note sub-page from the /page picker and embed it.
	async function createEmbeddedNote() {
		const title = entityLinkQuery.trim();
		const ed = editorRef.current;
		if (!title || !entityId || !ed) return;
		try {
			const e = await api.createEntity({ type: 'note', title, parent_id: entityId });
			pendingEmbedRef.current = false;
			dispatchEntityChanged();
			insertEmbeddedPageNode(ed, ed.state.selection.from, e);
			closeEmbedPicker();
		} catch {}
	}

	function insertEntityLink(entity) {
		const ed = editorRef.current;
		if (!ed) return;
		let from = ed.state.selection.from;
		// Mentions: replace the "@query" / "[[query" text with the chip.
		if (mentionFromRef.current != null) {
			const mStart = mentionFromRef.current;
			if (from > mStart) {
				try {
					ed.chain().focus().deleteRange({ from: mStart, to: from }).run();
				} catch {}
			}
			from = mStart;
			mentionFromRef.current = null;
			mentionModeRef.current = false;
			setMentionMode(false);
		}
		// /page embed: insert an embeddedPage block (+ backlink for existing refs).
		if (pendingEmbedRef.current) {
			pendingEmbedRef.current = false;
			if (entityId && entity.id !== entityId) {
				api.createLink(entityId, entity.id).catch(() => {});
			}
			insertEmbeddedPageNode(ed, from, entity);
			closeEmbedPicker();
			return;
		}
		// Create a backlink so the mentioned page shows this note under "Linked from".
		if (entityId && entity.id !== entityId) {
			api.createLink(entityId, entity.id).catch(() => {});
		}
		// Insert chip as atom inline node + trailing space so cursor lands outside and next typing is outside chip
		ed.chain()
			.focus()
			.insertContentAt(from, [
				{
					type: 'entityChip',
					attrs: { id: entity.id, title: entity.title, type: entity.type || 'note' },
				},
				{ type: 'text', text: ' ' },
			])
			.run();
		try {
			// entityChip is an atom (size 1) + trailing space = 2
			const posAfter = from + 2;
			const docSize = ed.state.doc.content.size;
			const safePos = Math.min(posAfter, docSize);
			const tr = ed.state.tr.setSelection(TextSelection.create(ed.state.doc, safePos));
			tr.setStoredMarks([]);
			ed.view.dispatch(tr);
			ed.view.focus();
		} catch {}
		setEntityLinkOpen(false);
		setEntityLinkQuery('');
		setEntityLinkResults([]);
	}

	function normalizeUrl(raw) {
		const value = raw.trim();
		if (!value) return null;
		if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith('/')) return value;
		return `https://${value}`;
	}

	function submitUrl() {
		const url = normalizeUrl(urlInput);
		const ed = editorRef.current;
		if (!url || !ed) {
			setUrlPopup(null);
			return;
		}
		if (urlPopup?.mode === 'image') {
			ed.chain().focus().setImage({ src: url }).run();
		} else if (urlPopup?.mode === 'embed') {
			ed.chain()
				.focus()
				.insertContent({ type: 'embed', attrs: { src: url } })
				.run();
		} else if (urlPopup?.href) {
			// Editing an existing web link — retarget the link mark by href so we
			// never build a selection at a raw DOM position (which can throw).
			const range = findLinkRange(ed.state.doc, urlPopup.href);
			if (range) {
				const linkMark = ed.schema.marks.link;
				const tr = ed.state.tr
					.removeMark(range.from, range.to, linkMark)
					.addMark(range.from, range.to, linkMark.create({ href: url }));
				ed.view.dispatch(tr);
				ed.commands.focus();
			}
		} else {
			const { empty, from } = ed.state.selection;
			if (empty) {
				ed.chain()
					.focus()
					.insertContent(url)
					.setTextSelection({ from, to: from + url.length })
					.setLink({ href: url })
					.run();
				// Move the cursor just after the link and clear stored marks so the
				// next typed characters aren't absorbed into the link mark.
				try {
					const pos = from + url.length;
					const tr = ed.state.tr
						.setSelection(TextSelection.create(ed.state.doc, pos))
						.setStoredMarks([]);
					ed.view.dispatch(tr);
					ed.view.focus();
				} catch {}
			} else {
				ed.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
			}
		}
		setUrlPopup(null);
		setUrlInput('');
	}

	function removeLink() {
		const ed = editorRef.current;
		if (ed && urlPopup?.href) {
			const range = findLinkRange(ed.state.doc, urlPopup.href);
			if (range) {
				const tr = ed.state.tr.removeMark(range.from, range.to, ed.schema.marks.link);
				ed.view.dispatch(tr);
				ed.commands.focus();
			}
		}
		setUrlPopup(null);
		setUrlInput('');
	}
	useEffect(() => {
		if (urlPopup && urlRef.current) urlRef.current.focus();
	}, [urlPopup]);

	// When the popup closes (input unmounts, focus falls to <body>), put focus
	// back on the editor so the next keystroke isn't lost, and park the cursor
	// just AFTER the link (with no stored marks) so typing doesn't extend it.
	const urlPopupWasOpenRef = useRef(false);
	const urlHrefRef = useRef(null);
	useEffect(() => {
		if (urlPopup) {
			urlPopupWasOpenRef.current = true;
			urlHrefRef.current = urlPopup.href || null;
		} else if (urlPopupWasOpenRef.current) {
			urlPopupWasOpenRef.current = false;
			const ed = editorRef.current;
			if (ed) {
				ed.commands.focus();
				const href = urlHrefRef.current;
				if (href) {
					const range = findLinkRange(ed.state.doc, href);
					if (range) {
						try {
							const tr = ed.state.tr
								.setSelection(TextSelection.create(ed.state.doc, range.to))
								.setStoredMarks([]);
							ed.view.dispatch(tr);
						} catch {}
					}
				}
			}
		}
	}, [urlPopup]);

	// Close the URL popup on outside click or Escape
	useEffect(() => {
		if (!urlPopup) return;
		function handleClick(e) {
			if (urlRef.current && !urlRef.current.contains(e.target)) setUrlPopup(null);
		}
		function handleKey(e) {
			if (e.key === 'Escape') setUrlPopup(null);
		}
		document.addEventListener('mousedown', handleClick);
		document.addEventListener('keydown', handleKey);
		return () => {
			document.removeEventListener('mousedown', handleClick);
			document.removeEventListener('keydown', handleKey);
		};
	}, [urlPopup]);

	// Inline database block node (defined here so it can navigate entities).
	const databaseViewNode = useMemo(
		() =>
			Node.create({
				name: 'databaseView',
				group: 'block',
				atom: true,
				selectable: true,
				draggable: true,
				addAttributes() {
					return { filter: { default: 'all' }, value: { default: '' } };
				},
				parseHTML() {
					return [{ tag: 'div[data-database-view]' }];
				},
				renderHTML({ node }) {
					return [
						'div',
						{
							'data-database-view': '',
							'data-filter': node.attrs.filter,
							'data-value': node.attrs.value,
						},
					];
				},
				addNodeView() {
					return ReactNodeViewRenderer((props) => (
						<DatabaseViewComponent {...props} onNavigate={onEntityNavigate} />
					));
				},
			}),
		[onEntityNavigate],
	);

	// TOC block + embed block nodes.
	const tocNode = useMemo(
		() =>
			Node.create({
				name: 'toc',
				group: 'block',
				atom: true,
				selectable: true,
				parseHTML() {
					return [{ tag: 'div[data-toc]' }];
				},
				renderHTML() {
					return ['div', { 'data-toc': '' }];
				},
				addNodeView() {
					return ReactNodeViewRenderer(TocView);
				},
			}),
		[],
	);

	const embedNode = useMemo(
		() =>
			Node.create({
				name: 'embed',
				group: 'block',
				atom: true,
				selectable: true,
				addAttributes() {
					return { src: { default: '' }, kind: { default: 'iframe' } };
				},
				parseHTML() {
					return [{ tag: 'div[data-embed]' }];
				},
				renderHTML({ node }) {
					return [
						'div',
						{ 'data-embed': '', class: 'embed-block' },
						[
							'iframe',
							{
								src: node.attrs.src,
								frameBorder: '0',
								allowFullScreen: 'true',
								style: 'width:100%;height:360px;border:0;border-radius:8px;',
							},
						],
					];
				},
			}),
		[],
	);

	// Embedded page block: clickable inline card referencing another note.
	const embeddedPageNode = useMemo(
		() =>
			Node.create({
				name: 'embeddedPage',
				group: 'block',
				atom: true,
				selectable: true,
				draggable: true,
				addAttributes() {
					return {
						id: { default: null },
						title: { default: '' },
						type: { default: 'note' },
					};
				},
				parseHTML() {
					return [{ tag: 'div[data-embedded-page]' }];
				},
				renderHTML({ node }) {
					return [
						'div',
						{
							'data-embedded-page': '',
							'data-id': node.attrs.id,
							'data-title': node.attrs.title,
							'data-type': node.attrs.type,
						},
					];
				},
				addNodeView() {
					return ReactNodeViewRenderer((props) => (
						<EmbeddedPageView {...props} onNavigate={onEntityNavigate} />
					));
				},
			}),
		[onEntityNavigate],
	);

	const editor = useEditor({
		extensions: [
			StarterKit.configure({ heading: { levels: [1, 2, 3] }, codeBlock: false }),
			CodeBlockLowlight.configure({ lowlight }),
			TaskList,
			TaskItem.configure({ nested: true }),
			Link.configure({ openOnClick: false }),
			ResizableImage.configure({
				inline: false,
				allowBase64: true,
				HTMLAttributes: { class: 'tiptap-image' },
			}),
			Highlight.configure({ multicolor: true }),
			Table.configure({ resizable: true }),
			TableRow,
			TableHeader,
			TableCell,
			Details.configure({ open: false }),
			DetailsSummary,
			DetailsContent,
			Callout,
			Flashcard,
			ClozeCard,
			EntityChip,
			databaseViewNode,
			tocNode,
			embedNode,
			embeddedPageNode,
			AutoRender,
		],
		content: '',
		editorProps: {
			attributes: { class: 'ProseMirror' },
			handlePaste(view, event) {
				const files = Array.from(event.clipboardData?.files || []).filter((f) =>
					f.type.startsWith('image/'),
				);
				if (files.length > 0) {
					event.preventDefault();
					files.forEach((f) => insertImageFile(f));
					return true;
				}
				return false;
			},
			handleDrop(view, event) {
				const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
					f.type.startsWith('image/'),
				);
				if (files.length > 0) {
					event.preventDefault();
					files.forEach((f) => insertImageFile(f));
					return true;
				}
				return false;
			},
		},
		onCreate: ({ editor }) => {
			editorRef.current = editor;

			// Deterministic callout Enter handling: pressing Enter on the empty last
			// paragraph of a callout exits it; otherwise it adds a paragraph inside.
			// Handled in the capture phase so ProseMirror's splitBlock can't race it.
			editor.view.dom.addEventListener(
				'keydown',
				(event) => {
					if (event.key !== 'Enter') return;
					const ed = editorRef.current;
					if (!ed) return;
					const { $from } = ed.state.selection;
					if (!$from.parent.isTextblock) return;
					const callout = $from.node(-1);
					if (!callout || callout.type.name !== 'callout') return;
					event.preventDefault();
					event.stopPropagation();
					const isLast = $from.parent === callout.lastChild;
					if (isLast && $from.parent.textContent === '') {
						const pos = $from.before(-1);
						const end = pos + callout.nodeSize;
						ed.chain()
							.focus()
							.insertContentAt({ from: pos, to: end }, callout.content.toJSON())
							.setTextSelection(ed.state.doc.content.size - 1)
							.run();
					} else {
						const after = $from.after($from.depth);
						const emptyPara = ed.state.schema.nodes.paragraph.create();
						ed.chain()
							.focus()
							.insertContentAt(after, emptyPara.toJSON())
							.setTextSelection(after + 1)
							.run();
					}
				},
				true,
			);

			editor.view.dom.addEventListener(
				'keydown',
				(event) => {
					if (!slashOpenRef.current) return;
					const items = filteredRef.current;
					const len = items.length;
					if (len === 0) return;
					if (event.key === 'ArrowDown') {
						event.preventDefault();
						slashIndexRef.current = (slashIndexRef.current + 1) % len;
						setSlashIndex(slashIndexRef.current);
					} else if (event.key === 'ArrowUp') {
						event.preventDefault();
						slashIndexRef.current = (slashIndexRef.current - 1 + len) % len;
						setSlashIndex(slashIndexRef.current);
					} else if (event.key === 'Enter' || event.key === 'Tab') {
						event.preventDefault();
						const item = items[slashIndexRef.current];
						if (item.key === 'entityLink') {
							const ed = editorRef.current;
							if (ed && slashFromRef.current) {
								const curFrom = ed.state.selection.from;
								const slashPos = slashFromRef.current;
								ed.chain()
									.focus()
									.deleteRange({ from: slashPos - 1, to: curFrom })
									.run();
								cleanupSlashRef.current = null;
							}
							closeSlash();
							setEntityLinkOpen(true);
							setEntityLinkQuery('');
							setEntityLinkResults([]);
						} else {
							insertBlock(item.key);
						}
					}
				},
				true,
			);
		},
		onUpdate: ({ editor }) => {
			const { from } = editor.state.selection;

			// ---- Mention tracking ("@" / "[[" -> entity link popup, inline) ----
			if (mentionFromRef.current != null) {
				const mStart = mentionFromRef.current;
				const len = mentionLenRef.current;
				const within = mStart > 0 && mStart + len <= editor.state.doc.content.size;
				const trigger = within ? editor.state.doc.textBetween(mStart, mStart + len) : '';
				if (trigger !== (len === 2 ? '[[' : '@')) {
					// Trigger was deleted — close the popup, keep the plain text.
					mentionFromRef.current = null;
					mentionModeRef.current = false;
					setMentionMode(false);
					setEntityLinkOpen(false);
					setEntityLinkQuery('');
					setEntityLinkResults([]);
				} else {
					const query = editor.state.doc.textBetween(mStart + len, from);
					setEntityLinkQuery(query);
					if (from >= mStart) {
						const coords = editor.view.coordsAtPos(from);
						if (Number.isFinite(coords.left)) {
							setSlashPos({ x: coords.left, y: coords.bottom });
						}
					}
				}
			}
			// Open a mention when "@" or "[[" is typed (not inside code, no other
			// popup already open).
			if (
				mentionFromRef.current == null &&
				!slashOpenRef.current &&
				!entityLinkOpen &&
				from > 0 &&
				!editor.isActive('codeBlock')
			) {
				const two = from >= 2 ? editor.state.doc.textBetween(from - 2, from) : '';
				const one = editor.state.doc.textBetween(from - 1, from);
				let mStart = null;
				let mLen = 1;
				if (two === '[[') {
					mStart = from - 2;
					mLen = 2;
				} else if (one === '@') {
					mStart = from - 1;
					mLen = 1;
				}
				if (mStart != null) {
					const coords = editor.view.coordsAtPos(from);
					if (Number.isFinite(coords.left)) {
						setSlashPos({ x: coords.left, y: coords.bottom });
					}
					mentionFromRef.current = mStart;
					mentionLenRef.current = mLen;
					mentionModeRef.current = true;
					setMentionMode(true);
					setEntityLinkOpen(true);
					setEntityLinkQuery('');
					setEntityLinkResults([]);
				}
			}

			// If the stored slash marker no longer points at a '/', drop it so a
			// fresh '/' can open the menu (fast typing can leave this stale).
			if (slashFromRef.current) {
				const pos = slashFromRef.current;
				const within = pos > 0 && pos <= editor.state.doc.content.size;
				const stillSlash = within && editor.state.doc.textBetween(pos - 1, pos) === '/';
				if (!stillSlash) {
					slashFromRef.current = null;
					slashOpenRef.current = false;
					setSlashOpen(false);
					setSlashFilter('');
					cleanupSlashRef.current = null;
				}
			}

			if (!slashOpenRef.current) {
				if (from > 0) {
					const charBefore = editor.state.doc.textBetween(from - 1, from);
					if (charBefore === '/' && !editor.isActive('codeBlock')) {
						const coords = editor.view.coordsAtPos(from);
						setSlashPos({ x: coords.left, y: coords.bottom });
						setSlashOpen(true);
						setSlashFilter('');
						slashOpenRef.current = true;
						slashFromRef.current = from;
						cleanupSlashRef.current = from;
						slashIndexRef.current = 0;
						setSlashIndex(0);
						return;
					}
				}
			} else if (slashFromRef.current) {
				const pos = slashFromRef.current;
				if (pos > 0 && pos <= editor.state.doc.content.size) {
					const charAtSlash = editor.state.doc.textBetween(pos - 1, pos);
					if (charAtSlash !== '/') {
						closeSlash();
						return;
					}
					const filterText = editor.state.doc.textBetween(pos, from);
					setSlashFilter(filterText);
					if (pos < from) {
						const coords = editor.view.coordsAtPos(pos);
						setSlashPos({ x: coords.left, y: coords.bottom });
					}
				} else {
					closeSlash();
					return;
				}
			}

			if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
			saveTimerRef.current = setTimeout(() => {
				saveTimerRef.current = null;
				const json = JSON.stringify(editor.getJSON());
				scheduleSave(json);
			}, 1500);
		},
	});

	useEffect(() => {
		if (filteredItems.length > 0 && slashIndexRef.current >= filteredItems.length) {
			slashIndexRef.current = 0;
			setSlashIndex(0);
		}
	}, [filteredItems.length]);

	// Bubble toolbar: show on text selection (hide until needed)
	useEffect(() => {
		if (!editor) return;
		const updateBubble = () => {
			const { from, to, empty } = editor.state.selection;
			if (empty || zen || viewMode === 'raw') {
				setBubble(null);
				return;
			}
			if (editor.isActive('codeBlock')) {
				setBubble(null);
				return;
			}
			try {
				const start = editor.view.coordsAtPos(from);
				const end = editor.view.coordsAtPos(to);
				if (!Number.isFinite(start.left) || !Number.isFinite(end.left)) {
					setBubble(null);
					return;
				}
				const x = (start.left + end.left) / 2;
				const y = Math.min(start.top, end.top);
				setBubble({ x: coord(x), y: coord(y) });
			} catch {
				setBubble(null);
			}
		};
		editor.on('selectionUpdate', updateBubble);
		editor.on('transaction', updateBubble);
		return () => {
			editor.off('selectionUpdate', updateBubble);
			editor.off('transaction', updateBubble);
		};
	}, [editor, zen, viewMode]);

	useEffect(() => {
		if (!editor || !content || initializedRef.current) return;
		// Deferred past the commit phase: setContent mounts React node views
		// synchronously, and doing that inside the effect itself trips React's
		// "flushSync called from inside a lifecycle method" warning (dev-only,
		// harmless, but noisy). A zero-delay task runs outside rendering.
		let cancelled = false;
		const task = setTimeout(() => {
			if (cancelled) return;
			try {
				const parsed = JSON.parse(content);
				if (parsed && parsed.type === 'doc') {
					editor.commands.setContent(parsed);
					// Convert any legacy link-mark entity chips to atom entityChip nodes so cursor can't go inside
					try {
						const tr = editor.state.tr;
						const converted = convertEntityLinksToChips(tr, editor.schema);
						if (converted) editor.view.dispatch(converted);
					} catch {}
					initializedRef.current = true;
					return;
				}
			} catch {}
			// Not valid JSON — treat as raw markdown
			const html = marked.parse(content);
			editor.commands.setContent(html, true);
			try {
				const tr = editor.state.tr;
				const converted = convertEntityLinksToChips(tr, editor.schema);
				if (converted) editor.view.dispatch(converted);
			} catch {}
			initializedRef.current = true;
		}, 0);
		return () => {
			cancelled = true;
			clearTimeout(task);
		};
	}, [editor, content]);

	useEffect(() => {
		if (!editor) return;
		// On mousedown, prevent the cursor from landing INSIDE link text (so you
		// can't type into a link). The check is position-based (posAtCoords), so
		// clicking just right of a link — in its padded hit area — still places
		// the cursor there and typing works.
		const mousedown = (event) => {
			const link = event.target.closest('a');
			if (!link || !link.getAttribute('href')) return;
			if (!/^https?:\/\//i.test(link.getAttribute('href'))) return;
			const hit = editor.view.posAtCoords({
				left: event.clientX,
				top: event.clientY,
			});
			if (!hit) return;
			try {
				const inLink = editor.state.doc
					.resolve(hit.pos)
					.marks()
					.some((m) => m.type.name === 'link');
				if (inLink) event.preventDefault();
			} catch {}
		};
		// Click handling for links: open the menu only when the click point is
		// actually inside the link text.
		const handler = (event) => {
			const link = event.target.closest('a');
			if (link && link.getAttribute('href')) {
				const href = link.getAttribute('href');
				const m = href.match(/^\/entity\/([^/]+)$/);
				if (m) {
					event.preventDefault();
					event.stopPropagation();
					if (onEntityNavigate) {
						onEntityNavigate(m[1], link.textContent, 'note', null, event.shiftKey);
					}
				} else if (/^https?:\/\//i.test(href)) {
					// Shift+click opens the link directly (no popup)
					if (event.shiftKey) {
						event.preventDefault();
						event.stopPropagation();
						openInNewTab(href);
						return;
					}
					// Open the menu only when the click point is actually inside the
					// link text (posAtCoords is independent of the placed cursor,
					// which SkipInsideLink pushes to the link boundary). Clicking in
					// the link's padded hit area / right of it lets normal typing work.
					const hit = editor.view.posAtCoords({
						left: event.clientX,
						top: event.clientY,
					});
					let inLink = false;
					if (hit) {
						try {
							inLink = editor.state.doc
								.resolve(hit.pos)
								.marks()
								.some((m2) => m2.type.name === 'link');
						} catch {}
					}
					if (!inLink) return;
					event.preventDefault();
					event.stopPropagation();
					const rect = link.getBoundingClientRect();
					setUrlPopup({ mode: 'link', x: rect.left, y: rect.bottom + 4, href });
					setUrlInput(href);
					// Park the cursor just after the link so typing after the popup
					// closes doesn't land inside the link.
					const range = findLinkRange(editor.state.doc, href);
					if (range) {
						try {
							const tr = editor.state.tr
								.setSelection(TextSelection.create(editor.state.doc, range.to))
								.setStoredMarks([]);
							editor.view.dispatch(tr);
						} catch {}
					}
				}
			}
		};
		editor.view.dom.addEventListener('mousedown', mousedown, true);
		editor.view.dom.addEventListener('click', handler, true);
		return () => {
			editor.view.dom.removeEventListener('mousedown', mousedown, true);
			editor.view.dom.removeEventListener('click', handler, true);
		};
	}, [editor, onEntityNavigate]);

	useEffect(() => {
		if (!editor) return;
		const handler = (event) => {
			const chip = event.target.closest('[data-entity-chip]');
			if (chip && chip.getAttribute('data-id')) {
				const id = chip.getAttribute('data-id');
				const title = chip.textContent || '';
				const type = chip.getAttribute('data-type') || 'note';
				event.preventDefault();
				event.stopPropagation();
				if (onEntityNavigate) {
					onEntityNavigate(id, title, type, null, event.shiftKey);
				}
			}
		};
		editor.view.dom.addEventListener('click', handler, true);
		return () => editor.view.dom.removeEventListener('click', handler, true);
	}, [editor, onEntityNavigate]);

	useEffect(() => {
		if (!slashOpen) return;
		function handleKey(e) {
			if (e.key === 'Escape') {
				closeSlash();
			}
		}
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, [slashOpen, closeSlash]);

	useEffect(() => {
		return () => {
			if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
			if (saveTimerRef.current) {
				clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
			}
			// Flush any unsaved content on unmount (fire-and-forget — backend must be up)
			if (onSaveRef.current && pendingContentRef.current !== null) {
				const contentToSave = pendingContentRef.current;
				pendingContentRef.current = null;
				try {
					onSaveRef.current(contentToSave).catch(() => {});
				} catch {}
			}
			if (rawSyncRef.current) clearTimeout(rawSyncRef.current);
		};
	}, []);

	useEffect(() => {
		if (openLangPos === null) return;
		function handleClick(e) {
			if (e.target.closest('.code-lang-select-wrap')) return;
			setOpenLangPos(null);
		}
		document.addEventListener('mousedown', handleClick);
		return () => document.removeEventListener('mousedown', handleClick);
	}, [openLangPos]);

	useEffect(() => {
		if (!editor || !editorContentRef.current) {
			setCodeBlocks([]);
			return;
		}
		const container = editorContentRef.current;
		const syncCodeBlocks = () => {
			const containerRect = container.getBoundingClientRect();
			const blocks = [];
			editor.state.doc.descendants((node, pos) => {
				if (node.type.name !== 'codeBlock') return;
				const block = editor.view.nodeDOM(pos);
				if (!block) return;
				const blockRect = block.getBoundingClientRect();
				blocks.push({
					pos,
					language: node.attrs.language || '',
					left: blockRect.left - containerRect.left,
					top: blockRect.top - containerRect.top,
					width: blockRect.width,
				});
			});
			setCodeBlocks(blocks);
		};
		syncCodeBlocks();
		editor.on('transaction', syncCodeBlocks);
		window.addEventListener('resize', syncCodeBlocks);
		window.addEventListener('scroll', syncCodeBlocks, true);
		return () => {
			editor.off('transaction', syncCodeBlocks);
			window.removeEventListener('resize', syncCodeBlocks);
			window.removeEventListener('scroll', syncCodeBlocks, true);
		};
	}, [editor]);

	function copyCodeBlock(pos) {
		const node = editor.state.doc.nodeAt(pos);
		const text = node?.textContent || '';
		navigator.clipboard
			.writeText(text)
			.then(() => toast('Code copied', 'success'))
			.catch(() => toast('Could not copy code', 'error'));
	}

	function downloadCodeBlock(block) {
		const node = editor.state.doc.nodeAt(block.pos);
		const blob = new Blob([node?.textContent || ''], { type: 'text/plain' });
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = `code-block-${block.pos}.${block.language || 'txt'}`;
		link.click();
		URL.revokeObjectURL(url);
	}

	function applyEntityLinkResults(list) {
		const results = filterEntityLinkResults(
			list,
			entityLinkQueryRef.current,
			pendingEmbedRef.current,
			mentionModeRef.current,
		);
		setEntityLinkResults(results);
		setEntityLinkIndex(0);
		entityLinkIndexRef.current = 0;
	}

	// A new session starts on every open/close. Closing clears the cache and
	// invalidates any in-flight fetch so a stale response can't set state;
	// reopening fetches fresh so newly created/renamed entities show up.
	useEffect(() => {
		entityLinkSessionRef.current += 1;
		if (!entityLinkOpen) {
			entityLinkCacheRef.current = null;
			entityLinkFetchRef.current = null;
		}
	}, [entityLinkOpen]);

	// Debounced (200ms, same as before): fetch the workspace entity list ONCE
	// per open session (mentions, /entity, /page), then re-filter that cached
	// list locally on every query change. The first fetch is debounced against
	// the query too, so typing "@Target" quickly never flashes the recent list.
	useEffect(() => {
		if (!entityLinkOpen) return;
		const timer = setTimeout(async () => {
			const cached = entityLinkCacheRef.current;
			if (cached) {
				applyEntityLinkResults(cached);
				return;
			}
			const session = entityLinkSessionRef.current;
			let inflight = entityLinkFetchRef.current;
			if (!inflight || inflight.session !== session) {
				inflight = { session, promise: api.getPickerEntities() };
				entityLinkFetchRef.current = inflight;
			}
			try {
				const list = await inflight.promise;
				if (entityLinkSessionRef.current !== session) return;
				if (entityLinkCacheRef.current == null) entityLinkCacheRef.current = list;
			} catch {
				if (entityLinkSessionRef.current === session && entityLinkFetchRef.current === inflight) {
					entityLinkFetchRef.current = null;
				}
				return;
			}
			const list = entityLinkCacheRef.current;
			if (list) applyEntityLinkResults(list);
		}, 200);
		return () => clearTimeout(timer);
	}, [entityLinkQuery, entityLinkOpen]);

	function closeEntityLink() {
		setEntityLinkOpen(false);
		setEntityLinkQuery('');
		setEntityLinkResults([]);
		// Mentions: keep the typed "@text" / "[[text" as plain text.
		mentionFromRef.current = null;
		mentionModeRef.current = false;
		setMentionMode(false);
		pendingEmbedRef.current = false;
		if (cleanupSlashRef.current) {
			const ed = editorRef.current;
			if (ed) {
				const curFrom = ed.state.selection.from;
				const slashPos = cleanupSlashRef.current;
				ed.chain()
					.focus()
					.deleteRange({ from: slashPos - 1, to: curFrom })
					.run();
			}
			cleanupSlashRef.current = null;
		}
	}

	useEffect(() => {
		if (!entityLinkOpen) return;
		function handleClick(e) {
			if (entityLinkRef.current && !entityLinkRef.current.contains(e.target)) {
				closeEntityLink();
			}
		}
		document.addEventListener('mousedown', handleClick);
		return () => document.removeEventListener('mousedown', handleClick);
	}, [entityLinkOpen]);

	useEffect(() => {
		if (!entityLinkOpen) return;
		// This window handler is for the slash /entity and /page flows where the
		// popup input has focus. Mentions type inline in the editor, so they use
		// a separate capture-phase handler below.
		function handleKey(e) {
			if (mentionModeRef.current) return;
			const len = entityLinkResults.length;
			if (e.key === 'Escape') {
				closeEntityLink();
			} else if (len > 0 && e.key === 'ArrowDown') {
				e.preventDefault();
				entityLinkIndexRef.current = (entityLinkIndexRef.current + 1) % len;
				setEntityLinkIndex(entityLinkIndexRef.current);
			} else if (len > 0 && e.key === 'ArrowUp') {
				e.preventDefault();
				entityLinkIndexRef.current = (entityLinkIndexRef.current - 1 + len) % len;
				setEntityLinkIndex(entityLinkIndexRef.current);
			} else if (len > 0 && (e.key === 'Enter' || e.key === 'Tab')) {
				e.preventDefault();
				insertEntityLink(entityLinkResults[entityLinkIndexRef.current]);
			} else if (
				pendingEmbedRef.current &&
				entityLinkQuery.trim() &&
				len === 0 &&
				e.key === 'Enter'
			) {
				// No matching note: Enter creates a new sub-page from the query.
				e.preventDefault();
				createEmbeddedNote();
			}
		}
		window.addEventListener('keydown', handleKey);
		return () => window.removeEventListener('keydown', handleKey);
	}, [entityLinkOpen, entityLinkResults, entityLinkQuery]);

	// Mention keyboard handling: capture on the editor DOM so Enter/arrows are
	// intercepted BEFORE ProseMirror (which would otherwise insert a paragraph).
	useEffect(() => {
		if (!editor || !entityLinkOpen) return;
		const handleKey = (event) => {
			if (!mentionModeRef.current) return;
			const len = entityLinkResults.length;
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				closeEntityLink();
			} else if (len > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
				event.preventDefault();
				event.stopPropagation();
				entityLinkIndexRef.current =
					(entityLinkIndexRef.current + (event.key === 'ArrowDown' ? 1 : -1) + len) % len;
				setEntityLinkIndex(entityLinkIndexRef.current);
			} else if (len > 0 && (event.key === 'Enter' || event.key === 'Tab')) {
				event.preventDefault();
				event.stopPropagation();
				insertEntityLink(entityLinkResults[entityLinkIndexRef.current]);
			}
		};
		editor.view.dom.addEventListener('keydown', handleKey, true);
		return () => editor.view.dom.removeEventListener('keydown', handleKey, true);
	}, [editor, entityLinkOpen, entityLinkResults]);

	const focusRef = useRef(null);
	focusRef.current = () => {
		if (viewMode === 'raw' && rawTextareaRef.current) {
			rawTextareaRef.current.focus();
		} else if (editor) {
			editor.commands.focus();
		}
	};
	useImperativeHandle(ref, () => ({
		focus() {
			focusRef.current();
		},
		// Force an immediate flush of any pending edits (:w command)
		async saveNow() {
			// Raw markdown view manages its own saves; only the rich editor here.
			if (viewModeRef.current === 'raw') return;
			if (saveTimerRef.current) {
				clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
			}
			const ed = editorRef.current;
			if (!ed || !onSaveRef.current) return;
			// onUpdate debounces when pending content is captured — pipe the
			// live doc straight through so :w always saves.
			pendingContentRef.current = null;
			const json = JSON.stringify(ed.getJSON());
			try {
				await onSaveRef.current(json);
			} catch {}
		},
		// Append flashcard blocks to the live doc (AI flashcards modal), then
		// save through the normal path so content + card sync persist together.
		// Cards live in the doc as the single source of truth: this way they
		// survive later note edits (a DB-only write would be wiped by the next
		// doc save, whose sync replaces cards with doc blocks). Flushes any
		// pending raw text first so in-flight typing is preserved, and skips
		// cards already present as blocks.
		async insertFlashcards(cards) {
			const list = (Array.isArray(cards) ? cards : [])
				.map((c) => ({
					front: String(c.front || '').trim(),
					back: String(c.back || '').trim(),
				}))
				.filter((c) => c.front && c.back);
			if (list.length === 0) return 0;
			if (rawSyncRef.current) {
				clearTimeout(rawSyncRef.current);
				rawSyncRef.current = null;
			}
			const ed = editorRef.current;
			if (!ed || !onSaveRef.current) return 0;
			// Flush pending raw textarea text into the live doc first
			if (viewModeRef.current === 'raw' && rawDraftRef.current !== '') {
				const html = marked.parse(rawDraftRef.current);
				ed.commands.setContent(html, true);
			}
			// Skip cards already present as blocks (match on front+back)
			const seen = new Set();
			try {
				const walk = (n) => {
					if (!n) return;
					if (n.type === 'flashcard') {
						const f = String(n.attrs?.front || '').trim();
						const b = String(n.attrs?.back || '').trim();
						if (f && b) seen.add(`${f}::${b}`);
					}
					if (Array.isArray(n.content)) n.content.forEach(walk);
				};
				(ed.getJSON()?.content || []).forEach(walk);
			} catch {}
			const fresh = list.filter((c) => !seen.has(`${c.front}::${c.back}`));
			if (fresh.length === 0) return 0;
			const toInsert = fresh.map((c) => ({
				type: 'flashcard',
				attrs: { front: c.front, back: c.back },
			}));
			// Ensure a trailing empty paragraph so the caret below has a safe
			// text home (docs otherwise end on an atom block)
			const last = ed.state.doc.lastChild;
			if (
				!(
					last &&
					last.type.name === 'paragraph' &&
					last.content.size === 0
				)
			) {
				toInsert.push({ type: 'paragraph' });
			}
			ed.chain()
				.focus()
				.insertContentAt(ed.state.doc.content.size, toInsert)
				.run();
			// Park the caret inside the trailing paragraph. Without this the
			// selection is left on the last card (node selection) and the next
			// keystroke silently REPLACES it with typed text — card deleted
			// with no trace, exactly the loss this fixes.
			try {
				const end = ed.state.doc.content.size;
				ed.chain().focus().setTextSelection(Math.max(0, end - 2)).run();
			} catch {}
			// Keep the raw textarea from going stale (a stale flush would wipe
			// the inserted blocks on the next raw keystroke)
			if (viewModeRef.current === 'raw') {
				const md = turndown.turndown(ed.getHTML());
				rawDraftRef.current = md;
				rawOriginalRef.current = md;
				setRawDraft(md);
			}
			if (saveTimerRef.current) {
				clearTimeout(saveTimerRef.current);
				saveTimerRef.current = null;
			}
			pendingContentRef.current = null;
			const json = JSON.stringify(ed.getJSON());
			try {
				await onSaveRef.current(json);
			} catch {
				return 0;
			}
			return fresh.length;
		},
	}));

	if (!editor) return null;

	return (
		<div className={`editor-wrapper${zen ? ' editor-wrapper-zen' : ''}`}>
			{!zen && bubble && (
				<div
					className="editor-toolbar editor-toolbar-bubble"
					style={{ left: bubble.x, top: bubble.y - 48 }}
				>
					<button
						className={`editor-toolbar-btn${editor.isActive('taskList') ? ' active' : ''}`}
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => editor.chain().focus().toggleTaskList().run()}
						title="Task list"
					>
						<ListTodo size={14} />
						<span className="tb-label">Tasks</span>
					</button>
					<span className="editor-toolbar-sep" />
					<button
						className={`editor-toolbar-btn${viewMode === 'raw' ? ' active' : ''}`}
						onMouseDown={(e) => e.preventDefault()}
						onClick={toggleView}
						title={viewMode === 'raw' ? 'Rich display (Alt+P)' : 'Raw source (Alt+P)'}
					>
						{viewMode === 'raw' ? 'Display' : 'Raw'}
					</button>
					<button
						className="editor-toolbar-btn"
						onMouseDown={(e) => e.preventDefault()}
						onClick={(e) => {
							const rect = e.currentTarget.getBoundingClientRect();
							setSlashPos({ x: rect.left, y: rect.bottom });
							setEntityLinkOpen(true);
							setEntityLinkQuery('');
							setEntityLinkResults([]);
						}}
						title="Link to another entity"
					>
						<LinkIcon size={14} />
						<span className="tb-label">Link</span>
					</button>
				</div>
			)}
			{editor.isActive('table') && (
				<div className="table-controls">
					<span className="table-controls-label">Table</span>
					<button
						className="table-ctl"
						title="Add row below"
						onClick={() => editor.chain().focus().addRowAfter().run()}
					>
						<Plus size={12} /> Row
					</button>
					<button
						className="table-ctl"
						title="Delete current row"
						onClick={() => editor.chain().focus().deleteRow().run()}
					>
						<Minus size={12} /> Row
					</button>
					<button
						className="table-ctl"
						title="Add column to the right"
						onClick={() => editor.chain().focus().addColumnAfter().run()}
					>
						<Plus size={12} /> Column
					</button>
					<button
						className="table-ctl"
						title="Delete current column"
						onClick={() => editor.chain().focus().deleteColumn().run()}
					>
						<Minus size={12} /> Column
					</button>
					<button
						className="table-ctl table-ctl-danger"
						title="Delete the whole table"
						onClick={() => editor.chain().focus().deleteTable().run()}
					>
						<Trash2 size={12} /> Delete table
					</button>
					<span className="table-controls-hint">Drag column edges to resize</span>
				</div>
			)}
			{editor.isActive('image') &&
				(() => {
					const current = Number(editor.getAttributes('image').width) || 100;
					return (
						<div className="table-controls img-size-bar">
							<span className="table-controls-label">Image size</span>
							{[25, 50, 75, 100].map((n) => (
								<button
									key={n}
									className={`table-ctl${current === n ? ' active' : ''}`}
									title={`Image width ${n}%`}
									onClick={() =>
										editor
											.chain()
											.focus()
											.updateAttributes('image', {
												width: n,
											})
											.run()
									}
								>
									{n}%
								</button>
							))}
						</div>
					);
				})()}
			<input
				ref={imageInputRef}
				type="file"
				accept="image/*"
				style={{ display: 'none' }}
				onChange={(e) => {
					const file = e.target.files && e.target.files[0];
					if (file) insertImageFile(file);
					e.target.value = '';
				}}
			/>
			{viewMode === 'raw' ? (
				<textarea
					ref={rawTextareaRef}
					className="editor-markdown"
					value={rawDraft}
					onChange={handleRawChange}
					spellCheck={false}
				/>
			) : (
				<div ref={editorContentRef} className="editor-content-wrap">
					<EditorContent editor={editor} />
					{codeBlocks.map((block) => (
						<div
							key={block.pos}
							className="code-lang-block-control"
							style={{ left: block.left, top: block.top, width: block.width }}
						>
							<div className="code-lang-block-left">
								<div className="code-lang-select-wrap">
									<button
										className="code-lang-select"
										aria-label="Code language"
										onMouseDown={(e) => e.preventDefault()}
										onClick={() =>
											setOpenLangPos(
												openLangPos === block.pos ? null : block.pos,
											)
										}
									>
										{block.language || 'Auto'}
										<span className="code-lang-arrow">▾</span>
									</button>
									{openLangPos === block.pos && (
										<div className="code-lang-dropdown">
											<button
												className={`code-lang-opt${!block.language ? ' active' : ''}`}
												onMouseDown={(e) => e.preventDefault()}
												onClick={() => {
													editor
														.chain()
														.focus()
														.setTextSelection(block.pos + 1)
														.updateAttributes('codeBlock', {
															language: null,
														})
														.run();
													setOpenLangPos(null);
												}}
											>
												Auto
											</button>
											{LANGUAGES.map((l) => (
												<button
													key={l}
													className={`code-lang-opt${block.language === l ? ' active' : ''}`}
													onMouseDown={(e) => e.preventDefault()}
													onClick={() => {
														editor
															.chain()
															.focus()
															.setTextSelection(block.pos + 1)
															.updateAttributes('codeBlock', {
																language: l,
															})
															.run();
														setOpenLangPos(null);
													}}
												>
													{l}
												</button>
											))}
										</div>
									)}
								</div>
							</div>
							<div className="code-lang-block-actions">
								<button
									className="code-block-action"
									title="Copy code"
									onClick={() => copyCodeBlock(block.pos)}
								>
									<Copy size={14} />
									Copy
								</button>
								<button
									className="code-block-action"
									title="Download code"
									onClick={() => downloadCodeBlock(block)}
								>
									<Download size={14} />
									Download
								</button>
							</div>
						</div>
					))}
				</div>
			)}
			{slashOpen && (
				<div
					className="slash-menu"
					style={{ left: coord(slashPos.x), top: coord(slashPos.y) + 4 }}
				>
					{filteredItems.length === 0 ? (
						<div className="slash-menu-empty">No match</div>
					) : (
						filteredItems.map((item, i) => {
							const showGroup = i === 0 || item.group !== filteredItems[i - 1].group;
							return (
								<div key={item.key + '-wrap'} className="slash-menu-row">
									{showGroup && !slashFilter && (
										<div className="slash-menu-group">{item.group}</div>
									)}
									<button
										key={item.key}
										className={`slash-menu-item${i === slashIndex ? ' active' : ''}`}
										onPointerDown={(e) => {
											e.preventDefault();
											e.stopPropagation();
											if (item.key === 'entityLink') {
												const ed = editorRef.current;
												const sf = slashFromRef.current;
												if (ed && sf) {
													const curFrom = ed.state.selection.from;
													ed.chain()
														.focus()
														.deleteRange({
															from: sf - 1,
															to: curFrom,
														})
														.run();
													cleanupSlashRef.current = null;
												}
												closeSlash();
												requestAnimationFrame(() => {
													setEntityLinkOpen(true);
													setEntityLinkQuery('');
													setEntityLinkResults([]);
												});
											} else {
												insertBlock(item.key);
											}
										}}
										onMouseEnter={() => {
											slashIndexRef.current = i;
											setSlashIndex(i);
										}}
									>
										<span className="slash-menu-icon">{item.icon}</span>
										{item.label}
									</button>
								</div>
							);
						})
					)}
				</div>
			)}
			{entityLinkOpen && (
				<div
					className="entity-link-popup"
					ref={entityLinkRef}
					style={{ left: coord(slashPos.x), top: coord(slashPos.y) + 4 }}
				>
					<input
						className="entity-link-search"
						placeholder={
							mentionMode
								? 'Type to link a page…'
								: pendingEmbedRef.current
									? 'Search a note… or type to create'
									: 'Search entities...'
						}
						value={entityLinkQuery}
						onChange={(e) => setEntityLinkQuery(e.target.value)}
						autoFocus={!mentionMode}
					/>
					{pendingEmbedRef.current && entityLinkQuery.trim() && (
						<button
							className="entity-link-item entity-link-create"
							onMouseDown={(ev) => ev.preventDefault()}
							onClick={createEmbeddedNote}
						>
							<Plus size={12} /> New note “{entityLinkQuery.trim()}”
						</button>
					)}
					{entityLinkResults.length === 0 ? (
						<div className="entity-link-empty">
							{entityLinkQuery
								? pendingEmbedRef.current
									? 'No matches — press Enter to create'
									: 'No matches'
								: 'Type to search...'}
						</div>
					) : (
						entityLinkResults.map((e, i) => (
							<button
								key={e.id}
								className={`entity-link-item${i === entityLinkIndex ? ' active' : ''}`}
								onMouseDown={(ev) => {
									ev.preventDefault();
								}}
								onMouseEnter={() => {
									entityLinkIndexRef.current = i;
									setEntityLinkIndex(i);
								}}
								onClick={() => {
									insertEntityLink(e);
								}}
							>
								<span className={`entity-type-dot ${e.type || 'note'}`} />
								{e.title}
							</button>
						))
					)}
				</div>
			)}
			{urlPopup && (
				<div
					className="editor-url-popup"
					ref={urlRef}
					style={{ left: coord(urlPopup.x), top: coord(urlPopup.y) }}
				>
					<div className="editor-url-label">
						{urlPopup.mode === 'image'
							? 'Image URL'
							: urlPopup.mode === 'embed'
								? 'Embed URL'
								: urlPopup.href
									? 'Edit link'
									: 'Link URL'}
					</div>
					<input
						className="editor-url-input"
						placeholder={
							urlPopup.mode === 'image'
								? 'https://example.com/image.png'
								: urlPopup.mode === 'embed'
									? 'https://www.youtube.com/watch?v=…'
									: 'https://example.com'
						}
						value={urlInput}
						onChange={(e) => setUrlInput(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === 'Enter') submitUrl();
							if (e.key === 'Escape') setUrlPopup(null);
						}}
					/>
					<div className="editor-url-footer">
						{urlPopup.mode !== 'image' && urlPopup.href && (
							<div className="editor-url-actions">
								<button
									className="editor-url-action"
									title="Open link in a new tab"
									onClick={() => openInNewTab(urlInput)}
								>
									Open ↗
								</button>
								<button
									className="editor-url-action danger"
									title="Remove the link"
									onClick={removeLink}
								>
									Remove
								</button>
							</div>
						)}
						<span className="editor-url-hint">
							{urlPopup.mode === 'image'
								? 'Enter to insert · Esc to cancel'
								: urlPopup.href
									? 'Enter to update · Shift+click opens · Esc to cancel'
									: 'Enter to insert · Esc to cancel'}
						</span>
					</div>
				</div>
			)}
		</div>
	);
});

export default TipTapEditor;
