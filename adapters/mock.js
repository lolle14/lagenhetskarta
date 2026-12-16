// Låtsasenheter för att testa kartan utan riktig hubb och TV: `npm run mock`.
import { EventEmitter } from 'node:events';
import { DEFAULT_APPS, ALLOWED_KEYS } from './samsung.js';

const lightCaps = (color) => ({ brightness: true, colorTemp: true, color, colorTempRange: [2202, 4000] });

export class MockAdapter extends EventEmitter {
  constructor() {
    super();
    this.devices = new Map([
      ['mock:taklampa', { id: 'mock:taklampa', type: 'light', name: 'Taklampa', room: 'Vardagsrum', reachable: true,
        state: { on: true, brightness: 80, colorMode: 'temperature', colorTemp: 2700, hue: null, saturation: null }, capabilities: lightCaps(false) }],
      ['mock:golvlampa', { id: 'mock:golvlampa', type: 'light', name: 'Golvlampa', room: 'Vardagsrum', reachable: true,
        state: { on: false, brightness: 50, colorMode: 'color', colorTemp: null, hue: 30, saturation: 0.8 }, capabilities: lightCaps(true) }],
      ['mock:sovrum', { id: 'mock:sovrum', type: 'light', name: 'Sänglampa', room: 'Sovrum', reachable: true,
        state: { on: true, brightness: 30, colorMode: 'temperature', colorTemp: 2202, hue: null, saturation: null }, capabilities: lightCaps(false) }],
      ['mock:kok', { id: 'mock:kok', type: 'light', name: 'Köksspotlights', room: 'Kök', reachable: true,
        state: { on: false, brightness: 100, colorMode: 'temperature', colorTemp: 4000, hue: null, saturation: null }, capabilities: lightCaps(false) }],
      ['mock:hall', { id: 'mock:hall', type: 'light', name: 'Hallampa', room: 'Hall', reachable: false,
        state: { on: false, brightness: 60, colorMode: 'temperature', colorTemp: 3000, hue: null, saturation: null }, capabilities: lightCaps(false) }],
      ['mock:tv', { id: 'mock:tv', type: 'tv', name: 'TV', room: 'Vardagsrum', reachable: true,
        state: { on: false, app: null }, capabilities: { power: true, keys: true, apps: true, wake: true },
        apps: [...DEFAULT_APPS.map((a) => a.name), 'SVT Play'] }],
    ]);
    this.log = []; // senaste åtgärder, för tester
  }

  async start() {}
  stop() {}

  list() { return [...this.devices.values()].map((d) => structuredClone(d)); }

  update(id, patch) {
    const d = this.devices.get(id);
    Object.assign(d.state, patch);
    this.emit('change', structuredClone(d));
    return structuredClone(d);
  }

  /** Simulerar att någon ändrar en lampa utanför appen (t.ex. med en IKEA-fjärrkontroll). */
  simulateExternal(id) {
    const d = this.devices.get(id) || [...this.devices.values()].find((x) => x.type === 'light' && x.reachable);
    return this.update(d.id, { on: !d.state.on });
  }

  async action(id, action) {
    const d = this.devices.get(id);
    if (!d) throw new Error('Okänd enhet');
    if (!d.reachable) throw new Error(`${d.name} går inte att nå`);
    this.log.push({ id, action });
    await new Promise((r) => setTimeout(r, 80)); // lite nätverkskänsla
    switch (action.type) {
      case 'toggle': return this.update(id, d.type === 'tv' ? { on: !d.state.on, app: null } : { on: !d.state.on });
      case 'power': return this.update(id, d.type === 'tv' ? { on: !!action.value, app: null } : { on: !!action.value });
      case 'brightness': return this.update(id, { on: true, brightness: Math.round(Math.min(100, Math.max(1, action.value))) });
      case 'colorTemp': return this.update(id, { colorMode: 'temperature', colorTemp: Number(action.value) });
      case 'color': return this.update(id, { colorMode: 'color', hue: action.value.hue, saturation: action.value.saturation });
      case 'key':
        if (!ALLOWED_KEYS.has(action.value)) throw new Error('Otillåten tangent');
        if (!d.state.on) throw new Error('TV:n är avstängd');
        if (action.value === 'KEY_HOME' || action.value === 'KEY_SOURCE') return this.update(id, { app: null });
        return structuredClone(d);
      case 'app':
        if (!d.state.on) throw new Error('TV:n är avstängd');
        return this.update(id, { app: action.value });
      default: throw new Error(`Okänd åtgärd: ${action.type}`);
    }
  }
}
