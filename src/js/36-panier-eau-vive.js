// ---------------------------------------------------------------------------
// Deux drives : Courses U et L'Eau Vive (magasin bio).
// « Mes paniers » : chaque article de la liste va dans l'un ou l'autre panier. Par défaut, les fruits et légumes vont
// chez L'Eau Vive et le reste chez Courses U ; le choix se change article par article (ou pour tout un rayon) et reste
// mémorisé d'une semaine sur l'autre sur l'appareil (clé panier:magasin:<clé de l'article> = 'u' | 'ev').
//
// Panier L'Eau Vive : pas d'association à faire. Sur eau-vive.com, le favori « Remplir L'Eau Vive » cherche chaque article
// par son nom dans le magasin choisi sur le site (api.eau-vive.com/api/v2/search), choisit le poids vendu (500 g, 1 kg…)
// le plus proche du besoin, puis l'ajoute au panier (orders/add_to_cart) avec la session de l'utilisateur, lue dans les
// cookies du site. Aucun identifiant ni jeton ne transite par Tribu. Le favori ne valide jamais de commande.
// ---------------------------------------------------------------------------
const EV_SITE = 'https://www.eau-vive.com/magasin-bio';
const EV_RAYONS_DEFAUT = ['Fruits & légumes'];

// Poids et nombre à commander pour un besoin { v, base } (base 'g', 'ml' ou 'pièce', ou null si inconnu),
// d'après la fiche produit L'Eau Vive (weightInfos, weightOptions). → { quantity, weight_option, grammes }.
// Fonction autonome : elle est recopiée telle quelle dans le favori.
function choixPoidsEauVive(besoin, produit) {
  const wi = (produit && produit.weightInfos) || {};
  const nb = (x) => { const n = parseFloat(String(x == null ? '' : x).replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : 0; };
  const opts = ((produit && produit.weightOptions) || [])
    .map((o) => ({ slug: String(o.slugName != null ? o.slugName : o.currentWeight), g: nb(o.currentWeight) || nb(o.slugName) }))
    .filter((o) => o.g > 0).sort((a, b) => a.g - b.g);
  let pu = nb(wi.perUnitWeight); if (pu && pu < 5) pu *= 1000; // poids d'une pièce, en grammes
  let g = 0, pieces = 0;
  if (besoin && besoin.v > 0) {
    if (besoin.base === 'pièce') { pieces = besoin.v; if (pu) g = pieces * pu; } else g = besoin.v;
  }
  const borne = (q) => Math.max(1, Math.min(20, q));
  if (opts.length) {
    if (!g) return { quantity: 1, weight_option: opts[0].slug, grammes: opts[0].g };
    // Le moins de surplus possible, puis le moins de sachets.
    let best = null;
    for (const o of opts) {
      const q = borne(Math.ceil(g / o.g - 0.05)), total = q * o.g;
      if (!best || total < best.total || (total === best.total && q < best.q)) best = { o, q, total };
    }
    return { quantity: best.q, weight_option: best.o.slug, grammes: best.total };
  }
  // Vendu à la pièce ou au paquet : nombre de pièces, sinon besoin ÷ poids du paquet.
  if (pieces) return { quantity: borne(Math.ceil(pieces - 0.05)), weight_option: null, grammes: 0 };
  const poids = (/^(kg|l)$/i.test(String(wi.unit || '')) ? nb(wi.weight) * 1000 : nb(wi.weight)) || pu;
  if (g && poids) return { quantity: borne(Math.ceil(g / poids - 0.05)), weight_option: null, grammes: 0 };
  return { quantity: 1, weight_option: null, grammes: 0 };
}

const PanierEV = {
  // Magasin d'un article : choix mémorisé, sinon L'Eau Vive pour les fruits et légumes, Courses U pour le reste.
  magasin(a) { const v = store.get(`panier:magasin:${a.cle}`, null); return v === 'u' || v === 'ev' ? v : (EV_RAYONS_DEFAUT.includes(a.rayon) ? 'ev' : 'u'); },
  setMagasin(a, m) { store.set(`panier:magasin:${a.cle}`, m === (EV_RAYONS_DEFAUT.includes(a.rayon) ? 'ev' : 'u') ? null : m); },
  repartir(articles) { const u = [], ev = []; for (const a of articles) (this.magasin(a) === 'ev' ? ev : u).push(a); return { u, ev }; },
  // [{ nom, besoin }] (besoin : texte « 500 g », « 3 », ou { v, base }) → liste codée « nom~valeur~base » séparée par « | ».
  code(articles) {
    const net = (t) => String(t).replace(/[~|#]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    return articles.map((a) => {
      const b = a.besoin && typeof a.besoin === 'object' ? a.besoin : PanierU.mesure(a.besoin, { nu: true });
      return [net(a.nom), b ? +b.v.toFixed(2) : '', b ? b.base : ''].join('~');
    }).filter((x) => !x.startsWith('~')).join('|');
  },
  lire(code) {
    return String(code || '').split('|').map((x) => x.split('~')).filter(([n]) => n && n.trim())
      .map(([nom, v, base]) => ({ nom: nom.trim(), besoin: Number(v) > 0 && /^(g|ml|pièce)$/.test(base) ? { v: Number(v), base } : null }));
  },
  lien(articles) { return `${EV_SITE}#tribu-ev=${encodeURIComponent(this.code(articles))}`; },
};

// Le favori : exécuté sur eau-vive.com ; reçoit choixPoidsEauVive en paramètre (il ne dépend d'aucune variable de Tribu).
function remplirPanierEauVive(choixPoids) {
  (async () => {
    if (!/(^|\.)eau-vive\.com$/.test(location.hostname)) { alert('Ouvrez d’abord eau-vive.com (connecté à votre compte), puis touchez ce favori.'); return; }
    let brut = (location.hash.match(/tribu-ev=([^&]+)/) || [])[1];
    if (!brut) brut = (prompt('Collez la liste copiée depuis Tribu :') || '').replace(/^.*tribu-ev=/, '');
    try { brut = decodeURIComponent(brut); } catch (e) { /* déjà décodé */ }
    const articles = String(brut).split('|').map((x) => x.split('~')).filter(([n]) => n && n.trim())
      .map(([nom, v, base]) => ({ nom: nom.trim(), besoin: Number(v) > 0 ? { v: Number(v), base } : null }));
    if (!articles.length) { alert('Aucun article à ajouter.'); return; }
    const API = 'https://api.eau-vive.com/api/v2';
    const cookie = (n) => { const m = document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')); if (!m) return ''; let v = m[1]; try { v = decodeURIComponent(v); } catch (e) { /* tel quel */ } return v.replace(/^"|"$/g, ''); };
    const bandeau = document.createElement('div');
    bandeau.style.cssText = 'position:fixed;left:12px;right:12px;top:12px;z-index:2147483647;max-height:80vh;overflow:auto;padding:14px 16px;border-radius:12px;background:#1d1d1f;color:#fff;font:600 15px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.35)';
    document.body.appendChild(bandeau);
    const dire = (t) => { bandeau.textContent = t; };
    let jeton = cookie('auth_token');
    const boutique = cookie('current_shop_id');
    if (!jeton || !boutique) { dire('Tribu : connectez-vous à L’Eau Vive et choisissez votre magasin, puis touchez à nouveau le favori.'); setTimeout(() => bandeau.remove(), 9000); return; }
    const appel = async (chemin, corps, encore = true) => {
      const r = await fetch(API + chemin, { method: corps ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + jeton, 'ev-shop-id': boutique }, body: corps ? JSON.stringify(corps) : undefined });
      if (r.status === 401 && encore && cookie('refresh_token')) {
        const t = await fetch(API + '/token/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ refresh_token: cookie('refresh_token') }) });
        if (t.ok) { const j = await t.json(); jeton = j.token || j.access_token || jeton; return appel(chemin, corps, false); }
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    };
    const sans = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const chercher = async (q) => {
      const rep = await appel('/search', { search: { q, 'variants.shop': boutique, 'variants.price__gt': 0 }, only: null, limit: 12, page: 0 });
      const p = rep && rep.product;
      return (Array.isArray(p) ? p : p && (p[0] || p['0'])) || [];
    };
    // Le produit dont le nom commence par le premier mot cherché, sinon qui le contient, sinon le premier résultat.
    const meilleur = (liste, nom) => { const mot = sans(nom).split(/[^a-z]+/).filter((m) => m.length > 2)[0] || sans(nom); const rac = mot.replace(/s$/, ''); return liste.find((p) => sans(p.name || '').startsWith(rac)) || liste.find((p) => sans(p.name || '').includes(rac)) || liste[0]; };
    const poidsTxt = (g) => (g >= 1000 ? (g / 1000) + ' kg' : g + ' g');
    let panier = cookie('cart_token_value');
    const ajoutes = [], absents = [];
    for (let i = 0; i < articles.length; i++) {
      const a = articles[i];
      dire('Tribu : ' + (i + 1) + '/' + articles.length + ' · ' + a.nom + '…');
      try {
        let res = await chercher(a.nom);
        if (!res.length && /s$/i.test(a.nom)) res = await chercher(a.nom.replace(/s$/i, ''));
        if (!res.length) { absents.push(a.nom); continue; }
        let p = meilleur(res, a.nom);
        if (p.slug && !p.weightInfos) { try { p = Object.assign({}, p, await appel('/product/' + encodeURIComponent(p.slug))); } catch (e) { /* fiche courte */ } }
        const c = choixPoids(a.besoin, p);
        const cart = await appel('/orders/add_to_cart' + (panier ? '?tokenValue=' + encodeURIComponent(panier) : ''), { items: [{ product_id: p.id || p._id, quantity: c.quantity, from_recipe: null, weight_option: c.weight_option }] });
        if (cart && cart.tokenValue && cart.tokenValue !== panier) { panier = cart.tokenValue; document.cookie = 'cart_token_value=' + encodeURIComponent(panier) + '; path=/; max-age=2592000'; }
        ajoutes.push(a.nom + ' → ' + (p.name || 'produit') + ' · ' + c.quantity + (c.weight_option ? ' × ' + poidsTxt(c.grammes / c.quantity) : ''));
      } catch (e) { absents.push(a.nom); }
      await new Promise((r) => setTimeout(r, 300));
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* sans importance */ }
    bandeau.textContent = '';
    const titre = document.createElement('div');
    titre.textContent = 'Tribu : ' + ajoutes.length + ' article' + (ajoutes.length > 1 ? 's' : '') + ' ajouté' + (ajoutes.length > 1 ? 's' : '') + ' au panier' + (absents.length ? ', ' + absents.length + ' introuvable' + (absents.length > 1 ? 's' : '') : '') + '. Vérifiez avant de valider.';
    const liste = document.createElement('ul');
    liste.style.cssText = 'margin:8px 0;padding-left:18px;font-weight:400;font-size:14px';
    ajoutes.concat(absents.map((n) => '✗ ' + n + ' : introuvable dans votre magasin')).forEach((t) => { const li = document.createElement('li'); li.textContent = t; liste.appendChild(li); });
    const aller = document.createElement('a');
    aller.href = '/panier'; aller.textContent = 'Voir le panier';
    aller.style.cssText = 'display:inline-block;margin-right:10px;padding:8px 14px;border-radius:999px;background:#008145;color:#fff;text-decoration:none';
    const fermer = document.createElement('button');
    fermer.textContent = 'Fermer'; fermer.onclick = () => bandeau.remove();
    fermer.style.cssText = 'padding:8px 14px;border-radius:999px;border:0;background:#444;color:#fff;font:inherit';
    bandeau.append(titre, liste, aller, fermer);
  })();
}
const favoriPanierEV = () => `javascript:${encodeURIComponent(`(${remplirPanierEauVive.toString()})(${choixPoidsEauVive.toString()})`)}`;

// Panier L'Eau Vive. articles : [{ cle, nom, besoin }].
function panierEVSheet(articles, { retour, envoye } = {}) {
  const el = openSheet(`${sheetHead('Remplir mon panier L’Eau Vive')}
    <p class="muted small" style="margin-top:0">${articles.length} article${articles.length > 1 ? 's' : ''}. Sur le site, chacun est cherché par son nom dans votre magasin et ajouté au bon poids (500 g, 1 kg…).</p>
    ${articles.length ? `<div class="pu-liste">${articles.map((a) => { const b = PanierU.mesure(a.besoin, { nu: true }); return `<div class="pu-ligne"><span class="grow"><b>${esc(a.nom)}</b></span><span class="muted small">${esc(b ? fmtMesure(b) : 'quantité libre')}</span></div>`; }).join('')}</div>
      <a class="btn primary block" style="margin-top:12px" data-x="ouvrir" href="${esc(PanierEV.lien(articles))}" target="_blank" rel="noopener">${ICON.cart} Ouvrir L’Eau Vive et remplir</a>
      <p class="muted small" style="margin:8px 0 0">Sur la page L’Eau Vive qui s'ouvre (connecté à votre compte), touchez le favori <b>Remplir L’Eau Vive</b>. La liste est aussi copiée : si le favori la demande, collez-la.</p>`
      : '<p class="muted small">Aucun article n\'est prévu chez L’Eau Vive.</p>'}
    ${retour ? '<button class="btn block" style="margin-top:8px" data-x="retour">Revenir à mes paniers</button>' : ''}
    <details class="ndetails"><summary>Première fois : installer le favori « Remplir L’Eau Vive »</summary>
      <p class="small"><b>Sur ordinateur</b> : glissez ce bouton dans la barre des favoris : <a class="btn small" data-x="favori" href="${esc(favoriPanierEV())}">Remplir L’Eau Vive</a></p>
      <p class="small"><b>Sur iPhone (Safari)</b></p>
      <ol class="small pu-etapes"><li>Touchez <b>Copier le favori</b> ci-dessous.</li><li>Sur n'importe quelle page, touchez <b>Partager › Ajouter un signet</b>, nommez-le « Remplir L’Eau Vive », enregistrez.</li>
        <li>Ouvrez les signets, touchez <b>Modifier</b>, puis ce signet : effacez l'adresse et collez celle copiée.</li></ol>
      <button class="btn block" data-x="copier-favori">${ICON.copy} Copier le favori</button>
      <p class="muted small">Le favori n'agit que sur eau-vive.com, avec votre session et le magasin choisi sur le site : il ajoute les produits au panier, sans jamais valider de commande.</p>
    </details>`);
  const copier = async (txt, msg) => { try { await navigator.clipboard.writeText(txt); toast(msg); } catch { toast('Copie impossible sur ce navigateur'); } };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    if (b.dataset.x === 'favori') { e.preventDefault(); toast('Glissez ce bouton dans la barre des favoris'); return; }
    if (b.dataset.x === 'ouvrir') { copier(PanierEV.code(articles), 'Liste copiée'); envoye?.('L’Eau Vive', articles); }
    if (b.dataset.x === 'copier-favori') copier(favoriPanierEV(), 'Favori copié : collez-le comme adresse du signet');
    if (b.dataset.x === 'retour') { closeSheet(); setTimeout(retour, 320); }
  });
}

// « Mes paniers » : répartir la liste entre Courses U et L'Eau Vive, puis remplir l'un ou l'autre.
// articles : [{ cle, nom, besoin, rayon }] à acheter (non cochés, hors placard), dans l'ordre des rayons.
// envoye(magasin, articles) : appelé à l'ouverture de l'un ou l'autre drive.
function paniersSheet(articles, { envoye } = {}) {
  const rouvrir = () => paniersSheet(articles, { envoye });
  const dessiner = () => {
    const { u, ev } = PanierEV.repartir(articles);
    const rayons = [];
    for (const a of articles) { let r = rayons.find((x) => x.nom === a.rayon); if (!r) rayons.push(r = { nom: a.rayon || 'Autres', articles: [] }); r.articles.push(a); }
    const bascule = (a) => { const m = PanierEV.magasin(a); return `<div class="pn-choix" role="group" aria-label="Panier pour ${esc(a.nom)}">
      <button data-x="mettre" data-m="u" data-cle="${esc(a.cle)}" aria-pressed="${m === 'u'}">U</button><button data-x="mettre" data-m="ev" data-cle="${esc(a.cle)}" aria-pressed="${m === 'ev'}">Eau Vive</button></div>`; };
    return `${sheetHead('Mes paniers drive')}
      <p class="muted small" style="margin-top:0">Choisissez pour chaque article le magasin où le commander. Le choix est gardé pour les semaines suivantes.</p>
      <div class="pn-totaux">
        <button class="pn-total" data-x="remplir-u"><span class="pn-nom">Courses U</span><b>${u.length}</b><span class="small">article${u.length > 1 ? 's' : ''} · remplir ›</span></button>
        <button class="pn-total ev" data-x="remplir-ev"><span class="pn-nom">L’Eau Vive</span><b>${ev.length}</b><span class="small">article${ev.length > 1 ? 's' : ''} · remplir ›</span></button>
      </div>
      ${rayons.map((r) => { const tousEV = r.articles.every((a) => PanierEV.magasin(a) === 'ev'); return `<div class="pn-rayon"><div class="pn-rayon-tete"><b>${esc(r.nom)}</b>
          <button class="pu-auto" data-x="rayon" data-r="${esc(r.nom)}" data-m="${tousEV ? 'u' : 'ev'}">tout chez ${tousEV ? 'U' : 'L’Eau Vive'}</button></div>
        ${r.articles.map((a) => `<div class="pu-ligne"><span class="grow">${esc(a.nom)}${a.besoin ? ` <span class="muted small">${esc(String(a.besoin))}</span>` : ''}</span>${bascule(a)}</div>`).join('')}</div>`; }).join('')
      || '<p class="muted small">La liste est vide.</p>'}`;
  };
  const el = openSheet(dessiner());
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    const x = b.dataset.x;
    if (x === 'mettre' || x === 'rayon') {
      const cibles = x === 'mettre' ? articles.filter((a) => a.cle === b.dataset.cle) : articles.filter((a) => (a.rayon || 'Autres') === b.dataset.r);
      for (const a of cibles) PanierEV.setMagasin(a, b.dataset.m);
      const haut = el.scrollTop;
      el.innerHTML = (el.querySelector('.sheet-grip')?.outerHTML || '') + dessiner();
      el.scrollTop = haut;
      return;
    }
    const { u, ev } = PanierEV.repartir(articles);
    if (x === 'remplir-u') { closeSheet(); setTimeout(() => panierUSheet(u, { envoye }), 320); }
    if (x === 'remplir-ev') { closeSheet(); setTimeout(() => panierEVSheet(ev, { retour: rouvrir, envoye }), 320); }
  });
}
