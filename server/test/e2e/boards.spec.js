// The GM's boards (routes/boards.js, lib/board-store.js, views/boards.js) on the CMS test instance
// (test/e2e/cms-test-server.cjs: its boards in a folder of its own, never data/boards.json): GM only, checked docs,
// versions, the live socket, and the NPC timeline built from the campaign's real data in the browser.
// Screenshots: set BOARD_SHOTS=<folder> to keep them there.
const path = require('path');
const { test, expect } = require('@playwright/test');
const WebSocket = require('ws');
const { CMS, PLAYER, loginGm } = require('./cms-helpers');

const ORIGIN = 'http://localhost:3091'; // the test instance's own address (ADENAI_CMS_ORIGIN)
const note = (id, x = 0) => ({ id, type: 'note', position: { x, y: 0 }, data: { text: id } });
const shot = (testInfo, name) => (process.env.BOARD_SHOTS ? path.join(process.env.BOARD_SHOTS, name) : testInfo.outputPath(name));

async function newBoard(request, title = 'E2E board') {
    const res = await request.post(`${CMS}/api/boards`, { data: { title } });
    expect(res.status()).toBe(201);
    return (await res.json()).board;
}
const cookieOf = async (context) => (await context.cookies(CMS)).map((c) => `${c.name}=${c.value}`).join('; ');

