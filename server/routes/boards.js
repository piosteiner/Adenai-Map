// The GM's boards (2026-12-12): endless canvases (piogino-board) with the campaign's characters, places, sessions and
// glossary terms as cards, notes, lines and timelines — e.g. what the NPCs were doing while the party adventured.
// GM only: /api is closed to everyone else by middleware/auth.js gmOnlyApi (boards are not in its public list).
// Kept in data/boards.json (lib/board-store.js), never on GitHub.
//   GET    /api/boards                {boards: [{id, title, node_count, version, createdAt, createdBy, updatedAt, updatedBy}]}
//   POST   /api/boards                {title} → 201 {board}  (empty)
//   GET    /api/boards/:id            {board: {…, doc}}
//   PUT    /api/boards/:id            {title?, doc?, version} → {board: meta}; a doc based on an older version →
//                                     409 {error: 'changed_elsewhere', board: {version, updatedAt, updatedBy}}
//   POST   /api/boards/:id            the same (the page's last save on leaving goes by navigator.sendBeacon, a POST)
//   POST   /api/boards/:id/copy       → 201 {board}
//   DELETE /api/boards/:id            → 204 (kept aside in data/boards-deleted.json)
// Live: WebSocket /api/boards/live?board=<id> (lib/board-live.js, a copy of piogino-shared's) — attachLive() below.
const express = require('express');
const store = require('../lib/board-store');
const { createBoardLive } = require('../lib/board-live');
const { isGm } = require('../middleware/auth');

const router = express.Router();
const who = (req) => req.session?.displayName || req.session?.username || 'GM';

// ---------- live editing ----------
const LIVE_PATH = '/api/boards/live';
// only the CMS's own pages may connect (no cross-site WebSocket hijacking); a test instance names its own address
const ORIGINS = new Set(['https://adenai-admin.piogino.ch', ...String(process.env.ADENAI_CMS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean)]);
const editors = new Map(); // board id → the names of those who opened it live (since the server started)
const live = createBoardLive({
    load: async (id) => (await store.get(id))?.doc || null,
    save: async (id, doc) => {
        const by = [...(editors.get(id) || [])].join(', ') || 'live';
        const r = await store.save(id, { doc }, { by, force: true });
        if (r.status !== 200) throw new Error(r.error);
    },
});

function attachLive(server, sessionMiddleware) {
    server.on('upgrade', (req, socket, head) => {
        const reject = (status, text) => { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
        let url;
        try { url = new URL(req.url, 'http://x'); } catch { return; }
        if (url.pathname !== LIVE_PATH) return; // other upgrades (the minutes' /api/protocols/live) aren't ours
        if (!ORIGINS.has(req.headers.origin)) return reject(403, 'Forbidden');
        sessionMiddleware(req, {}, async () => {
            try {
                if (!isGm(req)) return reject(401, 'Unauthorized');
                const id = String(url.searchParams.get('board') || '');
                if (!(await store.get(id))) return reject(404, 'Not Found');
                const name = who(req);
                if (!editors.has(id)) editors.set(id, new Set());
                editors.get(id).add(name);
                live.handleUpgrade(req, socket, head, { boardId: id, canEdit: true, name, userKey: req.session.username || name });
            } catch (err) {
                console.error('board-live upgrade failed:', err.message);
                reject(500, 'Internal Server Error');
            }
        });
    });
}

// ---------- REST ----------
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/', async (req, res, next) => {
    try { res.json({ boards: await store.list() }); } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
    try {
        const r = await store.create({ title: req.body?.title }, { by: who(req) });
        return r.error ? res.status(r.status).json({ error: r.error }) : res.status(201).json({ board: r.board });
    } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
    try {
        const b = await store.get(req.params.id);
        return b ? res.json({ board: b }) : res.status(404).json({ error: 'No such board' });
    } catch (err) { next(err); }
});

async function saveBoard(req, res, next) {
    try {
        let body = req.body;
        if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
        const { title, version } = body || {};
        let doc;
        if (body?.doc !== undefined) {
            const r = store.readDoc(body.doc);
            if (r.error) return res.status(422).json({ error: r.error });
            doc = r.doc;
        }
        if (title === undefined && doc === undefined) return res.status(400).json({ error: 'Nothing to save' });
        const r = await store.save(req.params.id, { title, doc, version }, { by: who(req) });
        if (r.status === 409) return res.status(409).json({ error: r.error, board: r.board });
        if (r.error) return res.status(r.status).json({ error: r.error });
        if (doc !== undefined) live.replace(req.params.id, r.board.doc); // someone has it open live: they get this one
        return res.json({ board: store.meta(r.board) });
    } catch (err) { next(err); }
}
router.put('/:id', saveBoard);
// navigator.sendBeacon (the page closing) sends text/plain or JSON as a POST
router.post('/:id', express.text({ type: 'text/plain', limit: '8mb' }), saveBoard);

router.post('/:id/copy', async (req, res, next) => {
    try {
        const b = await store.get(req.params.id);
        if (!b) return res.status(404).json({ error: 'No such board' });
        const r = await store.create({ title: `${b.title} (copy)`, doc: b.doc, copiedFrom: b.id }, { by: who(req) });
        return r.error ? res.status(r.status).json({ error: r.error }) : res.status(201).json({ board: store.meta(r.board) });
    } catch (err) { next(err); }
});

router.delete('/:id', async (req, res, next) => {
    try {
        if (!(await store.get(req.params.id))) return res.status(404).json({ error: 'No such board' });
        await live.close(req.params.id, { discard: true });
        const r = await store.remove(req.params.id, { by: who(req) });
        return r.error ? res.status(r.status).json({ error: r.error }) : res.status(204).end();
    } catch (err) { next(err); }
});

module.exports = { router, attachLive, live, LIVE_PATH };
