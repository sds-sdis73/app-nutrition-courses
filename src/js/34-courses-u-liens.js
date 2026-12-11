// ---------------------------------------------------------------------------
// Outils communs de la cuisine : navigation de semaine, quantités, liens Courses U
// (association d'un article de la liste à un produit Courses U, réutilisée à chaque liste)
// ---------------------------------------------------------------------------
function weekNav({ menu = false } = {}) {
  const end = addDays(state.week, 6);
  return `<div class="week-nav"><button class="icon-btn" data-act="week" data-d="-1" aria-label="Semaine précédente">${ICON.back}</button>
      <strong>${fmtDay(state.week)} – ${fmtDay(end)}</strong>
      <button class="icon-btn" data-act="week" data-d="1" aria-label="Semaine suivante">${ICON.next}</button>
      ${menu ? `<button class="icon-btn" data-act="week-menu" aria-label="Actions de la semaine">${ICON.dots}</button>` : ''}</div>`;
}
const COUNTABLE = new Set(['pièce', 'gousse', 'tranche', 'botte', 'sachet', 'boîte', 'pot', '']);
function fmtQtyBase(q, base) {
  if (base === 'g' && q >= 1000) return `${fmtNum(q / 1000)} kg`;
  if (base === 'ml' && q >= 1000) return `${fmtNum(q / 1000)} l`;
  if (COUNTABLE.has(base)) return `${Math.ceil(q - 0.01)}${base && base !== 'pièce' ? ` ${base}${Math.ceil(q - 0.01) > 1 && !base.endsWith('s') ? 's' : ''}` : ''}`;
  return `${fmtNum(q)} ${base}`;
}
const cuSearch = (name) => `https://www.coursesu.com/recherche?q=${encodeURIComponent(name)}`;
const cuStore = () => (state.settings.store_slug ? `https://www.coursesu.com/drive-${encodeURIComponent(state.settings.store_slug)}` : 'https://www.coursesu.com/');

// retour : rappelé à la fermeture (validation, oubli ou annulation), pour revenir à l'écran d'origine (panier U).
function linkItem(k, name, { retour } = {}) {
  const cur = state.links[k];
  const el = openSheet(`${sheetHead(`Produit pour « ${name} »`)}
    <ol class="muted small" style="margin-top:0;padding-left:18px"><li>Ouvrez la recherche Courses U et choisissez le produit.</li><li>Copiez l'adresse de sa page (elle contient <code>/p/</code>).</li><li>Collez-la ci-dessous : elle sera réutilisée à chaque liste.</li></ol>
    <a class="btn soft block" href="${esc(cuSearch(name))}" target="_blank" rel="noopener">${ICON.search} Rechercher « ${esc(name)} » sur Courses U</a>
    <form class="stack" style="margin-top:12px" data-form="link">
      <label class="field"><span>Lien du produit Courses U</span><input class="input" name="url" type="url" inputmode="url" required placeholder="https://www.coursesu.com/p/…" value="${esc(cur?.url || '')}"></label>
      <label class="field"><span>Nom du produit (facultatif)</span><input class="input" name="label" placeholder="Ex. Oignons jaunes U 1 kg" value="${esc(cur?.label || '')}"></label>
      <p class="muted small" style="margin:0">Le format (500 g, 6x1l, boîte de 12…) est lu dans l'adresse ou dans ce nom : il sert à calculer combien de produits mettre au panier.</p>
      <div class="grid2"><label class="field"><span>Prix (€, facultatif)</span><input class="input" name="prix" type="number" step="0.01" min="0" inputmode="decimal" value="${esc(cur?.prix ?? '')}" placeholder="${cur?.prix_source === 'openprices' ? 'auto' : 'ex. 1,89'}"></label>
        <label class="field"><span>Code-barres (facultatif)</span><input class="input" name="ean" inputmode="numeric" value="${esc(cur?.ean || '')}" placeholder="pour le prix moyen"></label></div>
      ${cur?.prix ? `<p class="muted small" style="margin:0">Prix actuel : ${fmtEur(Number(cur.prix))} (${PRICE_SRC[cur.prix_source] || 'mémorisé'}${cur.prix_date ? `, ${fmtDay(isoToDate(cur.prix_date))}` : ''}).</p>` : ''}
      <button class="btn primary block">Mémoriser</button>
      ${cur ? '<button type="button" class="btn danger block" data-x="del">Oublier ce produit</button>' : ''}
    </form>`, { onClose: retour ? () => setTimeout(retour, 300) : undefined });
  const form = $('form', el);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = safeUrl(form.url.value.trim());
    if (!url || !/(^|\.)coursesu\.com$/.test(new URL(url).hostname)) { toast('Collez un lien coursesu.com'); return; }
    let label = form.label.value.trim();
    // Autre produit, nom laissé tel quel : l'ancien nom ne correspond plus, il est relu dans la nouvelle adresse.
    const autre = !!cur && url !== cur.url;
    if (autre && label === (cur.label || '')) label = '';
    if (!label) { const m = url.match(/\/p\/([^/]+)\//); label = m ? decodeURIComponent(m[1]).replace(/-+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : ''; }
    let manual = parseFloat(form.prix.value.replace(',', '.'));
    let ean = form.ean.value.trim() || null;
    // Autre produit : le prix et le code-barres de l'ancien, laissés tels quels, ne valent plus.
    if (autre && ean === (cur.ean || null)) ean = null;
    if (autre && manual === Number(cur.prix)) manual = NaN;
    const pid = PanierU.pidUrl(url);
    const extra = { ean, pid };
    if (autre) Object.assign(extra, { prix: null, prix_source: null, prix_date: null });
    if (manual > 0 && (autre || manual !== Number(cur?.prix))) Object.assign(extra, { prix: manual, prix_source: 'manuel', prix_date: isoDate(new Date()) });
    try {
      await Data.saveLink(k, url, label, extra);
      closeSheet(); render(); toast('Produit mémorisé');
      // En arrière-plan : prix Courses U si possible, sinon prix moyen Open Prices.
      if (!(manual > 0)) {
        const cu = await Prices.coursesU(url);
        if (cu?.price) await Data.saveLink(k, url, label, { prix: cu.price, prix_source: 'coursesu', prix_date: isoDate(new Date()) });
        else if (ean) await Prices.open(ean);
        if (state.tab === 'courses') render();
      }
    } catch (err) { fail(err); }
  });
  $('[data-x="del"]', el)?.addEventListener('click', async () => {
    try { await Data.deleteLink(k); closeSheet(); render(); } catch (err) { fail(err); }
  });
}