function socket(id, { cookie = '', origin = ORIGIN } = {}) {
    const ws = new WebSocket(`ws://localhost:3091/api/boards/live?board=${id}`, { headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
    const got = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    const until = async (fn, ms = 5000) => {
        for (const end = Date.now() + ms; Date.now() < end;) { const m = got.find(fn); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
        throw new Error('never came');
    };
    const refused = new Promise((resolve) => {
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
        ws.on('open', () => resolve(null));
        ws.on('error', () => resolve('error'));
    });
    return { ws, got, until, refused, send: (m) => ws.send(JSON.stringify(m)) };
}

test('boards are the GM\'s: without the GM\'s login (or with a player\'s account) every address answers 401', async ({ request, browser }) => {
    expect((await request.get(`${CMS}/api/boards`)).status()).toBe(401);
    expect((await request.post(`${CMS}/api/boards`, { data: { title: 'x' } })).status()).toBe(401);
    expect((await request.put(`${CMS}/api/boards/0123456789abcdef`, { data: { title: 'x' } })).status()).toBe(401);
    expect((await request.delete(`${CMS}/api/boards/0123456789abcdef`)).status()).toBe(401);
    const player = await browser.newContext();
    expect((await player.request.post(`${CMS}/api/login`, { data: PLAYER })).status()).toBe(403);
    expect((await player.request.get(`${CMS}/api/boards`)).status()).toBe(401);
    await player.close();
});

test('a board: created, saved with its version (409 when stale), checked, renamed, copied, deleted', async ({ page }) => {
    await loginGm(page);
    const r = page.request;
    const b = await newBoard(r, '  Plans   for  session 84 ');
    expect(b.title).toBe('Plans for session 84');
    expect(b.version).toBe(1);
    expect(b.doc).toMatchObject({ v: 1, nodes: [], edges: [] });
    expect((await r.post(`${CMS}/api/boards`, { data: { title: '   ' } })).status()).toBe(400);

    const doc = { v: 1, nodes: [note('a'), note('b', 300)], edges: [{ id: 'l1', type: 'line', source: 'a', target: 'b' }] };
    const saved = await r.put(`${CMS}/api/boards/${b.id}`, { data: { doc, version: 1 } });
    expect(saved.status()).toBe(200);
    expect((await saved.json()).board).toMatchObject({ version: 2, node_count: 2, updatedBy: 'e2e-gm' });
    // another tab still on version 1: refused, told the current version
    const stale = await r.put(`${CMS}/api/boards/${b.id}`, { data: { doc: { ...doc, nodes: [note('a')], edges: [] }, version: 1 } });
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ error: 'changed_elsewhere', board: { version: 2 } });

    // what could harm the GM viewing it: script addresses, garbage, lines to nothing
    const bad = async (d) => (await r.put(`${CMS}/api/boards/${b.id}`, { data: { doc: d, version: 2 } }));
    const js = await bad({ v: 1, nodes: [{ id: 'p', type: 'image', position: { x: 0, y: 0 }, data: { src: 'javascript:alert(1)' } }], edges: [] });
    expect(js.status()).toBe(422);
    expect((await js.json()).error).toMatch(/https/);
    expect((await bad({ v: 1, nodes: [{ id: 'e', type: 'entry', position: { x: 0, y: 0 }, data: { entry: { ref: 'x', type: 'character', title: 'X', url: 'javascript:alert(1)' } } }], edges: [] })).status()).toBe(422);
    expect((await bad({ v: 1, nodes: [{ id: 's', type: 'script', position: { x: 0, y: 0 }, data: {} }], edges: [] })).status()).toBe(422);
    expect((await bad({ v: 1, nodes: [note('a')], edges: [{ id: 'l', source: 'a', target: 'nowhere' }] })).status()).toBe(422);
    expect((await bad({ v: 2, nodes: [], edges: [] })).status()).toBe(422);
    expect((await bad('not json')).status()).toBe(422);
    expect((await r.get(`${CMS}/api/boards/${b.id}`).then((x) => x.json())).board.doc.nodes).toHaveLength(2);

    // renaming leaves the version alone; the page's last save on leaving (a beacon: POST)
    expect((await (await r.put(`${CMS}/api/boards/${b.id}`, { data: { title: 'Session 84' } })).json()).board).toMatchObject({ title: 'Session 84', version: 2 });
    const beacon = await r.post(`${CMS}/api/boards/${b.id}`, { headers: { 'Content-Type': 'application/json' }, data: JSON.stringify({ doc: { ...doc, nodes: [...doc.nodes, note('c', 600)] }, version: 2 }) });
    expect((await beacon.json()).board).toMatchObject({ version: 3, node_count: 3 });

    const copy = await r.post(`${CMS}/api/boards/${b.id}/copy`);
    expect(copy.status()).toBe(201);
    const c = (await copy.json()).board;
    expect(c).toMatchObject({ title: 'Session 84 (copy)', node_count: 3, version: 1 });
    const list = (await (await r.get(`${CMS}/api/boards`)).json()).boards;
    expect(list.map((x) => x.id)).toEqual(expect.arrayContaining([b.id, c.id]));
    expect(list[0].doc).toBeUndefined(); // the list without the docs

    expect((await r.delete(`${CMS}/api/boards/${c.id}`)).status()).toBe(204);
    expect((await r.get(`${CMS}/api/boards/${c.id}`)).status()).toBe(404);
    expect((await r.get(`${CMS}/api/boards/..%2F..%2Fserver.js`)).status()).toBe(404);
});

test('live: two GM sockets edit one board together and it is saved; no login, another site or no board → refused', async ({ page, browser }) => {
    await loginGm(page);
    const b = await newBoard(page.request, 'Live together');
    const cookie = await cookieOf(page.context());

    const anon = socket(b.id);
    expect(await anon.refused).toBe(401);
    const evil = socket(b.id, { cookie, origin: 'https://evil.example' });
    expect(await evil.refused).toBe(403);
    const none = socket('ffffffffffffffff', { cookie });
    expect(await none.refused).toBe(404);
    // a player's context has no GM session
    const player = await browser.newContext();
    await player.request.post(`${CMS}/api/login`, { data: PLAYER });
    const p = socket(b.id, { cookie: await cookieOf(player) });
    expect(await p.refused).toBe(401);
    await player.close();

    const ann = socket(b.id, { cookie });
    const ben = socket(b.id, { cookie });
    expect(await ann.refused).toBeNull();
    const init = await ann.until((m) => m.t === 'init');
    expect(init).toMatchObject({ canEdit: true, you: { name: 'e2e-gm' } });
    await ben.until((m) => m.t === 'init');
    await ann.until((m) => m.t === 'peers' && m.peers.length === 2);
    ann.send({ t: 'ops', seq: 1, ops: [{ k: 'n', id: 'n1', v: note('n1', 40) }, { k: 'n', id: 'bad', v: { id: 'bad', type: 'image', position: { x: 0, y: 0 }, data: { src: 'javascript:alert(1)' } } }] });
    const atBen = await ben.until((m) => m.t === 'ops');
    expect(atBen.ops.map((o) => o.id)).toEqual(['n1']);
    // saved by the server a moment later, with a new version
    await expect.poll(async () => (await (await page.request.get(`${CMS}/api/boards/${b.id}`)).json()).board.doc.nodes.map((n) => n.id), { timeout: 8000 }).toEqual(['n1']);
    const now = (await (await page.request.get(`${CMS}/api/boards/${b.id}`)).json()).board;
    expect(now.version).toBeGreaterThan(1);
    // a save over HTTP meanwhile (another tab without live) reaches the open sockets
    expect((await page.request.put(`${CMS}/api/boards/${b.id}`, { data: { doc: { v: 1, nodes: [note('n1'), note('n2', 300)], edges: [] }, version: now.version } })).status()).toBe(200);
    const again = await ben.until((m) => m.t === 'init' && m.doc.nodes.length === 2);
    expect(again.doc.nodes.map((n) => n.id)).toEqual(['n1', 'n2']);
    // deleting the board closes the room
    const closed = new Promise((r) => ann.ws.on('close', (code) => r(code)));
    expect((await page.request.delete(`${CMS}/api/boards/${b.id}`)).status()).toBe(204);
    expect(await closed).toBe(4001);
    ben.ws.close();
});

// a stand-in for the Grimoire's pictures (the test instance can't reach it): a small square for every picture
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAF0lEQVR4nGNsaGhgwAaYsIqOSmAFAAgBAQHvdkBgAAAAAElFTkSuQmCC', 'base64');
async function grimoire(page) {
    await page.route('https://grimoire.piogino.ch/**', (route) => (/\.(webp|png|jpe?g)(\?|$)/.test(route.request().url())
        ? route.fulfill({ contentType: 'image/png', body: PNG }) : route.fulfill({ json: { ok: true } })));
}

test('the Boards view: an NPC timeline from a session\'s "Where everyone was" and the party\'s sessions, light and dark', async ({ page, context }, testInfo) => {
    test.setTimeout(90000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await grimoire(page);
    await loginGm(page);
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.goto(`${CMS}/v2/#/boards`);
    await expect(page.getByRole('heading', { name: 'Boards' })).toBeVisible();
    await page.getByLabel('Name of a new board').fill('What the NPCs were doing');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page).toHaveURL(/#\/boards\/[0-9a-f]{16}$/);
    const id = page.url().split('/').pop();
    await expect(page.locator('.board-status')).toHaveText('Live · saved as you go');
    await expect(page.getByLabel('Name of the board')).toHaveValue('What the NPCs were doing');

    // a session, and where everyone was then
    await page.keyboard.press('Control+k');
    await page.locator('.pb-search input').fill('Session 40');
    await expect(page.locator('.pb-hits li').first()).toContainText('Session 40:');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Add related/ }).first().click();
    const where = page.locator('.pb-related section', { hasText: 'Where everyone was' });
    await expect(where).toBeVisible();
    const people = await where.locator('li').count();
    expect(people).toBeGreaterThan(5);
    await where.locator('h4 button').click();
    await page.locator('.pb-related footer button').click();
    await page.locator('.pb-related header button').click();
    // the party's sessions around it
    for (const n of [37, 38, 39, 41, 42, 43, 44]) {
        await page.keyboard.press('Control+k');
        await page.locator('.pb-search input').fill(`Session ${n}:`);
        await expect(page.locator('.pb-hits li').first()).toContainText(`Session ${n}:`);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
    }
    await expect(page.locator('.react-flow__node-entry')).toHaveCount(people + 8);

    // a timeline beside them, then one row per character and the party's: "from cards"
    await page.getByRole('button', { name: 'Show everything' }).click();
    for (let i = 0; i < 3; i++) await page.locator('.react-flow__controls-zoomout').click();
    await page.keyboard.press('l');
    await page.mouse.click(150, 760);
    await page.getByRole('button', { name: 'from cards' }).click();
    const timeline = async () => (await (await page.request.get(`${CMS}/api/boards/${id}`)).json()).board.doc.nodes.find((n) => n.type === 'timeline');
    await expect.poll(async () => (await timeline())?.data.lanes?.length || 0, { timeout: 10000 }).toBeGreaterThan(5);
    const tl = await timeline();
    expect(tl.data.lanes).toContain('Party');
    expect(tl.data.lanes).toContain('Ceres Golwit');
    // every card inside it now, sessions in the party's row (in-game dates: 5663)
    expect(tl.data.from).toBeLessThanOrEqual(5663.6);
    expect(tl.data.to).toBeGreaterThan(5663.6);
    // the axis fits the campaign's months (not whole years around it)
    expect(tl.data.from).toBeGreaterThanOrEqual(5663);
    expect(tl.data.to).toBeLessThanOrEqual(5664);
    console.log('timeline', JSON.stringify({ from: tl.data.from, to: tl.data.to, w: tl.width, h: tl.height, lanes: tl.data.lanes.length, laneHeights: tl.data.laneHeights }));
    await page.getByRole('button', { name: 'Show everything' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: shot(testInfo, 'board-timeline-light.png') });

    // the CMS's theme → the board's
    await expect(page.locator('.pb-root')).not.toHaveClass(/pb-theme-dark/);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('.pb-root')).toHaveClass(/pb-theme-dark/);
    await page.screenshot({ path: shot(testInfo, 'board-timeline-dark.png') });

    // a second tab on the same board: both live, "2 here"
    const second = await context.newPage();
    await grimoire(second);
    await second.goto(`${CMS}/v2/#/boards/${id}`);
    await expect(second.locator('.board-status')).toHaveText('Live · 2 here');
    await expect(page.locator('.board-status')).toHaveText('Live · 2 here');
    await second.close();
    await expect(page.locator('.board-status')).toHaveText('Live · saved as you go');

    // back to the list: the board with its elements; deleted with the CMS's own dialog
    await page.getByRole('link', { name: '← Boards' }).click();
    const row = page.locator('.boards-item', { hasText: 'What the NPCs were doing' });
    await expect(row).toContainText(`${people + 9} elements`);
    await page.screenshot({ path: shot(testInfo, 'boards-list-dark.png') });
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
    expect(errors).toEqual([]);
});
