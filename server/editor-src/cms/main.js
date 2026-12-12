// Adenai CMS (v2): a split-view editor for the map's data. Same server, API and logins as the classic CMS at /.
// Built with `npm run build:cms` (server/editor-src) into admin-interface/v2/app.{js,css}.
// Routes are in the hash: #/locations/<name>, #/characters/<id>.
import '../md-editor.js'; // window.AdenaiEditor: Markdown editor with [[link]] suggestions
import '../../../src/utils/search.js'; // window.AdenaiSearch: the site's one search (ranking, typos, accents)
import '../../../src/utils/date-field.js'; // window.DateField: date inputs you can type and paste into (dd.mm.yyyy)
import './style.css';
import { h, toast } from './dom';
import { api } from './api';
import { store, loadAll, reload, onChange } from './store';
import { installHoverPreview } from './gallery';
import { locationsView } from './views/locations';
import { charactersView } from './views/characters';
import { protocolsView } from './views/protocols';
import { glossaryView } from './views/glossary';
import { proposalsView, loadPending } from './views/proposals';
import { mediaView } from './views/media';
import { historyView } from './views/history';
import { overviewView } from './views/overview';
import { emotesView } from './views/emotes';
import { qualityView } from './views/quality';
import { namesView } from './views/names';
import { minutesCharactersView } from './views/minutes-characters';
import { boardsView } from './views/boards';

// md-editor.js finds link targets through the classic CMS's modules: give it the same interface
window.adminCharacters = { getCharacters: () => store.characters };
window.adminLocations = { getLocations: () => store.locations };
window.adminGlossary = { getTerms: () => store.terms };
// the editor's ":" suggestions (md-editor.js); RichText gets them in store.js
window.AdenaiEmotes = {
    list: () => Object.entries(store.emotes.emotes || {}).map(([name, e]) => ({ name, ...e })),
    get: (name) => {
        const all = store.emotes.emotes || {};
        const key = all[name] ? name : Object.keys(all).find((n) => n.toLowerCase() === String(name).toLowerCase());
        return key ? { name: key, ...all[key] } : null;
    },
};

const AREAS = [
    { id: 'overview', label: 'Overview', icon: '◆', count: () => '' },
    { id: 'locations', label: 'Locations', icon: '📍', count: () => store.locations.length },
    { id: 'characters', label: 'Characters', icon: '👤', count: () => store.characters.length },
    { id: 'glossary', label: 'Glossary', icon: '📖', count: () => store.terms.length },
    { id: 'names', label: 'Names', icon: '🏷', count: () => '' },
    { id: 'minutes-characters', label: 'From the minutes', icon: '👥', count: () => '' },
    { id: 'protocols', label: 'Protocols', icon: '📜', count: () => '' },
    { id: 'proposals', label: 'Proposals', icon: '⏳', count: () => (store.pending?.length ? store.pending.length : '') },
    { id: 'boards', label: 'Boards', icon: '▦', count: () => '' },
    { id: 'media', label: 'Media', icon: '🖼', count: () => Object.keys(store.media || {}).length },
    { id: 'emotes', label: 'Emotes', icon: '☺', count: () => Object.keys(store.emotes?.emotes || {}).length },
    { id: 'history', label: 'History', icon: '🕘', count: () => '' },
    { id: 'quality', label: 'Quality', icon: '✓', count: () => '' },
];
const VIEWS = { overview: overviewView, locations: locationsView, characters: charactersView, glossary: glossaryView, names: namesView, 'minutes-characters': minutesCharactersView, protocols: protocolsView, proposals: proposalsView, media: mediaView, emotes: emotesView, history: historyView, quality: qualityView, boards: boardsView };

// Before leaving an entry: a view that saves by itself saves what is waiting (autosaver, form.js); true when nothing
// is left unsaved — otherwise the guards below ask whether to discard (a save that failed, a new entry not created).
async function settle() {
    const v = app.currentView();
    if (!v?.isDirty()) return true;
    if (v.flush) { try { await v.flush(); } catch { /* reported in the view */ } }
    return !v.isDirty();
}

const app = {
    area: null,
    views: {},
    // go('characters/mae'); a view with unsaved changes asks first (force: after its own save)
    async go(path, { force = false } = {}) {
        const target = `#/${path}`;
        if (!force && location.hash !== target && !(await settle())) {
            const { confirmDialog } = await import('./dom');
            if (!(await confirmDialog('Discard the unsaved changes?', { ok: 'Discard', danger: true }))) return;
        }
        if (location.hash === target) route(true); else { skipGuard = true; location.hash = target; }
    },
    currentView: () => app.views[app.area],
};
let skipGuard = false;

