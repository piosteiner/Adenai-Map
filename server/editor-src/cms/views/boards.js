// Boards (2026-12-12): endless canvases for the GM — characters, places, sessions and glossary terms as cards with
// their links, notes, shapes, pictures, lines and timelines; e.g. what the NPCs were doing while the party adventured
// (a session's "Where everyone was", or characters' journeys, then a timeline "from cards": one row per character).
// The canvas is piogino-board (admin-interface/v2/vendor/piogino-board, loaded only when a board is opened); its
// content comes from board-adapter.js. Server: routes/boards.js (data/boards.json, GM only).
//   #/boards        the boards: create, rename, copy, delete
//   #/boards/<id>   one board: saved as it changes — live through the server (WebSocket /api/boards/live, several
//                   tabs or devices at once); over HTTP with its version when the socket never connects
import { h, toast, confirmDialog, formatDate } from '../dom';
import { api } from '../api';
import { createAdenaiAdapter } from '../board-adapter';

// the vendored board: bump with every new copy from piogino-shared (server/README.md → Boards)
const BOARD_VERSION = '2026-12-12c';
let boardModule = null;
function loadBoard() {
    if (!boardModule) {
        const base = new URL('vendor/piogino-board/', document.baseURI).href;
        if (!document.querySelector('link[data-piogino-board]')) {
            document.head.append(h('link', { rel: 'stylesheet', href: `${base}piogino-board.css?v=${BOARD_VERSION}`, dataset: { pioginoBoard: '' } }));
        }
        const url = `${base}piogino-board.js?v=${BOARD_VERSION}`;
        boardModule = import(url).catch((err) => { boardModule = null; throw err; });
    }
    return boardModule;
}

