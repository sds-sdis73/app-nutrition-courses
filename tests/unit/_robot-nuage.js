// Faux nuage Dreamehome et faux robot, pour essayer la fonction robot sans réseau ni robot (données inventées).
// Il répond aux mêmes adresses que le vrai, d'après le protocole documenté par les projets Tasshack/dreame-vacuum et malard/node-dreame.
const crypto = require('node:crypto');
const zlib = require('node:zlib');

// Appartement inventé : quatre pièces sur une grille de 5 cm. [numéro, type, x, y, largeur, hauteur] en cases.
const PIECES = [[1, 1, 2, 2, 90, 80], [2, 4, 94, 2, 60, 50], [3, 2, 94, 54, 60, 58], [4, 6, 2, 84, 40, 28]];
const L = 156, H = 114, PAS = 50, X0 = -4000, Y0 = -3000;

function image(json, valeur, { type = 73, pieces = PIECES } = {}) {
  const e = Buffer.alloc(27);
  [[0, 7], [2, 1], [5, 1200], [7, 400], [9, 90], [11, -3700], [13, 0], [15, 0], [17, PAS], [19, L], [21, H], [23, X0], [25, Y0]].forEach(([o, v]) => e.writeInt16LE(v, o));
  e.writeInt8(type, 4);
  const px = Buffer.alloc(L * H);
  for (const [id, , x, y, l, h] of pieces) {
    for (let j = y - 1; j <= y + h; j++) for (let i = x - 1; i <= x + l; i++) {
      const mur = j < y || i < x || j === y + h || i === x + l;
      if (mur && px[j * L + i]) continue;
      px[j * L + i] = valeur(id, mur);
    }
  }
  return Buffer.concat([e, px, Buffer.from(JSON.stringify(json))]);
}
const encoder = (b) => zlib.deflateSync(b).toString('base64').replace(/\//g, '_').replace(/\+/g, '-');
function chiffrer(b, cle) {
  const k = crypto.createHash('sha256').update(cle).digest('hex').slice(0, 32);
  let z = zlib.deflateSync(b);
  z = Buffer.concat([z, Buffer.alloc((16 - (z.length % 16)) % 16)]);
  const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(k), Buffer.from('NRwnBj5FsNPgBNbT')).setAutoPadding(false);
  return Buffer.concat([c.update(z), c.final()]).toString('base64');
}

class FauxNuage {
  constructor() {
    this.email = 'essai@exemple.fr'; this.mdp = 'secret-essai'; this.appels = []; this.muet = new Set(); this.n = 0; this.renouvellement = 'r0'; this.connexions = 0;
    this.pieces = PIECES.map((p) => [...p]); this.nouvelle = false; this.menages = [[1766700000, 48, 52, 1], [1766600000, 28, 32, 0]];
    this.noms = { 4: 'Salle d\'eau' };
    this.cleanset = { 1: [1, 16, 1, 1, 2, 1], 2: [1, 16, 1, 2, 2, 1], 3: [0, 5, 1, 3, 0, 1], 4: [2, 27, 2, 4, 1, 2] };
    this.vw = { line: [[-3900, 1000, -3000, 1000]], rect: [[-1000, -1500, 0, -500]], mop: [] };
    this.props = {
      2.1: 13, 2.2: 0, 3.1: 100, 3.2: 3, 4.1: 13, 4.2: 0, 4.3: 0, 4.4: 1, 4.5: 2, 4.6: 1, 4.7: 0, 4.11: 1, 4.12: 1, 4.17: 0, 4.23: (16 << 16) | (20 << 8) | 2, 4.25: 0, 4.26: 0, 4.27: 0, 4.36: 2,
      '4.40': 3, 4.41: 0, 4.46: 1, '4.50': JSON.stringify([{ k: 'SmartHost', v: 1 }, { k: 'CleanRoute', v: 1 }, { k: 'AutoDry', v: 1 }, { k: 'HotWash', v: 1 }, { k: 'LessColl', v: 0 }, { k: 'SmartAutoMop', v: 0 }, { k: 'BackWashType', v: 1 }]),
      4.63: 0, 6.7: 0, 5.4: JSON.stringify([{ id: 1, en: true, st: '22:00', et: '08:00', wk: 127, ss: 0 }]), 6.3: 'ali/carte,cle-carte', 6.8: 'ali/liste', 7.1: 60, 8.2: '3-1-09:30-1000100-1-0-0-0-0',
      9.1: 210, 9.2: 70, 10.1: 95, 10.2: 48, 11.1: 12, 11.2: 18, 15.1: 1, 16.1: 55, 16.2: 16, 18.1: 81, 18.2: 65, 20.1: 90, 27.1: 0, 27.2: 0, 27.3: 0, 27.4: 0, 28.1: 16,
    };
  }

