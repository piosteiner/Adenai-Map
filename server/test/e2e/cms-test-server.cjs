// The CMS for the browser tests: server.js on port 3091 with a GM account and a player account of its own,
// a journal and sessions in fresh folders, the minutes in a copy, and nothing written to GitHub (ADENAI_READ_ONLY) — it reads the live
// data, it can't change it. Started by playwright.config.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adenai-cms-e2e-'));
Object.assign(process.env, {
    PORT: '3091',
    NODE_ENV: 'test', // a plain http cookie
    ADMIN_USERNAME: 'e2e-gm',
    ADMIN_PASSWORD_HASH: bcrypt.hashSync('e2e-gm-pass', 4),
    ADENAI_TEST_PLAYER_HASH: bcrypt.hashSync('e2e-player-pass', 4),
    ADENAI_READ_ONLY: '1',
    ADENAI_JOURNAL_DIR: path.join(dir, 'github-pending'),
    ADENAI_SESSIONS_DIR: path.join(dir, 'sessions'),
    // the minutes in a copy (2026-11-20): a test may set the minutes password, never on the real ones
    PROTOCOL_DATA_DIR: path.join(dir, 'protocols'),
    // the boards (lib/board-store.js) in a folder of their own; the live socket accepts this instance's own address
    ADENAI_BOARDS_DIR: path.join(dir, 'boards'),
    ADENAI_CMS_ORIGIN: 'http://localhost:3091',
    // the pictures and names are the Grimoire's (lib/grimoire-images.js): a test instance never reaches the real one —
    // a stand-in below answers instead (the pictures; the rest 503, as without a key)
    GRIMOIRE_URL: 'http://127.0.0.1:3092',
    GRIMOIRE_KEY: 'e2e-grimoire-key',
});

// The stand-in Grimoire: Adenai's set (from this checkout's media list), one picture in no campaign and one open from
// another campaign, their files, the take-over (PUT: into Adenai's set) — what it was sent: GET /e2e/received;
// another picture added there: POST /e2e/add { id, title }; one renamed there: POST /e2e/rename { id, title }
const received = [];
const size = (id, k, w) => ({ file: `${id}-${k}.png`, url: `http://localhost:3092/api/media/files/${id}-${k}.png`, width: w, height: w });
const picture = (id, title, extra) => ({ id, title, caption: '', credits: 'Uploaded via the OBS controller', open: false, category: 'general', tags: [],
    mime: 'image/webp', fileSize: 1234, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
    sizes: { thumbnail: size(id, 'thumb', 150), small: size(id, 'small', 300), large: size(id, 'large', 1200) }, inCampaigns: [], ...extra });
let available = [picture('gx1', 'Tavern brawl', { tags: ['Inn'] }), picture('gx2', 'Moonlit lake', { open: true, credits: 'Own drawing', inCampaigns: ['other'] })];
const adenaiSet = Object.values(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'data', 'media-library.json'), 'utf8')).images).map((m) => ({
    id: m.grimoireId, title: m.title, caption: '', credits: m.credits, open: m.open, category: m.category, tags: [], mime: m.mimeType, fileSize: m.fileSize,
    createdAt: m.uploadDate, updatedAt: m.lastModified,
    sizes: Object.fromEntries(Object.entries(m.sizes).map(([k, z]) => [k, { file: z.filename, url: z.url, width: z.width, height: z.height }])),
    use: { project: 'adenai', ref: m.id, title: m.title, caption: m.caption, category: m.category, tags: m.tags, updatedAt: m.lastModified },
}));
let png = null;
require('sharp')({ create: { width: 300, height: 300, channels: 3, background: '#2a6' } }).png().toBuffer().then((b) => { png = b; });
require('http').createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
        const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        if (req.url === '/e2e/received') return json(200, received);
        if (req.url === '/e2e/rename') { const a = JSON.parse(body); const g = adenaiSet.find((x) => x.id === a.id); g.title = a.title; g.updatedAt = new Date().toISOString(); return json(200, {}); }
        if (req.url === '/e2e/add') { const a = JSON.parse(body); available.push(picture(a.id, a.title)); return json(201, {}); }
        if (req.method === 'GET' && /^\/api\/media\/files\/gx\d-[a-z]+\.png$/.test(req.url) && png) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png); }
        if (req.headers.authorization !== 'Bearer e2e-grimoire-key') return json(401, { error: 'A project key is needed' });
        if (req.method === 'GET' && req.url === '/api/projects/adenai/images/available') return json(200, { project: 'adenai', images: available });
        if (req.method === 'GET' && req.url === '/api/projects/adenai/images') return json(200, { project: 'adenai', images: adenaiSet });
        const m = /^\/api\/projects\/adenai\/images\/(gx\d)$/.exec(req.url);
        const pic = m && available.find((p) => p.id === m[1]);
        if (req.method === 'PUT' && pic) {
            const patch = JSON.parse(body || '{}');
            received.push({ id: pic.id, ...patch });
            const { inCampaigns, ...g } = pic;
            available = available.filter((p) => p !== pic);
            adenaiSet.push({ ...g, use: { project: 'adenai', ref: patch.ref, title: patch.title ?? g.title, caption: patch.caption ?? '', category: patch.category, tags: patch.tags || [], createdAt: '2026-12-07T10:00:00Z', updatedAt: '2026-12-07T10:00:00Z' } });
            return json(200, { image: adenaiSet.at(-1) });
        }
        return json(503, { error: 'Not in the stand-in' });
    });
}).listen(3092, '127.0.0.1');
fs.mkdirSync(process.env.PROTOCOL_DATA_DIR, { recursive: true });
for (const f of ['protocols.json', 'protocol-settings.json', 'protocol-comments.json', 'protocols-deleted.json']) {
    const from = path.join(__dirname, '..', '..', 'data', f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(process.env.PROTOCOL_DATA_DIR, f));
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); });
process.chdir(path.join(__dirname, '..', '..')); // server.js serves its folders relative to server/
require('../../server.js');