// ---------- shell ----------

const tabs = h('nav.tabs', { 'aria-label': 'Areas' });
const userBox = h('div.user');
const main = h('main.main');
const paneBack = h('a.pane-back');
document.body.append(
    h('header.topbar', {},
        h('a.brand', { href: '#/overview' }, h('span.brand-mark', { text: '◆' }), 'Adenai', h('span.muted', { text: ' CMS' })),
        tabs,
        h('span.spacer'),
        h('a.btn.ghost.small', { href: 'https://adenai.piogino.ch/', target: '_blank', rel: 'noopener' }, 'Map ↗'),
        themeButton(),
        userBox),
    main);

function drawTabs() {
    tabs.replaceChildren(...AREAS.map((a) => h('a.tab', { href: `#/${a.id}`, 'aria-current': a.id === app.area ? 'page' : null },
        `${a.icon} ${a.label}`, store.loaded && a.count() !== '' ? h('span.tab-count', { text: a.count() }) : null)));
    // on a narrow screen the tabs scroll sideways: keep the current one in view
    const current = tabs.querySelector('[aria-current="page"]');
    if (current && tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft = current.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2;
}

function drawUser() {
    const a = store.auth;
    userBox.replaceChildren(a.authenticated
        ? h('span.user-name', { title: `Role: ${a.role}` }, `👤 ${a.username}`)
        : h('span.muted', { text: 'read-only' }),
    a.authenticated
        ? h('button.btn.ghost.small', { type: 'button', on: { click: logout } }, 'Log out')
        : h('button.btn.primary.small', { type: 'button', on: { click: loginDialog } }, 'Log in'));
}

function themeButton() {
    const get = () => { try { return localStorage.getItem('adenai-cms-theme') || 'system'; } catch { return 'system'; } };
    const apply = (t) => { if (t === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; };
    const order = ['system', 'light', 'dark'];
    const btn = h('button.btn.ghost.small', { type: 'button', title: 'Theme' });
    const show = (t) => { btn.textContent = { system: '◐', light: '☀', dark: '☾' }[t]; btn.title = `Theme: ${t}`; };
    let t = get();
    apply(t); show(t);
    btn.addEventListener('click', () => {
        t = order[(order.indexOf(t) + 1) % order.length];
        try { localStorage.setItem('adenai-cms-theme', t); } catch { /* private mode */ }
        apply(t); show(t);
    });
    return btn;
}

// ---------- auth ----------

function loginDialog() {
    const user = h('input', { autocomplete: 'username', required: true });
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const err = h('p.error', { hidden: true });
    const close = () => overlay.remove();
    const form = h('form.dialog.small', { on: { submit: async (e) => {
        e.preventDefault();
        try {
            await api('/api/login', { method: 'POST', body: { username: user.value, password: pass.value } });
            close();
            await reload('auth'); if (store.auth.authenticated) await loadPending(); else store.pending = [];
            toast(`Logged in as ${store.auth.username}`);
            route(true);
        } catch (e2) { err.textContent = e2.status === 401 ? 'Wrong user name or password' : e2.message; err.hidden = false; }
    } } },
    h('h3', { text: 'Log in' }),
    h('label.field', {}, h('span.field-label', { text: 'User' }), user),
    h('label.field', {}, h('span.field-label', { text: 'Password' }), pass), err,
    h('div.dialog-actions', {}, h('button.btn', { type: 'button', on: { click: close } }, 'Cancel'), h('button.btn.primary', { type: 'submit' }, 'Log in')));
    const overlay = h('div.overlay', { on: { mousedown: (e) => { if (e.target === overlay) close(); } } }, form);
    document.body.append(overlay);
    user.focus();
}

async function logout() {
    if (!(await settle()) && !(await (await import('./dom')).confirmDialog('Log out and discard the unsaved changes?', { ok: 'Log out', danger: true }))) return;
    await api('/api/logout', { method: 'POST' }).catch(() => {});
    await fetch(GRIMOIRE_ACCESS, { method: 'DELETE', credentials: 'include' }).catch(() => {}); // the pictures closed again
    location.reload(); // back to the login form, nothing of the data left on the page
}

// ---------- routing ----------

let lastHash = '';
async function route(force = false) {
    if (!store.loaded) return;
    const [, area = 'overview', ...rest] = location.hash.replace(/^#\/?/, '#/').split('/');
    const key = rest.length ? decodeURIComponent(rest.join('/')) : null;
    if (!AREAS.some((a) => a.id === area)) { location.replace('#/overview'); return; }
    if (area !== app.area) {
        app.area = area;
        app.views[area] ||= VIEWS[area](app);
        main.replaceChildren(paneBack, app.views[area].el);
    }
    // on phones a list area shows the list or the open entry, not both (style.css): which one, and the way back
    main.dataset.pane = key ? 'detail' : 'list';
    paneBack.href = `#/${area}`;
    paneBack.textContent = `← ${AREAS.find((a) => a.id === area).label}`;
    drawTabs();
    drawUser();
    document.title = `${key && key !== 'new' ? `${key} · ` : ''}${AREAS.find((a) => a.id === area).label} · Adenai CMS`;
    if (force || location.hash !== lastHash) app.views[area].open(key);
    lastHash = location.hash;
}

// Back/forward or a typed address: guard unsaved changes, then follow
window.addEventListener('hashchange', async () => {
    if (skipGuard) { skipGuard = false; return route(); }
    if (!(await settle())) {
        const { confirmDialog } = await import('./dom');
        if (!(await confirmDialog('Discard the unsaved changes?', { ok: 'Discard', danger: true }))) {
            skipGuard = true;
            location.hash = lastHash;
            return;
        }
    }
    route();
});
// closing the tab with a change waiting: its save is started, and the browser asks (it may not finish otherwise)
window.addEventListener('beforeunload', (e) => {
    if (!app.currentView()?.isDirty()) return;
    app.currentView().flush?.();
    e.preventDefault();
    e.returnValue = '';
});

document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); app.currentView()?.save(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.key === '/' && !typing) { e.preventDefault(); app.currentView()?.focusSearch(); }
});

