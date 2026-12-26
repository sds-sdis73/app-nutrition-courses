// Faux services Electrolux et LG, pour essayer la fonction electromenager sans réseau ni appareil (données inventées).
// Mêmes adresses et formats que les bibliothèques officielles electrolux-group-developer-sdk et thinqconnect.
const jwt = (s) => `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + s })).toString('base64url')}.y`;
const rep = (status, corps) => ({ ok: status < 400, status, json: async () => corps });

class FauxElectrolux {
  constructor() {
    this.cle = 'cle-essai'; this.renouvellement = 'r0'; this.acces = null; this.n = 0; this.commandes = []; this.muet = false; this.connexion = 'connected';
    this.appareils = [{ applianceId: 'ASP1', applianceName: 'Aspirateur', applianceType: 'PUREi9' }, { applianceId: '944_1', applianceName: 'Four cuisine', applianceType: 'OV' }];
    this.four = { applianceState: 'RUNNING', program: 'TRUE_FAN', timeToEnd: 1500, runningTime: 900, targetTemperatureC: 180, displayTemperatureC: 172, doorState: 'CLOSED', remoteControl: 'NOT_SAFETY_RELEVANT_ENABLED', alerts: [] };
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
      if (c.endsWith('/info')) return rep(200, { applianceInfo: { model: 'EOB8S39H' }, capabilities: {} });
      if (c.endsWith('/state')) return rep(200, { applianceId: '944_1', connectionState: this.connexion, status: 'enabled', properties: { reported: this.four } });
      if (c.endsWith('/command') && o.method === 'PUT') {
        this.commandes.push([c, corps]);
        if (this.muet) throw new Error('délai dépassé');
        if (corps.executeCommand === 'STOPRESET') this.four = { ...this.four, applianceState: 'OFF', timeToEnd: 0 };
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
      timer: { remainHour: 1, remainMinute: 10, totalHour: 2, totalMinute: 0, relativeHourToStart: 0, relativeMinuteToStart: 0 }, dishWashingCourse: { currentDishWashingCourse: 'ECO' },
    };
    this.fetch = async (url, o = {}) => {
      const c = url.replace(/^https:\/\/[^/]+\//, '');
      const h = o.headers;
      if (!h['x-api-key'] || h['x-country'] !== 'FR' || h['x-message-id'].length !== 22 || !h['x-client-id']) return rep(400, { error: { code: '1216', message: 'header' } });
      if (h.Authorization !== `Bearer ${this.jeton}`) return rep(401, { error: { code: '1103', message: 'token' } });
      if (this.erreur) return rep(400, { error: { code: this.erreur, message: 'x' } });
      if (c === 'devices') return rep(200, { response: [{ deviceId: 'F1', deviceInfo: { deviceType: 'DEVICE_REFRIGERATOR' } }, { deviceId: 'LV1', deviceInfo: { deviceType: 'DEVICE_DISH_WASHER', modelName: 'DF455', alias: 'Lave-vaisselle' } }] });
      if (c === 'devices/LV1/profile') return rep(200, { response: { property: { operation: { dishWasherOperationMode: { type: 'enum', mode: ['w'], value: { w: ['START', 'STOP', 'WAKE_UP'] } } } } } });
      if (c === 'devices/LV1/state') return rep(200, { response: this.lv });
      if (c === 'devices/LV1/control' && o.method === 'POST' && h['x-conditional-control'] === 'true') {
        const nom = JSON.parse(o.body).operation.dishWasherOperationMode;
        this.commandes.push(nom);
        this.lv = { ...this.lv, runState: { currentState: nom === 'START' ? 'RUNNING' : 'INITIAL' } };
        return rep(200, { response: {} });
      }
      return rep(404, { error: { code: '1205' } });
    };
  }
}
module.exports = { FauxElectrolux, FauxThinQ };
