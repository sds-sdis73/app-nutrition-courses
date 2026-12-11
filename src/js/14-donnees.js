// ---------------------------------------------------------------------------
// Accès aux données (Supabase)
// ---------------------------------------------------------------------------
// Tables réservées à l'utilisateur connecté (la sécurité RLS filtre par user_id).
const T = {
  settings: 'reglages',
  links: 'liens_produits',
  extras: 'courses_ajouts',
  members: 'foyer_membres',
  placards: 'placards',
};
const me = () => state.user?.id;
const foyer = () => state.foyer?.id;
// Colonnes d'appartenance posées sur chaque ligne créée.
const own = () => ({ user_id: me(), foyer_id: foyer() });

const Data = {
  async loadAll() {
    const [s, l, mb, pl] = await Promise.all([
      db.from(T.settings).select('*').eq('foyer_id', foyer()).maybeSingle(),
      db.from(T.links).select('*').eq('foyer_id', foyer()),
      db.from(T.members).select('*').eq('foyer_id', foyer()).order('ordre').order('created_at'),
      db.from(T.placards).select('*').eq('foyer_id', foyer()).order('name'),
    ]);
    for (const res of [s, l, mb, pl]) if (res.error) throw res.error;
    state.members = mb.data;
    state.placards = pl.data;
    if (!state.placards.some((x) => x.type === 'basique')) await Data.seedBasiques().catch((e) => console.warn(e));
    if (s.data) state.settings = s.data;
    else {
      // Nouveau foyer : aucun magasin choisi (l'appli le demande à la première connexion).
      const ins = await db.from(T.settings).insert({ ...own(), store_name: '', store_slug: '' }).select().single();
      if (ins.error) throw ins.error;
      state.settings = ins.data;
    }
    state.links = Object.fromEntries(l.data.map((x) => [x.ingredient, x]));
  },
  async loadWeek() {
    const week = isoDate(state.week);
    const { data, error } = await db.from(T.extras).select('*').eq('foyer_id', foyer()).eq('week', week).order('created_at');
    if (error) throw error;
    state.extras = data;
    if (state.loaded) Offline.saveWeek();
  },
  async saveMember(m) {
    const { data, error } = await db.from(T.members).upsert({ ...m, ...own() }).select().single();
    if (error) throw error;
    const i = state.members.findIndex((x) => x.id === data.id);
    if (i >= 0) state.members[i] = data; else state.members.push(data);
    return data;
  },
  async deleteMember(id) {
    const { error } = await db.from(T.members).delete().eq('id', id);
    if (error) throw error;
    state.members = state.members.filter((x) => x.id !== id);
  },
  async addExtra(name, qty, aisle) {
    const { data, error } = await db.from(T.extras).insert({ ...own(), week: isoDate(state.week), name, qty: qty || null, aisle }).select().single();
    if (error) throw error;
    state.extras.push(data);
  },
  async setExtraChecked(id, checked) {
    const { error } = await db.from(T.extras).update({ checked }).eq('id', id);
    if (error) throw error;
    const e = state.extras.find((x) => x.id === id);
    if (e) e.checked = checked;
  },
  async deleteExtra(id) {
    const { error } = await db.from(T.extras).delete().eq('id', id);
    if (error) throw error;
    state.extras = state.extras.filter((x) => x.id !== id);
  },
  async addPlacard(row) {
    const { data, error } = await db.from(T.placards).insert({ ...own(), ...row }).select().single();
    if (error) throw error;
    state.placards.push(data);
    return data;
  },
  async deletePlacard(id) {
    const { error } = await db.from(T.placards).delete().eq('id', id);
    if (error) throw error;
    state.placards = state.placards.filter((x) => x.id !== id);
  },
  async seedBasiques() {
    const rows = [...DEFAULT_BASIQUES, '__init__'].map((n) => ({ ...own(), name: n === '__init__' ? '(initialisé)' : n, ing_key: n === '__init__' ? '__init__' : ingKey(n), type: 'basique' }));
    const { data, error } = await db.from(T.placards).insert(rows).select();
    if (error) throw error;
    state.placards.push(...data);
  },
  async saveLink(ingredient, url, label, extra = {}) {
    const prev = state.links[ingredient] || {};
    const row = { ...own(), ingredient, url, label, prix: prev.prix ?? null, prix_source: prev.prix_source ?? null, prix_date: prev.prix_date ?? null, ean: prev.ean ?? null, pid: prev.pid ?? null, ...extra, updated_at: new Date().toISOString() };
    const { error } = await db.from(T.links).upsert(row, { onConflict: 'foyer_id,ingredient' });
    if (error) throw error;
    state.links[ingredient] = row;
    return row;
  },
  async deleteLink(ingredient) {
    const { error } = await db.from(T.links).delete().eq('ingredient', ingredient);
    if (error) throw error;
    delete state.links[ingredient];
  },
  async saveSettings(patch) {
    const { data, error } = await db.from(T.settings).upsert({ ...patch, ...own(), updated_at: new Date().toISOString() }, { onConflict: 'foyer_id' }).select().single();
    if (error) throw error;
    state.settings = data;
  },
};