const isDark = () => {
    const t = document.documentElement.dataset.theme;
    return t ? t === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
};
const theme = () => (isDark() ? 'dark' : 'light');
const fileName = (title) => String(title).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'board';
const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${formatDate(iso)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const FULL_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>';

export function boardsView(app) {
    const el = h('div.boards-view');
    let editor = null; // the open board: { id, isDirty(), flush(), destroy() }

    function closeEditor() {
        if (editor) { editor.destroy(); editor = null; }
    }
    // leaving the area: the board closes (its last changes go out, the live link ends)
    window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/boards/')) closeEditor(); });

    async function open(key) {
        if (editor && editor.id === key) return;
        closeEditor();
        if (!key) return showList();
        return showEditor(key);
    }

    // ---------- the list ----------
    async function showList() {
        el.replaceChildren(h('div.placeholder', {}, h('p', { text: 'Loading…' })));
        let boards;
        try { boards = (await api('/api/boards')).boards; } catch (err) {
            el.replaceChildren(h('div.placeholder', {}, h('p.error', { text: `Could not load the boards: ${err.message}` })));
            return;
        }
        const name = h('input', { name: 'title', placeholder: 'Name of a new board — e.g. What the NPCs were doing', 'aria-label': 'Name of a new board', maxlength: 120, required: true });
        const form = h('form.boards-new', { on: { submit: async (e) => {
            e.preventDefault();
            try {
                const { board } = await api('/api/boards', { method: 'POST', body: { title: name.value } });
                app.go(`boards/${board.id}`, { force: true });
            } catch (err) { toast(err.message, 'error'); }
        } } }, name, h('button.btn.primary', { type: 'submit' }, 'Create'));
        const row = (b) => {
            const title = h('a.boards-name', { href: `#/boards/${b.id}`, text: b.title });
            const rename = () => {
                const input = h('input.boards-rename', { value: b.title, maxlength: 120, 'aria-label': 'New name' });
                const done = async (keep) => {
                    const t = input.value.trim();
                    if (keep && t && t !== b.title) {
                        try { b.title = (await api(`/api/boards/${b.id}`, { method: 'PUT', body: { title: t } })).board.title; } catch (err) { toast(err.message, 'error'); }
                    }
                    title.textContent = b.title;
                    input.replaceWith(title);
                };
                input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } if (e.key === 'Escape') { input.value = b.title; input.blur(); } });
                input.addEventListener('blur', () => done(true));
                title.replaceWith(input);
                input.focus();
                input.select();
            };
            return h('li.boards-item', {},
                h('span.boards-icon', { text: '▦', 'aria-hidden': 'true' }),
                h('span.boards-text', {}, title,
                    h('span.muted', { text: `${plural(b.node_count, 'element')} · changed ${when(b.updatedAt)}${b.updatedBy ? ` by ${b.updatedBy}` : ''}` })),
                h('span.boards-actions', {},
                    h('button.btn.ghost.small', { type: 'button', on: { click: rename } }, 'Rename'),
                    h('button.btn.ghost.small', { type: 'button', on: { click: async () => {
                        try { await api(`/api/boards/${b.id}/copy`, { method: 'POST' }); toast('Copied'); showList(); } catch (err) { toast(err.message, 'error'); }
                    } } }, 'Copy'),
                    h('button.btn.ghost.small.danger', { type: 'button', on: { click: async () => {
                        if (!(await confirmDialog(`Delete the board “${b.title}”? It is kept aside on the server (data/boards-deleted.json), but not shown here any more.`, { ok: 'Delete', danger: true }))) return;
                        try { await api(`/api/boards/${b.id}`, { method: 'DELETE' }); toast('Deleted'); showList(); } catch (err) { toast(err.message, 'error'); }
                    } } }, 'Delete')));
        };
        el.replaceChildren(h('section.boards-page', {},
            h('h2', { text: 'Boards' }),
            h('p.muted', { text: 'Endless canvases for your notes: characters, places, sessions and glossary terms as cards with their links, and your own notes, shapes, pictures and lines. Only you (the GM) see them; lines you draw change nothing in the campaign data.' }),
            h('details.boards-howto', {}, h('summary', { text: 'An NPC timeline — what everyone was doing meanwhile' }),
                h('ol', {},
                    h('li', { text: 'Add a session (Ctrl+K, e.g. "Session 30") and choose "Add related…" → "Where everyone was": each character\'s journey stop at that in-game date. Or add characters and their "Journey".' }),
                    h('li', { text: 'Add more sessions the same way (their row is "Party").' }),
                    h('li', { text: 'Add a timeline (L), then "from cards" in its panel: one row per character and one for the party\'s sessions, every card placed by its in-game date.' }))),
            form,
            boards.length ? h('ul.boards-list', {}, boards.map(row)) : h('p.muted.boards-empty', { text: 'No boards yet.' })));
        document.title = 'Boards · Adenai CMS';
    }

    // ---------- one board ----------
    async function showEditor(id) {
        el.replaceChildren(h('div.placeholder', {}, h('p', { text: 'Loading the board…' })));
        let b;
        let mod;
        let adapter;
        try {
            [{ board: b }, mod, adapter] = await Promise.all([api(`/api/boards/${encodeURIComponent(id)}`), loadBoard(), createAdenaiAdapter()]);
        } catch (err) {
            el.replaceChildren(h('div.placeholder', {}, h('p', {}, err.status === 404 ? 'No such board. ' : `Could not open the board: ${err.message} `, h('a', { href: '#/boards', text: '← Boards' }))));
            return;
        }
        if (location.hash !== `#/boards/${id}`) return; // left while loading
        document.title = `${b.title} · Boards · Adenai CMS`;
        const status = h('span.board-status.muted', { role: 'status', text: 'Saved' });
        const titleInput = h('input.board-title', { value: b.title, 'aria-label': 'Name of the board', maxlength: 120 });
        const stage = h('div.board-stage');
        const fullBtn = h('button.btn.small.board-full', { type: 'button', title: 'Full screen', 'aria-label': 'Full screen', html: FULL_ICON });
        el.replaceChildren(h('section.board-page', {},
            h('div.board-bar', {}, h('a.btn.ghost.small', { href: '#/boards' }, '← Boards'), titleInput, status, h('span.spacer'), fullBtn),
            stage));
        fullBtn.addEventListener('click', () => {
            if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
            else stage.requestFullscreen().catch(() => {});
        });

        // ---- saving: live through the server; over HTTP (with the version it is based on) only if live never worked
        let everLive = false;
        const onStatus = (st, peers) => {
            if (st === 'live' && !everLive) { everLive = true; pending = null; clearTimeout(timer); }
            if (!everLive) return;
            const n = peers?.length || 0;
            status.textContent = st === 'live' ? (n > 1 ? `Live · ${n} here` : 'Live · saved as you go') : st === 'closed' ? '' : 'Offline — your changes go out when the connection is back';
            status.classList.toggle('warn', st === 'offline');
        };
        let version = b.version;
        let pending = null; // the doc (JSON) waiting to be saved
        let savedKey = '';
        let saving = false;
        let timer;
        const keyOf = (d) => JSON.stringify([d.nodes, d.edges, d.grid]);
        const schedule = (ms) => { clearTimeout(timer); timer = setTimeout(() => flush(), ms); };
        async function flush() {
            if (everLive) { pending = null; return; }
            if (!pending || saving) return;
            const body = pending;
            pending = null;
            saving = true;
            status.textContent = 'Saving…';
            try {
                const r = await api(`/api/boards/${id}`, { method: 'PUT', body: { doc: JSON.parse(body), version } });
                version = r.board.version;
                savedKey = keyOf(JSON.parse(body));
                status.textContent = 'Saved';
            } catch (err) {
                saving = false;
                if (err.status === 409) return conflict(body, err);
                pending ??= body;
                status.textContent = `Not saved (${err.message}) — trying again…`;
                schedule(5000);
            } finally { saving = false; }
            if (pending) schedule(1200);
        }
        async function conflict(mine, err) {
            status.textContent = 'Changed in another tab';
            const theirs = err.data?.board?.version ?? version;
            const load = await confirmDialog('This board was saved in another tab or on another device meanwhile. Load that version (your changes here since then are dropped), or keep yours (it replaces the other)?',
                { ok: 'Load the other version', cancel: 'Keep mine' });
            if (load) {
                const fresh = (await api(`/api/boards/${id}`)).board;
                version = fresh.version;
                board.setDoc(fresh.doc);
                savedKey = keyOf(board.getDoc());
                status.textContent = 'Saved';
            } else {
                version = theirs;
                pending = mine;
                flush();
            }
        }
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const board = mod.mountBoard(stage, {
            doc: b.doc, adapter, theme: theme(), name: fileName(b.title),
            live: { url: `${proto}//${location.host}/api/boards/live?board=${encodeURIComponent(id)}`, onStatus },
            onChange: (doc) => {
                if (everLive) return;
                pending = JSON.stringify(doc);
                const viewOnly = keyOf(doc) === savedKey;
                if (!viewOnly) status.textContent = 'Unsaved changes';
                schedule(viewOnly ? 8000 : 1200);
            },
        });
        savedKey = keyOf(board.getDoc());

        // the CMS's light/dark (main.js themeButton, or the system's) → the board's
        const onTheme = () => board.setTheme(theme());
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        media.addEventListener('change', onTheme);
        const watcher = new MutationObserver(onTheme);
        watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

        // closing the tab: the last changes go out without waiting
        const away = () => {
            if (!pending || everLive) return;
            navigator.sendBeacon(`/api/boards/${id}`, new Blob([JSON.stringify({ doc: JSON.parse(pending), version })], { type: 'application/json' }));
            pending = null;
        };
        const hidden = () => { if (document.visibilityState === 'hidden') away(); };
        window.addEventListener('pagehide', away);
        document.addEventListener('visibilitychange', hidden);

        titleInput.addEventListener('change', async () => {
            const t = titleInput.value.trim();
            if (!t) { titleInput.value = b.title; return; }
            try {
                b.title = (await api(`/api/boards/${id}`, { method: 'PUT', body: { title: t } })).board.title;
                titleInput.value = b.title;
                document.title = `${b.title} · Boards · Adenai CMS`;
            } catch (err) { toast(err.message, 'error'); }
        });
        titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') titleInput.blur(); });

        editor = {
            id,
            isDirty: () => !everLive && !!pending,
            flush,
            destroy() {
                away();
                clearTimeout(timer);
                window.removeEventListener('pagehide', away);
                document.removeEventListener('visibilitychange', hidden);
                media.removeEventListener('change', onTheme);
                watcher.disconnect();
                if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
                board.destroy();
                el.replaceChildren();
            },
        };
    }

    return {
        el,
        open,
        isDirty: () => !!editor?.isDirty(),
        flush: () => editor?.flush(),
        save: () => editor?.flush(),
        focusSearch: () => {},
    };
}
