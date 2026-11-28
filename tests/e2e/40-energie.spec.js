// Module « Énergie » : liaison du compteur Linky par jeton conso.boris.sh, consommation de la veille, courbe par demi-heure,
// 30 derniers jours, prix du kWh, tuile de l'Accueil, délier. La fonction serveur « energie » est simulée, et les tables
// aussi (les vraies tables ne sont jamais touchées). Données inventées.
const assert = require('node:assert/strict');
const H = require('../helpers');
const { installPgMock } = require('./pg-mock');

const TABLES = ['energie_connexions', 'energie_jours', 'energie_courbe'];
let mock = null;
let foyerId = null;
let appels = [];
const JETON = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: ['11111111111111'] })).toString('base64url')}.sig`;
const iso = (d) => d.toISOString().slice(0, 10);

function remplir(auj) {
  const d0 = new Date(`${auj}T12:00:00Z`);
  mock.energie_connexions.splice(0, Infinity, { foyer_id: foyerId, prm: '11111111111111', synchro_le: new Date().toISOString(), erreur: null, prix_kwh: null });
  mock.energie_jours.splice(0, Infinity);
  for (let i = 40; i >= 1; i--) mock.energie_jours.push({ foyer_id: foyerId, jour: iso(new Date(d0 - i * 864e5)), wh: i === 1 ? 15000 : 12000 });
  const hier = iso(new Date(d0 - 864e5));
  mock.energie_courbe.splice(0, Infinity);
  for (let k = 1; k <= 48; k++) {
    const h = Math.floor(k / 2), m = k % 2 ? 30 : 0;
    const instant = k === 48 ? `${auj} 00:00:00` : `${hier} ${String(h).padStart(2, '0')}:${m ? '30' : '00'}:00`;
    mock.energie_courbe.push({ foyer_id: foyerId, instant, w: k === 38 ? 3200 : k >= 4 && k <= 12 ? 180 : 600 });
  }
}

module.exports = {
  name: 'Énergie (compteur Linky)',
  async before({ page }) {
    // Toujours simulées, même une fois la migration appliquée : le scénario ne touche jamais aux vraies données du foyer.
    mock = await installPgMock(page, { tables: TABLES, keys: { energie_connexions: ['foyer_id'], energie_jours: ['foyer_id', 'jour'], energie_courbe: ['foyer_id', 'instant'] } });
    foyerId = await page.evaluate(() => foyer());
    const auj = await page.evaluate(() => isoDate(new Date()));
    await page.route((u) => u.pathname.endsWith('/functions/v1/energie'), async (route) => {
      const corps = JSON.parse(route.request().postData() || '{}');
      appels.push(corps.action);
      const rep = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (corps.action === 'lier') {
        if (corps.jeton !== JETON) return rep(400, { error: 'Ce jeton n\'est pas reconnu : copie-le en entier depuis conso.boris.sh.' });
        remplir(auj);
        return rep(200, { ok: true, prm: '11111111111111', jours: 40, demiHeures: 48 });
      }
      if (corps.action === 'synchro') return rep(200, { ok: true, deja: true });
      if (corps.action === 'delier') { for (const t of TABLES) mock[t].splice(0, Infinity); return rep(200, { ok: true }); }
      return rep(400, { error: 'Action inconnue' });
    });
    console.log('    (tables et fonction serveur simulées)');
  },
  tests: [
    { name: 'non relié : explications et refus d\'un jeton illisible', fn: async ({ page }) => {
      if (!mock) return;
      await H.openTab(page, 'energie');
      await page.waitForSelector('form[data-form="energie-lier"]');
      assert.match(await page.$eval('#main', (e) => e.textContent), /conso\.boris\.sh/);
      await page.fill('form[data-form="energie-lier"] [name="jeton"]', 'abc');
      await page.click('form[data-form="energie-lier"] button');
      await page.waitForTimeout(800);
      assert.match(await H.toastText(page), /pas reconnu/);
      assert.ok(await H.noHorizontalScroll(page));
    } },
    { name: 'relier : veille, écart, courbe par demi-heure, 30 jours ; tuile de l\'Accueil', fn: async ({ page }) => {
      if (!mock) return;
      await page.fill('form[data-form="energie-lier"] [name="jeton"]', JETON);
      await page.click('form[data-form="energie-lier"] button');
      await page.waitForSelector('.en-hier', { timeout: 5000 });
      const t = await page.$eval('#main', (e) => e.textContent);
      assert.match(t, /Hier/);
      assert.match(t, /15 kWh/);
      assert.match(t, /\+25 % par rapport à la moyenne des 7 jours/);
      assert.match(t, /pic 3[\s ]?200 W vers 18 h 30/);
      assert.match(t, /talon la nuit ≈ 180 W/);
      assert.equal(await page.$$eval('.en-carte:nth-of-type(2) .en-barres rect', (l) => l.length), 48);
      assert.ok(await H.noHorizontalScroll(page));
      await H.openTab(page, 'accueil-famille');
      await page.waitForSelector('.af-tuile');
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.af-tuile')].some((b) => /Électricité hier/.test(b.textContent) && /15 kWh/.test(b.textContent))));
    } },
    { name: 'prix du kWh : coût de la veille affiché', fn: async ({ page }) => {
      if (!mock) return;
      await H.openTab(page, 'energie');
      await page.waitForSelector('form[data-form="energie-prix"]');
      await page.fill('form[data-form="energie-prix"] [name="prix"]', '0.25');
      await page.click('form[data-form="energie-prix"] button');
      await page.waitForTimeout(800);
      assert.match(await page.$eval('.en-hier', (e) => e.textContent), /3,75 €/);
    } },
    { name: 'jour par jour : prix de chaque journée ; toucher une journée ouvre son détail (courbe, moments, jours voisins)', fn: async ({ page }) => {
      if (!mock) return;
      const lignes = await page.$$eval('.en-liste .en-ligne', (l) => l.map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
      assert.equal(lignes.length, 30);
      assert.match(lignes[0], /15 kWh\s*3,75 €/);
      assert.match(lignes[1], /12 kWh\s*3,00 €/);
      await page.click('.en-liste .en-ligne');
      await page.waitForSelector('.sheet-wrap.open [data-en-detail] .en-gros', { timeout: 5000 });
      let t = await page.$eval('.sheet-wrap.open', (e) => e.textContent);
      assert.match(t, /15 kWh/);
      assert.match(t, /3,75 €/);
      assert.match(t, /\+25 % par rapport à la moyenne des 7 jours d'avant \(12 kWh\)/);
      assert.match(t, /Même jour la semaine d'avant : 12 kWh/);
      assert.match(t, /Soir \(18 h – 24 h\)/);
      assert.equal(await page.$$eval('.sheet-wrap.open .en-barres rect', (l) => l.length), 48);
      await page.click('.sheet-wrap.open [data-x="prec"]');
      await page.waitForTimeout(500);
      t = await page.$eval('.sheet-wrap.open', (e) => e.textContent);
      assert.match(t, /12 kWh/);
      assert.match(t, /Pas de détail par demi-heure/);
      await H.closeSheets(page);
      // Toucher une barre du graphique des 30 jours.
      // Toucher la dernière colonne du graphique (l'outil de test clique mal dans un SVG étiré : événement envoyé directement).
      await page.locator('.en-barres.cliquable g:last-of-type .en-zone').dispatchEvent('click');
      await page.waitForSelector('.sheet-wrap.open [data-en-detail] .en-gros', { timeout: 5000 });
      assert.match(await page.$eval('.sheet-wrap.open', (e) => e.textContent), /15 kWh/);
      assert.ok(await H.noHorizontalScroll(page));
      await H.closeSheets(page);
    } },
    { name: 'délier : jeton et historique effacés, retour à l\'écran de liaison', fn: async ({ page }) => {
      if (!mock) return;
      await page.click('[data-act="energie-delier"]');
      await page.click('.sheet-wrap.open [data-x="yes"]');
      await page.waitForSelector('form[data-form="energie-lier"]', { timeout: 5000 });
      assert.equal(mock.energie_jours.length, 0);
      assert.ok(appels.includes('delier'));
    } },
  ],
};
