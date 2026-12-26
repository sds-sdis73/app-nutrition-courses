// Faux services Electrolux et LG, pour essayer la fonction electromenager sans réseau ni appareil (données inventées).
// Mêmes adresses et formats que les bibliothèques officielles electrolux-group-developer-sdk et thinqconnect.
const jwt = (s) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + s })).toString('base64url')}.y`;
const rep = (status, corps) => ({ ok: status < 400, status, json: async () => corps });

// Extrait fidèle d'un four Electrolux réel, tel que l'API le décrit (bornes par mode, pyrolyse interdite à distance).
const mode = (t, d, o = {}) => ({ hideExecuteCommand: { access: 'readwrite', default: 0, disabled: true }, targetDuration: { access: 'readwrite', disabled: false, min: d[0], max: d[1], step: d[2], ...(d[3] ? { default: d[3] } : {}) }, targetTemperatureC: { access: 'readwrite', type: 'temperature', disabled: false, min: t[0], max: t[1], step: t[2], default: t[3] }, ...o });
const CAPACITES = {
  applianceState: { access: 'read', type: 'string' },
  cavityLight: { access: 'readwrite', type: 'boolean', values: { OFF: {}, ON: {} } },
  soundVolume: { access: 'readwrite', type: 'number', values: { 1: {}, 2: {}, 3: {} } },
  networkInterface: { startUpCommand: { access: 'write', type: 'string', values: { UNINSTALL: {} } } },
  executeCommand: { access: 'write', type: 'string', values: { START: {}, STOPRESET: {} } },
  targetTemperatureC: { access: 'readwrite', type: 'temperature' },
  program: { access: 'readwrite', type: 'string', values: {
    TRUE_FAN: mode([80, 300, 5, 150], [0, 86340, 60], { startTime: { access: 'readwrite', disabled: false, min: 0, max: 86340, step: 60 }, targetFoodProbeTemperatureC: { access: 'readwrite', disabled: false, min: 30, max: 99, step: 1, default: 60 } }),
    GRILL: mode([80, 300, 5, 230], [0, 86340, 60]),
    ASSIST_PIZZA_EXPERT_REHEAT: mode([320, 340, 5, 340], [150, 180, 1]),
    PYRO_CLEAN_NORMAL: { hideExecuteCommand: { access: 'readwrite', default: 1, disabled: true } },
    CACHE: { disabled: true },
  } },
};

class FauxElectrolux {
  constructor() {
    this.cle = 'cle-essai'; this.renouvellement = 'r0'; this.acces = null; this.n = 0; this.commandes = []; this.muet = false; this.connexion = 'connected'; this.capacites = CAPACITES; this.sourd = null; this.departImmediat = false;
    this.appareils = [{ applianceId: 'ASP1', applianceName: 'Aspirateur', applianceType: 'PUREi9' }, { applianceId: '944_1', applianceName: 'Four cuisine', applianceType: 'OV' }];
    this.four = { applianceState: 'RUNNING', program: 'TRUE_FAN', timeToEnd: 1500, runningTime: 900, targetTemperatureC: 180, targetDuration: 2400, startTime: -1, cavityLight: false, soundVolume: 2, displayTemperatureC: 172, doorState: 'CLOSED', remoteControl: 'ENABLED', alerts: [] };
    this.fetch = async (url, o = {}) => {
      const c = url.replace(/^.*\/api\/v1\//, ''), corps = o.body ? JSON.parse(o.body) : null;
      if (c === 'token/refresh') {
        if (corps.refreshToken !== this.renouvellement) return rep(401, { error: 'invalid' });
        this.renouvellement = `r${++this.n}`; this.acces = jwt(3600);
        return rep(200, { accessToken: this.acces, refreshToken: this.renouvellement });
      }
      if (o.headers['x-api-key'] !== this.cle) return rep(403, {});
      if (o.headers.Authorization !== `Bearer ${this.acces}`) return rep(401, {});
      if (c === 'appliances') return rep(200, this.appareils);
      if (c.endsWith('/info')) return rep(200, { applianceInfo: { model: 'EOB8S39H' }, capabilities: this.capacites });
      if (c.endsWith('/state')) return rep(200, { applianceId: '944_1', connectionState: this.connexion, status: 'enabled', properties: { reported: this.four } });
      if (c.endsWith('/command') && o.method === 'PUT') {
        this.commandes.push([c, corps]);
        if (this.muet) throw new Error('délai dépassé');
        const [champ, v] = Object.entries(corps)[0];
        if (champ === this.sourd) return rep(200, {}); // accepté, mais sans effet
        const f = { ...this.four };
        if (champ === 'program') { const p = this.capacites.program.values[v]; Object.assign(f, { program: v, targetTemperatureC: p.targetTemperatureC?.default, targetDuration: 0 }); if (f.applianceState === 'OFF') f.applianceState = 'READY_TO_START'; } else if (champ !== 'executeCommand') f[champ] = v;
        else if (v === 'STOPRESET') Object.assign(f, { applianceState: 'OFF', timeToEnd: 0, startTime: -1 });
        else if (v === 'START') { const plusTard = f.startTime > 0 && !this.departImmediat; Object.assign(f, { applianceState: plusTard ? 'DELAYED_START' : 'RUNNING', timeToEnd: f.targetDuration || -1, runningTime: 1 }); }
        this.four = f;
        return rep(200, {});
      }
      return rep(404, {});
    };
  }
}

class FauxThinQ {
  constructor() {
    this.jeton = 'pat-essai'; this.commandes = []; this.erreur = null;
    this.lv = {
      runState: { currentState: 'RUNNING' }, doorStatus: { doorState: 'CLOSE' }, remoteControlEnable: { remoteControlEnabled: true }, dishWashingStatus: { rinseRefill: false },
      timer: { remainHour: 1, remainMinute: 10, totalHour: 2, totalMinute: 0, relativeHourToStart: 0, relativeMinuteToStart: 0 }, dishWashingCourse: { currentDishWashingCourse: 'ECO' }, preference: { rinseLevel: 'LEVEL_0', mCReminder: true },
    };
    this.fetch = async (url, o = {}) => {
      const c = url.replace(/^https:\/\/[^/]+\//, '');
      const h = o.headers;
      if (!h['x-api-key'] || h['x-country'] !== 'FR' || h['x-message-id'].length !== 22 || !h['x-client-id']) return rep(400, { error: { code: '1216', message: 'header' } });
      if (h.Authorization !== `Bearer ${this.jeton}`) return rep(401, { error: { code: '1103', message: 'token' } });
      if (this.erreur) return rep(400, { error: { code: this.erreur, message: 'x' } });
      if (c === 'devices') return rep(200, { response: [{ deviceId: 'F1', deviceInfo: { deviceType: 'DEVICE_REFRIGERATOR' } }, { deviceId: 'LV1', deviceInfo: { deviceType: 'DEVICE_DISH_WASHER', modelName: 'DF455', alias: 'Lave-vaisselle' } }] });
      if (c === 'devices/LV1/profile') return rep(200, { response: { property: { operation: { dishWasherOperationMode: { type: 'enum', mode: ['w'], value: { w: ['START', 'STOP', 'WAKE_UP', 'POWER_OFF'] } } },
        timer: { relativeHourToStart: { type: 'range', mode: ['r', 'w'], value: { w: { min: 1, max: 12, step: 1 } } }, remainHour: { type: 'range', mode: ['r'], value: { r: { min: 0, max: 9 } } } },
        dishWashingCourse: { currentDishWashingCourse: { type: 'enum', mode: ['r'], value: { r: ['ECO', 'AUTO'] } } },
        preference: { rinseLevel: { type: 'enum', mode: ['r', 'w'], value: { w: ['LEVEL_0', 'LEVEL_1'] } }, mCReminder: { type: 'boolean', mode: ['r', 'w'], value: { w: [false, true] } } } } } });
      if (c === 'devices/LV1/state') return rep(200, { response: this.lv });
      if (c === 'devices/LV1/control' && o.method === 'POST' && h['x-conditional-control'] === 'true') {
        const corps = JSON.parse(o.body), nom = corps.operation?.dishWasherOperationMode;
        this.commandes.push(nom || corps);
        const etat = nom ? { START: 'RUNNING', POWER_OFF: 'POWER_OFF' }[nom] || 'INITIAL' : corps.timer ? 'RESERVED' : null;
        this.lv = { ...this.lv, ...(etat ? { runState: { currentState: etat } } : {}), ...(corps.timer ? { timer: { ...this.lv.timer, ...corps.timer } } : {}), ...(corps.preference ? { preference: { ...this.lv.preference, ...corps.preference } } : {}) };
        return rep(200, { response: {} });
      }
      return rep(404, { error: { code: '1205' } });
    };
  }
}
module.exports = { FauxElectrolux, FauxThinQ };
