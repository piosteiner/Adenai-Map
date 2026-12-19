// The Grimoire's pictures in no campaign yet (added there, or uploaded by the OBS controller) come into Adenai's Media
// by themselves (routes/media.js syncFromGrimoire). The CMS test instance, its stand-in Grimoire
// (test/e2e/cms-test-server.cjs) — the real one is never asked; the media list changes in the instance's memory only.
const { test, expect } = require('@playwright/test');
const { CMS, loginGm } = require('./cms-helpers');

const GRIMOIRE = 'http://127.0.0.1:3092';
const library = async (request) => (await (await request.get(`${CMS}/api/data/media-library.json`)).json()).images;

test('a picture in no campaign is in Media without a click, with its title and tags; another campaign\'s is not', async ({ page, request }) => {
    const before = Object.keys(await library(request)).length;
    expect(before).toBeGreaterThan(500); // the rest of the set is still there
    await loginGm(page);
    await page.goto(`${CMS}/v2/#/media`);
    const card = page.locator('.media-card[data-id="general-gx1"]');
    await expect(card).toContainText('Tavern brawl');
    await card.click();
    await expect(page.getByRole('heading', { name: 'Tavern brawl' })).toBeVisible();
    await expect(page.getByLabel('Tags', { exact: true })).toHaveValue('inn');

    const sent = await (await request.get(`${GRIMOIRE}/e2e/received`)).json();
    expect(sent.filter((x) => x.id === 'gx1')).toEqual([{ id: 'gx1', ref: 'general-gx1', category: 'general', caption: '', tags: ['inn'] }]);
    expect(sent.some((x) => x.id === 'gx2')).toBe(false); // open, but another campaign's
    expect((await library(request))['general-gx1']).toMatchObject({ grimoireId: 'gx1', credits: 'Uploaded via the OBS controller', open: false });
});

test('a picture added in the Grimoire while the CMS is open shows when the window comes back to the front', async ({ page, request }) => {
    test.setTimeout(45000);
    await loginGm(page);
    await page.goto(`${CMS}/v2/#/media`);
    await expect(page.locator('.media-card').first()).toBeVisible();
    await request.post(`${GRIMOIRE}/e2e/add`, { data: { id: 'gx3', title: 'Poinsettia' } });
    await page.waitForTimeout(11000); // asked at most every 10 s
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.media-card[data-id="general-gx3"]')).toContainText('Poinsettia');
});

test('a picture renamed in the Grimoire (or the OBS controller) has the new name in Media', async ({ page, request }) => {
    test.setTimeout(45000);
    await loginGm(page);
    const [id, m] = Object.entries(await library(request)).find(([, x]) => x.grimoireId && !x.grimoireId.startsWith('gx'));
    await request.post(`${GRIMOIRE}/e2e/rename`, { data: { id: m.grimoireId, title: 'Barnabaix the Elder' } });
    await new Promise((r) => setTimeout(r, 11000)); // asked at most every 10 s
    await page.goto(`${CMS}/v2/#/media`);
    await expect(page.locator('.media-card').first()).toBeVisible();
    expect((await library(request))[id]).toMatchObject({ title: 'Barnabaix the Elder', caption: m.caption, tags: m.tags });
});
