// board-store.js - The GM's boards (endless canvases, piogino-board), kept on this server only — like the minutes.
//
// Boards are the GM's notes (NPCs' doings, plans): never in the public repo. Files (git-ignored, in the nightly
// encrypted backup, scripts/backup.sh):
//   data/boards.json           { version: 1, boards: [ { id, title, doc, node_count, version, createdAt, createdBy,
//                                                        updatedAt, updatedBy, copiedFrom? } ] }
//   data/boards-deleted.json   { boards: [ …, deletedAt, deletedBy ] } — the last 30 deleted boards, to restore by hand
// Writes go through one queue and an atomic rename (as lib/protocol-store.js), so two saves can't interleave or leave
// a half-written file. `version` counts the saves of the doc: a save based on an older version is refused (409) —
// another tab saved meanwhile. The live editing (lib/board-live.js) saves without that check (it holds the newest).
// The doc is checked with board-live's checkDoc (element kinds, positions, http(s) addresses only, at most 3,000
// elements) before it is stored.
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { checkDoc } = require('./board-live');

// a test instance keeps them in its own folder (the minutes' copy: PROTOCOL_DATA_DIR)
const DIR = process.env.ADENAI_BOARDS_DIR || process.env.PROTOCOL_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'boards.json');
const BIN = path.join(DIR, 'boards-deleted.json');
const MAX_BOARDS = 200;
const MAX_DOC = 4 * 1024 * 1024; // characters of JSON
const BIN_MAX = 30;

let queue = Promise.resolve();
const serial = (job) => (queue = queue.then(job, job));

async function readJson(file, fallback) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
}
async function writeJson(file, data) {
    await fs.mkdir(DIR, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(tmp, file);
}
const load = () => readJson(FILE, { version: 1, boards: [] });

const emptyDoc = () => ({ v: 1, nodes: [], edges: [], grid: { show: true, snap: true } });
const title = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
const meta = ({ doc, ...b }) => b;
const ID = /^[a-z0-9]{8,40}$/;

/** a doc as sent → { doc } or { error } */
function readDoc(d) {
    if (typeof d === 'string') {
        if (d.length > MAX_DOC) return { error: 'This board is too large to save' };
        try { d = JSON.parse(d); } catch { return { error: 'Not a board' }; }
    } else if (JSON.stringify(d ?? null).length > MAX_DOC) return { error: 'This board is too large to save' };
    const r = checkDoc(d);
    return r.error ? { error: r.error.charAt(0).toUpperCase() + r.error.slice(1) } : { doc: r.doc };
}

async function list() {
    return (await load()).boards.map(meta).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function get(id) {
    if (!ID.test(String(id))) return null;
    return (await load()).boards.find((b) => b.id === id) || null;
}

function create({ title: t, doc = null, copiedFrom = null } = {}, { by = 'GM' } = {}) {
    return serial(async () => {
        const name = title(t);
        if (!name) return { status: 400, error: 'A board needs a name' };
        const data = await load();
        if (data.boards.length >= MAX_BOARDS) return { status: 422, error: `At most ${MAX_BOARDS} boards` };
        const now = new Date().toISOString();
        const d = doc || emptyDoc();
        const board = {
            id: crypto.randomBytes(8).toString('hex'), title: name, doc: d, node_count: d.nodes.length, version: 1,
            createdAt: now, createdBy: by, updatedAt: now, updatedBy: by, ...(copiedFrom ? { copiedFrom } : {}),
        };
        data.boards.push(board);
        await writeJson(FILE, data);
        return { status: 201, board };
    });
}

/** title and/or doc. A doc needs the version it was based on (`version`), unless `force` (the live editing). */
function save(id, { title: t, doc, version } = {}, { by = 'GM', force = false } = {}) {
    return serial(async () => {
        const data = await load();
        const b = data.boards.find((x) => x.id === id);
        if (!b) return { status: 404, error: 'No such board' };
        if (t !== undefined) {
            const name = title(t);
            if (!name) return { status: 400, error: 'A board needs a name' };
            b.title = name;
        }
        if (doc !== undefined) {
            if (!force && String(version ?? '') !== String(b.version)) {
                return { status: 409, error: 'changed_elsewhere', board: { version: b.version, updatedAt: b.updatedAt, updatedBy: b.updatedBy } };
            }
            b.doc = doc;
            b.node_count = doc.nodes.length;
            b.version += 1;
        }
        b.updatedAt = new Date().toISOString();
        b.updatedBy = by;
        await writeJson(FILE, data);
        return { status: 200, board: b };
    });
}

function remove(id, { by = 'GM' } = {}) {
    return serial(async () => {
        const data = await load();
        const i = data.boards.findIndex((x) => x.id === id);
        if (i < 0) return { status: 404, error: 'No such board' };
        const [b] = data.boards.splice(i, 1);
        const bin = await readJson(BIN, { boards: [] });
        bin.boards = [{ ...b, deletedAt: new Date().toISOString(), deletedBy: by }, ...bin.boards].slice(0, BIN_MAX);
        await writeJson(BIN, bin); // kept aside first: a failure after this leaves the board in both, never in none
        await writeJson(FILE, data);
        return { status: 204 };
    });
}

module.exports = { DIR, FILE, list, get, create, save, remove, readDoc, meta, emptyDoc, ID };
