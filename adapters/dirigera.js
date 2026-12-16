// IKEA Dirigera-hubben via det lokala API:t (biblioteket "dirigera").
import { EventEmitter } from 'node:events';
import { createDirigeraClient } from 'dirigera';

const PREFIX = 'ikea:';

function normalize(dev) {
  const a = dev.attributes || {};
  const can = new Set(dev.capabilities?.canReceive || []);
  const isLight = dev.deviceType === 'light';
  const tMin = a.colorTemperatureMin, tMax = a.colorTemperatureMax;
  return {
    id: PREFIX + dev.id,
    type: isLight ? 'light' : 'outlet',
    name: a.customName || a.model || 'Lampa',
    room: dev.room?.name || null,
    reachable: dev.isReachable !== false,
    state: {
      on: !!a.isOn,
      ...(isLight ? {
        brightness: a.lightLevel ?? 100,
        colorMode: a.colorMode || (can.has('colorHue') ? 'color' : 'temperature'),
        colorTemp: a.colorTemperature ?? null,
        hue: a.colorHue ?? null,
        saturation: a.colorSaturation ?? null,
      } : {}),
    },
    capabilities: {
      brightness: isLight && can.has('lightLevel'),
      colorTemp: isLight && can.has('colorTemperature'),
      color: isLight && can.has('colorHue'),
      // IKEA anger min/max "baklänges" (min = kallast). Sortera för säkerhets skull.
      colorTempRange: tMin && tMax ? [Math.min(tMin, tMax), Math.max(tMin, tMax)] : [2202, 4000],
    },
  };
}

export class DirigeraAdapter extends EventEmitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.client = null;
    this.raw = new Map(); // dirigera-id -> rå enhet
    this.refreshTimer = null;
  }

  async start() {
    this.client = await createDirigeraClient({
      gatewayIP: this.cfg.ip || undefined,
      accessToken: this.cfg.token,
    });
    await this.refresh();
    this.listen();
    // Reserv om händelseströmmen tappas: läs om allt en gång i minuten.
    this.refreshTimer = setInterval(() => this.refresh().catch(() => {}), 60_000);
  }

  stop() {
    clearInterval(this.refreshTimer);
    try { this.client?.stopListeningForUpdates(); } catch {}
  }

  listen() {
    this.client.startListeningForUpdates((ev) => {
      if (ev.type !== 'deviceStateChanged' && ev.type !== 'deviceConfigurationChanged') return;
      const cur = this.raw.get(ev.data?.id);
      if (!cur) return;
      const merged = {
        ...cur,
        ...ev.data,
        attributes: { ...cur.attributes, ...(ev.data.attributes || {}) },
        room: ev.data.room || cur.room,
        capabilities: ev.data.capabilities || cur.capabilities,
      };
      this.raw.set(cur.id, merged);
      this.emit('change', normalize(merged));
    });
  }

  async refresh() {
    const all = await this.client.devices.list();
    const relevant = all.filter((d) => (d.deviceType === 'light' || d.deviceType === 'outlet') && !d.isHidden);
    const prev = new Map([...this.raw].map(([k, v]) => [k, JSON.stringify(normalize(v))]));
    this.raw = new Map(relevant.map((d) => [d.id, d]));
    for (const d of relevant) {
      const n = normalize(d);
      if (prev.get(d.id) !== JSON.stringify(n)) this.emit('change', n);
    }
  }

  list() {
    return [...this.raw.values()].map(normalize);
  }

  patchLocal(rawId, attrs) {
    const cur = this.raw.get(rawId);
    if (!cur) return;
    cur.attributes = { ...cur.attributes, ...attrs };
    this.emit('change', normalize(cur));
  }

  async action(id, action) {
    const rawId = id.slice(PREFIX.length);
    const dev = this.raw.get(rawId);
    if (!dev) throw new Error('Okänd enhet');
    const c = this.client;
    const isLight = dev.deviceType === 'light';
    const api = isLight ? c.lights : c.outlets;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v)));

    switch (action.type) {
      case 'toggle': {
        const isOn = !dev.attributes.isOn;
        await api.setIsOn({ id: rawId, isOn });
        this.patchLocal(rawId, { isOn });
        break;
      }
      case 'power': {
        const isOn = !!action.value;
        await api.setIsOn({ id: rawId, isOn });
        this.patchLocal(rawId, { isOn });
        break;
      }
      case 'brightness': {
        if (!isLight) throw new Error('Enheten kan inte dimras');
        const lightLevel = Math.round(clamp(action.value, 1, 100));
        if (!dev.attributes.isOn) {
          await c.lights.setIsOn({ id: rawId, isOn: true });
        }
        await c.lights.setLightLevel({ id: rawId, lightLevel, transitionTime: 300 });
        this.patchLocal(rawId, { lightLevel, isOn: true });
        break;
      }
      case 'colorTemp': {
        if (!isLight) throw new Error('Enheten saknar färgtemperatur');
        const [lo, hi] = normalize(dev).capabilities.colorTempRange;
        const colorTemperature = Math.round(clamp(action.value, lo, hi));
        await c.lights.setLightTemperature({ id: rawId, colorTemperature, transitionTime: 300 });
        this.patchLocal(rawId, { colorTemperature, colorMode: 'temperature' });
        break;
      }
      case 'color': {
        if (!isLight) throw new Error('Enheten saknar färg');
        const colorHue = clamp(action.value?.hue, 0, 359);
        const colorSaturation = clamp(action.value?.saturation, 0, 1);
        await c.lights.setLightColor({ id: rawId, colorHue, colorSaturation, transitionTime: 300 });
        this.patchLocal(rawId, { colorHue, colorSaturation, colorMode: 'color' });
        break;
      }
      default:
        throw new Error(`Okänd åtgärd: ${action.type}`);
    }
    return normalize(this.raw.get(rawId));
  }
}
