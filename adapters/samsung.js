// Samsung Tizen-TV (2016 och senare) via det lokala WebSocket-API:t på port 8002.
// Påslag sker med Wake-on-LAN, eftersom TV:n inte lyssnar på WebSocket när den är avstängd.
import { EventEmitter } from 'node:events';
import dgram from 'node:dgram';
import WebSocket from 'ws';

const APP_NAME = 'Lagenhetskarta';

// Tangenter som webbgränssnittet får skicka.
export const ALLOWED_KEYS = new Set([
  'KEY_POWER', 'KEY_VOLUP', 'KEY_VOLDOWN', 'KEY_MUTE', 'KEY_CHUP', 'KEY_CHDOWN',
  'KEY_UP', 'KEY_DOWN', 'KEY_LEFT', 'KEY_RIGHT', 'KEY_ENTER', 'KEY_RETURN',
  'KEY_HOME', 'KEY_SOURCE', 'KEY_PLAY', 'KEY_PAUSE', 'KEY_MENU', 'KEY_GUIDE',
  'KEY_EXIT', 'KEY_HDMI', 'KEY_REWIND', 'KEY_FF',
]);

// Används om installerade appar inte har hämtats från TV:n med `npm run setup`.
// ID:n gäller TV-apparater från 2020 och senare (Netflix och Prime Video har andra ID:n på äldre).
export const DEFAULT_APPS = [
  { name: 'Netflix', appId: '3201907018807', type: 2 },
  { name: 'YouTube', appId: '111299001912', type: 2 },
  { name: 'Disney+', appId: '3201901017640', type: 2 },
  { name: 'Prime Video', appId: '3201910019365', type: 2 },
  { name: 'Spotify', appId: '3201606009684', type: 2 },
  { name: 'Apple TV', appId: '3201807016597', type: 2 },
];

function wsUrl(ip, token) {
  const name = Buffer.from(APP_NAME).toString('base64');
  return `wss://${ip}:8002/api/v2/channels/samsung.remote.control?name=${name}` +
    (token ? `&token=${encodeURIComponent(token)}` : '');
}

/** Skickar ett Wake-on-LAN-paket till MAC-adressen (broadcast på port 9). */
export function wakeOnLan(mac, broadcast = '255.255.255.255') {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error(`Ogiltig MAC-adress: ${mac}`);
  const macBuf = Buffer.from(hex, 'hex');
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) macBuf.copy(packet, 6 + i * 6);
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', (e) => { sock.close(); reject(e); });
    sock.bind(() => {
      sock.setBroadcast(true);
      let sent = 0;
      const send = () => sock.send(packet, 9, broadcast, (err) => {
        if (err) { sock.close(); return reject(err); }
        if (++sent < 3) setTimeout(send, 100); else { sock.close(); resolve(); }
      });
      send();
    });
  });
}

/** Läser TV:ns info-endpoint. Svarar TV:n inte är den helt avstängd. */
export async function fetchTvInfo(ip) {
  const res = await fetch(`http://${ip}:8001/api/v2/`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Tar reda på vilken av de kända apparna som syns på skärmen just nu.
 * TV:n svarar per app med `visible: true` för den som ligger överst.
 * Ger null om ingen av dem syns (t.ex. TV-kanal, HDMI eller en okänd app).
 */
export async function fetchVisibleApp(ip, apps) {
  const results = await Promise.all(apps.map(async (a) => {
    try {
      const res = await fetch(`http://${ip}:8001/api/v2/applications/${a.appId}`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      const info = await res.json();
      return info.visible ? a.name : null;
    } catch {
      return null;
    }
  }));
  return results.find(Boolean) || null;
}

/**
 * Öppnar en anslutning och väntar på 'ms.channel.connect'. Första gången visas
 * en "Tillåt"-ruta på TV:n, och då kommer en token i svaret.
 */
export function connectTv(ip, token, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(ip, token), { rejectUnauthorized: false });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('TV:n svarade inte i tid (godkände du anslutningen på TV:n?)'));
    }, timeoutMs);
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.event === 'ms.channel.connect') {
        clearTimeout(timer);
        resolve({ ws, token: msg.data?.token || token || null });
      } else if (msg.event === 'ms.channel.unauthorized') {
        clearTimeout(timer);
        ws.terminate();
        reject(new Error('TV:n nekade anslutningen. Tillåt "Lagenhetskarta" under Enhetsanslutningshanteraren på TV:n.'));
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/** Hämtar installerade appar via en öppen anslutning. */
export function requestInstalledApps(ws, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMsg); reject(new Error('Inget svar med applista')); }, timeoutMs);
    const onMsg = (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.event === 'ed.installedApp.get') {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve((msg.data?.data || []).map((a) => ({ name: a.name, appId: a.appId, type: a.app_type })));
      }
    };
    ws.on('message', onMsg);
    ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'ed.installedApp.get', to: 'host' } }));
  });
}

