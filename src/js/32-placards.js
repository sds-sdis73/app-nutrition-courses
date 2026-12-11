// ---------------------------------------------------------------------------
// Placards : basiques toujours à la maison, stocks « j'en ai déjà »
// ---------------------------------------------------------------------------
const DEFAULT_BASIQUES = ['Sel', 'Poivre', 'Huile d\'olive', 'Huile de tournesol', 'Vinaigre', 'Sucre', 'Farine', 'Moutarde', 'Herbes de Provence', 'Thym', 'Laurier', 'Cumin', 'Curry', 'Paprika', 'Bouillon'];
const keyMatches = (k, p) => !!k && !!p && (k === p || k.startsWith(`${p} `) || p.startsWith(`${k} `));
const basiques = () => state.placards.filter((x) => x.type === 'basique' && x.ing_key !== '__init__');
const stocks = () => state.placards.filter((x) => x.type === 'stock' && (!x.until || x.until >= isoDate(state.week)));
const inPlacard = (k) => basiques().find((p) => keyMatches(k, p.ing_key)) || stocks().find((p) => keyMatches(k, p.ing_key)) || null;

// Basiques permanents (exclus de la liste de courses).
function openBasiques() {
  const el = openSheet(`${sheetHead('Basiques du placard')}
    <p class="muted small" style="margin-top:0">Ces produits sont considérés comme toujours disponibles : ils n'apparaissent pas dans la liste de courses.</p>
    <form class="row" data-form="basique" style="margin-bottom:10px"><input class="input grow" name="name" placeholder="Ajouter un basique (ex. huile de colza)" required><button class="btn primary">${ICON.plus}</button></form>
    <div class="chips wrap" data-list style="flex-wrap:wrap"></div>`);
  const draw = () => {
    $('[data-list]', el).innerHTML = basiques().map((b) => `<span class="chip">${esc(b.name)} <button type="button" class="icon-btn" style="width:28px;height:28px;margin:-6px -10px -6px 0" data-del="${b.id}" aria-label="Retirer">${ICON.close}</button></span>`).join('') || '<p class="muted">Aucun basique.</p>';
  };
  draw();
  $('form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    if (!name) return;
    try { await Data.addPlacard({ name: name.charAt(0).toUpperCase() + name.slice(1), ing_key: ingKey(name), type: 'basique' }); e.target.reset(); draw(); if (state.tab === 'courses') render(); } catch (err) { fail(err); }
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    try { await Data.deletePlacard(b.dataset.del); draw(); if (state.tab === 'courses') render(); } catch (err) { fail(err); }
  });
}