  carteBrute() {
    const seg = Object.fromEntries(this.pieces.map(([id, type]) => [id, { type: this.noms[id] ? 0 : type, index: 0, roomID: 100 + id, ...(this.noms[id] ? { name: Buffer.from(this.noms[id]).toString('base64') } : {}) }]));
    const enregistree = encoder(image({ seg_inf: seg, vw: this.vw }, (id, mur) => (mur ? 128 : id), { pieces: this.pieces }));
    const enCours = Number(this.props['4.7']) > 0;
    return image({ ris: 2, rism: enregistree, cleanset: this.cleanset, sa: enCours ? [[2, 0]] : [], tr: enCours ? 'S1000,0L200,0L0,300M1200,400L100,0' : '', ct: 0, cs: 0, ...(this.nouvelle ? { suw: 6 } : {}), ...(enCours ? {} : { robot: [-3700, 0] }) }, () => 1);
  }

  action({ siid, aiid, in: entrees }) {
    const v = Object.fromEntries((entrees || []).map((x) => [x.piid, x.value]));
    const a = `${siid}.${aiid}`;
    const p = this.props;
    if (a === '6.1') return { code: 0, out: [{ piid: 3, value: 'ali/carte,cle-carte' }] };
    if (a === '6.2') {
      const j = JSON.parse(v[4]);
      if (j.customeClean) for (const [id, s, w, r, m, d] of j.customeClean) this.cleanset[id] = [s, w, r, this.cleanset[id][3], m, d];
      if (j.msr) { const [x, y] = j.msr; if (x === 3 && y === 4) return { code: 0, out: [{ piid: 6, value: 1 }] }; for (const q of this.pieces) if (q[0] === y) { q[0] = x; q[1] = this.pieces.find((z) => z[0] === x)[1]; } }
      if (j.dsrid) { // coupe verticale seulement
        const q = this.pieces.find((z) => z[0] === j.dsrid[4]), k = Math.floor((j.dsrid[0] - X0) / PAS) - q[2];
        if (k < 6 || q[4] - k < 6) return { code: 0, out: [{ piid: 6, value: 6 }] };
        this.pieces.push([5, 9, q[2] + k + 1, q[3], q[4] - k - 1, q[5]]); q[4] = k; this.cleanset[5] = [...this.cleanset[q[0]]];
      }
      if (j.cleanOrder) for (const id of Object.keys(this.cleanset)) this.cleanset[id][3] = j.cleanOrder.indexOf(Number(id)) + 1;
      if (j.cw != null) this.nouvelle = false;
      if (j.vw) this.vw = j.vw;
      if (j.nsr) for (const [id, x] of Object.entries(j.nsr)) if (x.name) this.noms[id] = Buffer.from(x.name, 'base64').toString();
    }
    if (a === '4.1' && v[1] === 21) { p['4.7'] = 5; p['2.1'] = 11; p['3.2'] = 2; this.nouvelle = true; return { code: 0, out: [] }; }
    if (a === '4.1' || (a === '2.1' && !p['4.7'])) { p['4.7'] = v[1] === 18 ? 3 : v[1] === 19 ? 2 : 1; p['2.1'] = 12; p['3.2'] = 2; p['3.1'] = 96; p['4.2'] = 7; p['4.3'] = 9; p['4.63'] = 22; } else if (a === '2.1') p['2.1'] = 12;
    if (a === '2.2') p['2.1'] = 3;
    if (a === '4.2') { p['4.7'] = 0; p['2.1'] = 2; }
    if (a === '3.1') { p['4.7'] = 0; p['2.1'] = 5; p['3.2'] = 5; }
    return { code: 0, out: [] };
  }

  // Le ménage en cours s'arrête et entre dans l'historique.
  finir(fini = 1, t = Date.now()) { this.menages.unshift([Math.floor(t / 1000), 7, 9, fini]); Object.assign(this.props, { 4.7: 0, 2.1: 13, 3.2: 3 }); }