onChange(() => { drawTabs(); drawUser(); });

// ---------- start ----------

installHoverPreview();
window.DateField.observe(document.body);
main.append(h('div.placeholder', {}, h('p', { text: 'Loading…' })));
app.drawTabs = () => drawTabs();
// The CMS is the GM's (server: middleware/auth.js): without the GM's login nothing is loaded — no data, no
// images — only this form; logged in, the page starts afresh
function showGate() {
    document.body.classList.add('locked');
    const user = h('input', { autocomplete: 'username', required: true, 'aria-label': 'User' });
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'Password' });
    const err = h('p.error', { hidden: true, role: 'alert' });
    const form = h('form.gate-form', { on: { submit: async (e) => {
        e.preventDefault();
        err.hidden = true;
        try {
            await api('/api/login', { method: 'POST', body: { username: user.value, password: pass.value } });
            location.reload();
        } catch (e2) {
            err.textContent = e2.status === 401 ? 'Wrong user name or password' : e2.message;
            err.hidden = false;
        }
    } } },
    h('h2', { text: 'Adenai CMS' }),
    h('p.muted', { text: 'For the GM only. Log in to continue.' }),
    h('label.field', {}, h('span.field-label', { text: 'User' }), user),
    h('label.field', {}, h('span.field-label', { text: 'Password' }), pass), err,
    h('button.btn.primary', { type: 'submit' }, 'Log in'));
    main.replaceChildren(h('div.gate', {}, form));
    user.focus();
}

// The pictures are in the Grimoire's library (server/lib/media-access.js), behind its gate: the GM's session gets a
// minutes token here and hands it to the Grimoire, which keeps it as its cookie for Adenai's pictures (30 days)
const GRIMOIRE_ACCESS = 'https://grimoire.piogino.ch/api/projects/adenai/media-access';
async function pictureAccess() {
    try {
        const { token } = await api('/api/protocols/media-token');
        await fetch(GRIMOIRE_ACCESS, { method: 'POST', credentials: 'include', headers: { Authorization: `Bearer ${token}` } });
    } catch (e) { console.warn('The pictures could not be opened at the Grimoire:', e.message); }
}

api('/api/auth-status')
    .then(async (auth) => {
        if (!auth.authenticated) return showGate();
        await pictureAccess();
        return loadAll()
            .then(() => loadPending())
            .then(() => route(true));
    })
    .catch((err) => main.replaceChildren(h('div.placeholder', {}, h('p.error', { text: `Could not load the data: ${err.message}` }))));
