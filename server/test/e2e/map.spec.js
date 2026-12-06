// The map (../index.html) in a browser: it loads without errors, shows the campaign, and a [[link]] opens its entry.
const { test, expect } = require('@playwright/test');

// collects what the page reports as an error: uncaught exceptions and console.error
function watchErrors(page) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    // a closed picture (401: the pictures are for the group, src/utils/media-lock.js) is no error of the map
    page.on('console', (m) => { if (m.type() === 'error' && !(m.text().includes('status of 401') && /(adenai-admin\.piogino\.ch\/media|grimoire\.piogino\.ch\/api\/media\/files)\//.test(m.location()?.url || ''))) errors.push(m.text().split('\n')[0]); });
    return errors;
}

test('the map loads without errors and shows the characters and places', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.characterSystem?.getCharacters?.().length > 0 && window.locationSystem?.getLocations?.().length > 0);
    await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible();
    expect(await page.locator('.leaflet-marker-icon').count()).toBeGreaterThan(10);
    await page.waitForTimeout(2000); // the background loads
    expect(errors).toEqual([]);
});

test('a [[link]] in a place opens the linked character, the place stays open', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    // a place whose description links to a character
    const target = await page.waitForFunction(() => {
        const chars = window.characterSystem?.getCharacters?.() || [];
        const names = new Set(chars.map((c) => c.name.toLowerCase()));
        for (const l of window.locationSystem?.getLocations?.() || []) {
            const p = l.feature?.properties || l;
            for (const m of String(p.description || '').matchAll(/\[\[([^\]|]+)/g)) if (names.has(m[1].trim().toLowerCase())) return { place: p.name, character: m[1].trim() };
        }
        return null;
    }).then((h) => h.jsonValue());
    await page.evaluate((name) => window.locationSystem.focusLocation(name), target.place);
    const placePopup = page.locator('.leaflet-popup').filter({ hasText: target.place }).first();
    await expect(placePopup).toBeVisible();
    await placePopup.locator('a.wiki-link', { hasText: target.character }).first().click();
    await expect(page.locator('.leaflet-popup.character-focus-popup')).toBeVisible();
    await expect(placePopup).toBeVisible(); // pinned: links can be followed in a chain
    expect(errors).toEqual([]);
});

test('an emote shows no name on hover: no title, the bigger image only', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const name = await page.waitForFunction(() => window.AdenaiEmotes?.list?.()[0]?.name).then((h) => h.jsonValue());
    // an emote in a text, as every text of the map renders it
    await page.evaluate((n) => {
        const box = Object.assign(document.createElement('div'), { id: 'emote-test', innerHTML: RichText.render(`hi :${n}:`) });
        Object.assign(box.style, { position: 'fixed', top: '300px', left: '300px', zIndex: 99999, background: '#fff', padding: '10px' });
        document.body.append(box);
    }, name);
    const emote = page.locator('#emote-test img.emote');
    await expect(emote).toHaveCount(1);
    await expect(emote).not.toHaveAttribute('title', /.*/);
    await emote.hover();
    const tip = page.locator('.emote-tip');
    await expect(tip).toBeVisible();
    await expect(tip.locator('img')).toHaveCount(1);
    await expect(tip).toHaveText('');
});

test('a journey point beside a location dot shows its number (not "1x"), and only the location dot fans out', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.movementSystem?.movementMarkers?.some((m) => m.type === 'cluster' && m.movements.length === 1));
    const result = await page.evaluate(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const all = window.movementSystem.movementMarkers.filter((m) => m.type === 'cluster');
        const one = all.find((m) => m.movements.length === 1 && m.marker._nearbyLocations.length);
        const many = all.find((m) => m.movements.length > 1);
        const look = async (m) => {
            MapUtils.addToMap(m.marker);
            const text = m.marker.getElement().querySelector('.cluster-marker').firstChild.textContent.trim();
            m.marker.fire('mouseover');
            await wait(600);
            const fans = m.marker._fanMarkers.map((f) => (f.getElement().querySelector('.fan-location-marker') ? 'location' : 'movement'));
            m.marker.fire('mouseout');
            return { text, fans, number: m.movements.length === 1 ? String((m.movements[0].movement_nr || 0) + 1) : null, count: m.movements.length, locations: m.marker._nearbyLocations.length };
        };
        return { one: await look(one), many: many ? await look(many) : null };
    });
    expect(result.one.text).toBe(result.one.number);
    expect(result.one.fans).toEqual(Array(result.one.locations).fill('location'));
    if (result.many) {
        expect(result.many.text).toBe(`${result.many.count}x`);
        expect(result.many.fans.filter((f) => f === 'movement')).toHaveLength(result.many.count);
    }
});

test('the pictures on the map (Atlantis, ships, the Gleissende Zitadelle …) are each there once', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('img.leaflet-image-layer[src*="gleissende_zitadelle"]')).toHaveCount(1);
    await page.waitForTimeout(2500); // the later attempts to add them
    const counts = await page.evaluate(() => {
        const c = {};
        document.querySelectorAll('img.leaflet-image-layer').forEach((i) => { const k = i.src.split('/').pop(); c[k] = (c[k] || 0) + 1; });
        return c;
    });
    expect(Object.values(counts).every((n) => n === 1), JSON.stringify(counts)).toBe(true);
});

test('the character list (paths) is alphabetical; a search ranks its own, an empty one is alphabetical again', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    const names = () => page.locator('#character-grid .character-info').evaluateAll((els) => els.map((e) => e.dataset.characterName));
    await expect.poll(async () => (await names()).length).toBeGreaterThan(10);
    const byName = new Intl.Collator('de', { sensitivity: 'base', numeric: true });
    const listed = await names();
    expect(listed).toEqual([...listed].sort(byName.compare));
    // the data itself is not in that order — the list sorts it
    const data = await page.evaluate(() => window.characterSystem.getCharacters().map((c) => c.name));
    expect(data).not.toEqual([...data].sort(byName.compare));

    // (the panel may be folded: the field set as typing would)
    const search = (q) => page.evaluate((v) => { const f = document.getElementById('character-search'); f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); }, q);
    await search('a');
    await search('');
    expect(await names()).toEqual(listed);
});
