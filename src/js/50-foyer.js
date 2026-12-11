// ---------------------------------------------------------------------------
// Foyer : membres
// ---------------------------------------------------------------------------
const ageOf = (m, at = new Date()) => {
  const b = new Date(m?.naissance || '');
  return Number.isNaN(b.getTime()) ? null : Math.max(0, (at - b) / (365.25 * 864e5));
};
function openFoyer() {
  const el = openSheet(`${sheetHead('Mon foyer')}
    <button class="btn soft block" data-x="comptes" style="margin-bottom:12px">${ICON.link} Partage du foyer : code d'invitation, comptes, « je suis… »</button>
    <h3 style="margin:0 0 6px">Membres</h3><div data-list></div>
    <button class="btn primary block" data-x="add" style="margin-top:12px">${ICON.plus} Ajouter un membre</button>`);
  const draw = () => {
    $('[data-list]', el).innerHTML = state.members.length ? state.members.map((m) => {
      const age = ageOf(m);
      return `<button class="prod-row" data-id="${m.id}">
      <div class="thumb ph" style="border-radius:50%;font-weight:800;color:var(--primary-strong)">${esc(m.nom.charAt(0).toUpperCase())}</div>
      <div class="grow"><div class="prod-name">${esc(m.nom)}</div><div class="muted small">${age != null ? `${Math.floor(age)} ans` : 'Âge non renseigné'}</div></div></button>`;
    }).join('')
      : '<p class="muted">Aucun membre pour l\'instant.</p>';
  };
  draw();
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-x="add"]')) return memberSheet(null, draw);
    if (e.target.closest('[data-x="comptes"]')) return openFoyerComptes();
    const b = e.target.closest('[data-id]');
    if (b) memberSheet(memberById(b.dataset.id), draw);
  });
}
function memberSheet(m, onDone) {
  const v = m || { nom: '', sexe: 'F', naissance: '', poids_kg: '', activite: 'leger', objectif: 'maintien', evite: [] };
  const el = openSheet(`${sheetHead(m ? m.nom : 'Nouveau membre')}
    <form class="stack" data-form="member">
      <label class="field"><span>Prénom</span><input class="input" name="nom" value="${esc(v.nom)}" required maxlength="60"></label>
      <div class="grid2">
        <label class="field"><span>Sexe</span><select class="input" name="sexe"><option value="F" ${v.sexe === 'F' ? 'selected' : ''}>Femme / fille</option><option value="H" ${v.sexe === 'H' ? 'selected' : ''}>Homme / garçon</option></select></label>
        <label class="field"><span>Date de naissance</span><input class="input" type="date" name="naissance" value="${esc(v.naissance || '')}" max="${isoDate(new Date())}" required></label>
      </div>
      <label class="field"><span>Poids (kg, facultatif)</span><input class="input" type="number" name="poids_kg" min="2" max="300" step="0.1" inputmode="decimal" value="${esc(v.poids_kg ?? '')}"><small class="muted">Sert à estimer les calories des séances Forme.</small></label>
      <button class="btn primary block">Enregistrer</button>
      ${m ? '<button type="button" class="btn danger block" data-x="del">Retirer du foyer</button>' : ''}
    </form>`);
  const f = $('form', el);
  const read = () => ({ ...(m || { activite: 'leger', objectif: 'maintien', evite: [] }), nom: f.nom.value.trim(), sexe: f.sexe.value, naissance: f.naissance.value || null, poids_kg: parseFloat(f.poids_kg.value) || null });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await Data.saveMember({ ...read(), ordre: m ? m.ordre : state.members.length });
      closeSheet(); onDone?.(); render(); toast('Membre enregistré');
    } catch (err) { fail(err, 'Enregistrement impossible'); }
  });
  $('[data-x="del"]', el)?.addEventListener('click', async () => {
    if (!(await confirmSheet(`Retirer ${m.nom} du foyer ?`, 'Retirer'))) return;
    try { await Data.deleteMember(m.id); closeSheet(); onDone?.(); render(); } catch (err) { fail(err); }
  });
}