export class SamsungAdapter extends EventEmitter {
  /**
   * @param {{ip:string, mac?:string, token?:string, name?:string, apps?:Array}} cfg
   * @param {(token:string)=>void} onToken anropas om TV:n ger oss en ny token
   */
  constructor(cfg, onToken = () => {}) {
    super();
    this.cfg = cfg;
    this.onToken = onToken;
    this.id = 'samsung:tv';
    this.ws = null;
    this.connecting = null;
    this.state = { on: false, app: null };
    this.reachable = false;
    this.pollTimer = null;
  }

  async start() {
    await this.poll();
    this.pollTimer = setInterval(() => this.poll(), 5000);
  }

  stop() {
    clearInterval(this.pollTimer);
    this.ws?.terminate();
  }

  apps() {
    return this.cfg.apps?.length ? this.cfg.apps : DEFAULT_APPS;
  }

  device() {
    const apps = this.apps();
    return {
      id: this.id,
      type: 'tv',
      name: this.cfg.name || 'TV',
      room: this.cfg.room || null,
      reachable: true, // kan alltid väckas med WoL om MAC finns
      state: { ...this.state },
      capabilities: { power: true, keys: true, apps: true, wake: !!this.cfg.mac },
      apps: apps.map((a) => a.name),
    };
  }

  list() { return [this.device()]; }

  async poll() {
    let on = false;
    try {
      const info = await fetchTvInfo(this.cfg.ip);
      // Nyare TV-apparater svarar även i standby och anger då PowerState.
      const ps = info?.device?.PowerState;
      on = !ps || ps === 'on';
    } catch {
      on = false;
    }
    const app = on ? await fetchVisibleApp(this.cfg.ip, this.apps()) : null;
    this.setState({ on, app });
    if (!on && this.ws) { this.ws.terminate(); this.ws = null; }
  }

  setState(patch) {
    const before = JSON.stringify(this.state);
    Object.assign(this.state, patch);
    if (JSON.stringify(this.state) !== before) this.emit('change', this.device());
  }

  async socket() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return this.ws;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      try {
        const { ws, token } = await connectTv(this.cfg.ip, this.cfg.token, 15000);
        if (token && token !== this.cfg.token) { this.cfg.token = token; this.onToken(token); }
        ws.on('close', () => { if (this.ws === ws) this.ws = null; });
        ws.on('error', () => {});
        this.ws = ws;
        return ws;
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  async send(payload) {
    const ws = await this.socket();
    ws.send(JSON.stringify(payload));
  }

  async sendKey(key) {
    await this.send({
      method: 'ms.remote.control',
      params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
    });
  }

  async action(id, action) {
    if (id !== this.id) throw new Error('Okänd enhet');
    switch (action.type) {
      case 'toggle':
      case 'power': {
        const wantOn = action.type === 'power' ? !!action.value : !this.state.on;
        if (wantOn && !this.state.on) {
          if (!this.cfg.mac) throw new Error('MAC-adress saknas, så TV:n kan inte slås på. Kör npm run setup.');
          await wakeOnLan(this.cfg.mac, this.cfg.broadcast);
          this.setState({ on: true });
          // Kontrollera några gånger att den faktiskt vaknade.
          setTimeout(() => this.poll(), 4000);
          setTimeout(() => this.poll(), 9000);
        } else if (!wantOn && this.state.on) {
          await this.sendKey('KEY_POWER');
          this.setState({ on: false, app: null });
          setTimeout(() => this.poll(), 4000);
        }
        break;
      }
      case 'key': {
        if (!ALLOWED_KEYS.has(action.value)) throw new Error(`Tangenten ${action.value} är inte tillåten`);
        if (!this.state.on) throw new Error('TV:n är avstängd');
        await this.sendKey(action.value);
        // Hem, Tillbaka och Källa kan byta det som visas.
        if (['KEY_HOME', 'KEY_RETURN', 'KEY_SOURCE', 'KEY_EXIT', 'KEY_ENTER'].includes(action.value)) setTimeout(() => this.poll(), 1500);
        break;
      }
      case 'app': {
        if (!this.state.on) throw new Error('TV:n är avstängd');
        const app = this.apps().find((a) => a.name === action.value);
        if (!app) throw new Error(`Okänd app: ${action.value}`);
        await this.send({
          method: 'ms.channel.emit',
          params: {
            event: 'ed.apps.launch',
            to: 'host',
            data: { appId: app.appId, action_type: app.type === 2 ? 'DEEP_LINK' : 'NATIVE_LAUNCH' },
          },
        });
        // Visa den nya appen direkt i stället för att vänta på nästa koll.
        setTimeout(() => this.poll(), 2500);
        break;
      }
      default:
        throw new Error(`Okänd åtgärd för TV: ${action.type}`);
    }
    return this.device();
  }
}
