// Lägenhetskartan: en liten webbserver som visar planlösningen och styr enheterna.
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, saveConfig, DATA_DIR, ROOT } from './config.js';
import { MockAdapter } from './adapters/mock.js';

const MOCK = process.argv.includes('--mock') || process.env.MOCK === '1';
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const cfg = loadConfig();
const adapters = []; // { name, adapter, ok, error }

// ---------- Server-Sent Events ----------
const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------- Adaptrar ----------
function register(name, adapter) {
  const entry = { name, adapter, ok: false, error: null };
  adapters.push(entry);
  adapter.on('change', (device) => broadcast('device', device));
  const start = async () => {
    try {
      await adapter.start();
      entry.ok = true;
      entry.error = null;
      console.log(`✓ ${name} ansluten`);
      broadcast('status', statusList());
      for (const d of adapter.list()) broadcast('device', d);
    } catch (e) {
      entry.ok = false;
      entry.error = friendlyError(e);
      console.warn(`✗ ${name}: ${entry.error} (försöker igen om 30 s)`);
      broadcast('status', statusList());
      setTimeout(start, 30_000);
    }
  };
  start();
}

function friendlyError(e) {
  const code = e.code || e.cause?.code;
  if (['EHOSTUNREACH', 'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'ECONNRESET'].includes(code)) {
    return `Får ingen kontakt (${code}). Är enheten påslagen och på samma nätverk?`;
  }
  if (e.response?.statusCode === 401) return 'Åtkomsten nekades. Kör "npm run setup" och parkoppla igen.';
  return e.message;
}

function statusList() {
  return adapters.map(({ name, ok, error }) => ({ name, ok, error }));
}

function allDevices() {
  return adapters.filter((a) => a.ok).flatMap((a) => a.adapter.list());
}

function adapterFor(id) {
  return adapters.find((a) => a.ok && a.adapter.list().some((d) => d.id === id))?.adapter;
}

if (MOCK) {
  register('Testläge', new MockAdapter());
} else {
  if (cfg.dirigera?.token) {
    const { DirigeraAdapter } = await import('./adapters/dirigera.js');
    register('IKEA Dirigera', new DirigeraAdapter(cfg.dirigera));
  }
  if (cfg.tv?.ip) {
    const { SamsungAdapter } = await import('./adapters/samsung.js');
    register('Samsung-TV', new SamsungAdapter(cfg.tv, (token) => {
      const c = loadConfig();
      c.tv = { ...c.tv, token };
      saveConfig(c);
    }));
  }
  if (!adapters.length) {
    console.warn('Inga enheter är konfigurerade. Kör "npm run setup" först, eller "npm run mock" för testläge.');
  }
}

// ---------- HTTP ----------
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(ROOT, 'public')));

// Egen uppladdad bild om det finns, annars lägenhetens planlösning (public/planlosning.svg).
const DEFAULT_FLOORPLAN = '/planlosning.svg';
function floorplanUrl() {
  return cfg.floorplan ? `/floorplan?v=${cfg.floorplanVersion}` : DEFAULT_FLOORPLAN;
}

app.get('/api/state', (req, res) => {
  res.json({
    devices: allDevices(),
    layout: cfg.layout,
    floorplan: floorplanUrl(),
    customFloorplan: !!cfg.floorplan,
    status: statusList(),
    mock: MOCK,
  });
});

app.post('/api/devices/:id/action', async (req, res) => {
  const { id } = req.params;
  const adapter = adapterFor(id);
  if (!adapter) return res.status(404).json({ error: 'Enheten hittades inte' });
  try {
    const device = await adapter.action(id, req.body || {});
    res.json({ device });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Samma åtgärd på flera enheter, t.ex. "Släck allt" eller ett helt rum.
app.post('/api/group-action', async (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || !action) return res.status(400).json({ error: 'ids och action krävs' });
  const results = await Promise.allSettled(ids.map(async (id) => {
    const adapter = adapterFor(id);
    if (!adapter) throw new Error(`${id} hittades inte`);
    return adapter.action(id, action);
  }));
  const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message);
  res.status(errors.length === ids.length && ids.length ? 400 : 200).json({ errors });
});

app.put('/api/layout', (req, res) => {
  const input = req.body?.layout;
  if (!input || typeof input !== 'object') return res.status(400).json({ error: 'layout saknas' });
  const layout = {};
  for (const [id, pos] of Object.entries(input)) {
    const x = Number(pos?.x), y = Number(pos?.y);
    if (typeof id === 'string' && id.length < 200 && Number.isFinite(x) && Number.isFinite(y)) {
      layout[id] = { x: Math.min(100, Math.max(0, x)), y: Math.min(100, Math.max(0, y)) };
    }
  }
  cfg.layout = layout;
  saveConfig(cfg);
  broadcast('layout', layout);
  res.json({ layout });
});

const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, !!IMAGE_TYPES[file.mimetype]),
});

app.post('/api/floorplan', upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Ladda upp en bild (PNG, JPG, WebP eller GIF).' });
  const name = `floorplan.${IMAGE_TYPES[req.file.mimetype]}`;
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (f.startsWith('floorplan.') && f !== name) fs.rmSync(path.join(DATA_DIR, f), { force: true });
  }
  fs.writeFileSync(path.join(DATA_DIR, name), req.file.buffer);
  cfg.floorplan = name;
  cfg.floorplanVersion = Date.now();
  saveConfig(cfg);
  broadcast('floorplan', { url: floorplanUrl(), custom: true });
  res.json({ url: floorplanUrl(), custom: true });
});

app.delete('/api/floorplan', (req, res) => {
  if (cfg.floorplan) fs.rmSync(path.join(DATA_DIR, cfg.floorplan), { force: true });
  cfg.floorplan = null;
  saveConfig(cfg);
  broadcast('floorplan', { url: floorplanUrl(), custom: false });
  res.json({ url: floorplanUrl(), custom: false });
});

app.get('/floorplan', (req, res) => {
  if (!cfg.floorplan) return res.status(404).end();
  res.sendFile(path.join(DATA_DIR, cfg.floorplan), { maxAge: '1y' });
});

app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
});

if (MOCK) {
  app.post('/api/mock/external', (req, res) => {
    const mock = adapters[0].adapter;
    res.json({ device: mock.simulateExternal(req.body?.id) });
  });
  app.get('/api/mock/log', (req, res) => res.json(adapters[0].adapter.log));
}

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Serverfel' });
});

app.listen(PORT, HOST, () => {
  console.log(`\nLägenhetskartan körs${MOCK ? ' i TESTLÄGE' : ''}:`);
  console.log(`  På den här datorn:  http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Från mobilen:       http://${a.address}:${PORT}`);
    }
  }
  console.log('');
});
