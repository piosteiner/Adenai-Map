// CMS → Media → "From the Grimoire…": a picture already in the Grimoire's library taken into Adenai's set without
// uploading it again (routes/media.js /grimoire/…). The CMS test instance, its stand-in Grimoire
// (test/e2e/cms-test-server.cjs) — the real one is never asked; the media list changes in the instance's memory only.
const { test, expect } = require('@playwright/test');
const { CMS, loginGm } = require('./cms-helpers');

test('closed without the GM login', async ({ request }) => {
    expect((await request.get(`${CMS}/api/media/grimoire/available`)).status()).toBe(401);
    expect((await request.get(`${CMS}/api/media/grimoire/file/gx1-small.png`)).status()).toBe(401);
    expect((await request.post(`${CMS}/api/media/grimoire/gx1`, { data: { category: 'characters' } })).status()).toBe(401);
});

test('a picture of the Grimoire taken into Adenai: chosen, named, filed — in Adenai\'s set and in the media list', async ({ page, request }) => {
    await loginGm(page);
    await page.goto(`${CMS}/v2/#/media`);
    await page.getByRole('button', { name: 'From the Grimoire…' }).click();
    const dialog = page.getByRole('dialog', { name: 'From the Grimoire' });
    const cards = dialog.locator('.grimoire-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({ hasText: 'Tavern brawl' })).toContainText('in no campaign');
    await expect(cards.filter({ hasText: 'Moonlit lake' })).toContainText('open · in other');
    // the thumbnails come through the CMS (the browser has no Grimoire key)
    await expect.poll(() => cards.first().locator('img').evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);
    await expect(cards.first().locator('img')).toHaveAttribute('src', /^\/api\/media\/grimoire\/file\/gx\d-small\.png$/);

    await dialog.getByRole('searchbox', { name: 'Search the Grimoire' }).fill('moon');
    await expect(cards).toHaveCount(1);
    await dialog.getByRole('searchbox', { name: 'Search the Grimoire' }).fill('');
    await cards.filter({ hasText: 'Tavern brawl' }).click();
    await expect(dialog.getByLabel('Title in Adenai')).toHaveValue('Tavern brawl'); // its title offered
    await dialog.getByLabel('Category').selectOption('characters');
    await dialog.getByLabel('Title in Adenai').fill('Brawl at the Gilded Goose');
    await dialog.getByRole('button', { name: 'Add to Adenai' }).click();
    await expect(dialog).toHaveCount(0);

    // the Grimoire was asked to take it into Adenai's set, with Adenai's id for it
    const sent = await (await request.get('http://127.0.0.1:3092/e2e/received')).json();
    expect(sent.at(-1)).toMatchObject({ id: 'gx1', ref: 'characters-gx1', category: 'characters', title: 'Brawl at the Gilded Goose' });
    // it opens in the CMS, in the media list as Adenai's picture
    await expect(page).toHaveURL(/#\/media\/characters-gx1$/);
    await expect(page.getByRole('heading', { name: 'Brawl at the Gilded Goose' })).toBeVisible();
    const lib = await (await request.get(`${CMS}/api/data/media-library.json`)).json();
    expect(lib.images['characters-gx1']).toMatchObject({ grimoireId: 'gx1', category: 'characters', title: 'Brawl at the Gilded Goose', credits: 'Uploaded via the OBS controller' });
});