  // Réponse { statut, json | texte }.
  repondre(chemin, corps, entetes = {}) {
    if (chemin === '/dreame-auth/oauth/token') {
      const q = new URLSearchParams(corps);
      this.connexions++;
      const bon = q.get('grant_type') === 'password'
        ? q.get('username') === this.email && q.get('password') === crypto.createHash('md5').update(`${this.mdp}RAylYC%fmSKp7%Tq`).digest('hex')
        : q.get('refresh_token') === this.renouvellement;
      if (!bon) return { statut: 400, json: { error: 'limit_attempts_unauthorized', error_description: 'user password not match' } };
      this.n++; this.acces = `a${this.n}`; this.renouvellement = `r${this.n}`;
      return { statut: 200, json: { access_token: this.acces, refresh_token: this.renouvellement, expires_in: 7200, uid: 'U1', region: 'eu' } };
    }
    if (chemin.startsWith('/fichier/')) {
      if (chemin.endsWith('carte')) return { statut: 200, texte: chiffrer(this.carteBrute(), 'cle-carte') };
      return { statut: 200, texte: JSON.stringify({ mapstr: [{ map: encoder(this.carteBrute()), angle: 0, name: 'Rez-de-chaussée' }], curr_id: 7 }) };
    }
    if (entetes.auth !== `bearer ${this.acces}`) return { statut: 401, json: { code: 401 } };
    const b = JSON.parse(corps);
    const ok = (data) => ({ statut: 200, json: { code: 0, data } });
    if (chemin.endsWith('/device/listV2')) return ok({ page: { records: [{ did: 555, model: 'dreame.vacuum.r2338a', customName: 'Robot', ver: '4.3.9_1400', online: true, bindDomain: '10000.mt.eu.iot.dreame.tech:19973', masterUid: 'U1' }] } });
    if (chemin.endsWith('/iotstatus/props')) return ok(b.keys.split(',').filter((k) => k in this.props).map((key) => ({ key, value: String(this.props[key]) })));
    if (chemin.endsWith('/iotstatus/history')) return ok({ list: this.menages.map(([t, min, m2, fini]) => ({ history: JSON.stringify([{ piid: 8, value: t }, { piid: 2, value: min }, { piid: 3, value: m2 }, { piid: 13, value: fini }]) })) });
    if (chemin.endsWith('/getDownloadUrl')) return ok(`https://fichiers.test/fichier/${b.filename.replace('ali/', '')}`);
    if (chemin === '/dreame-iot-com-10000/device/sendCommand') {
      const { method, params } = b.data;
      this.appels.push([method, params]);
      const nom = method === 'action' ? `${params.siid}.${params.aiid}` : method === 'set_properties' ? `ecrire ${params.map((x) => `${x.siid}.${x.piid}`)}` : 'lire';
      if (this.muet.has(nom)) return { statut: 200, json: { code: 80001, msg: 'device offline' } };
      if (method === 'get_properties') return ok({ result: params.map(({ siid, piid }) => (`${siid}.${piid}` in this.props ? { siid, piid, code: 0, value: this.props[`${siid}.${piid}`] } : { siid, piid, code: -4001 })) });
      if (method === 'set_properties') {
        for (const { siid, piid, value } of params) {
          const k = `${siid}.${piid}`;
          if (k === '4.50') { const s = JSON.parse(value); this.props[k] = JSON.stringify(JSON.parse(this.props[k]).map((x) => (x.k === s.k ? s : x))); } else this.props[k] = value;
        }
        return ok({ result: params.map(({ siid, piid }) => ({ siid, piid, code: 0 })) });
      }
      return ok({ result: this.action(params) });
    }
    return { statut: 404, json: { code: 404 } };
  }

  // Remplace fetch dans les tests.
  get fetch() {
    return async (url, o = {}) => {
      const r = this.repondre(new URL(url).pathname, o.body, { auth: o.headers?.['dreame-auth'] });
      return { ok: r.statut < 400, status: r.statut, json: async () => { if (r.texte) throw new Error('pas du JSON'); return r.json; }, text: async () => r.texte ?? JSON.stringify(r.json) };
    };
  }

  actions() { return this.appels.filter(([m]) => m !== 'get_properties').map(([m, p]) => (m === 'action' ? [`${p.siid}.${p.aiid}`, p.in] : ['ecrire', Object.fromEntries(p.map((x) => [`${x.siid}.${x.piid}`, x.value]))])); }
}
module.exports = { FauxNuage, encoder, image, L, H };
