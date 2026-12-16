// Lägenhetskartan: klientlogik utan ramverk.
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICONS = {
  light: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z"/></svg>',
  outlet: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v4"/></svg>',
  tv: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  mute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4V9ZM17 9l4 6M21 9l-4 6"/></svg>',
  playpause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6l8 6-8 6V6ZM15 6v12M20 6v12"/></svg>',
};
const TYPE_NAME = { light: 'Lampa', outlet: 'Uttag', tv: 'TV' };
const COLOR_PRESETS = [
  [0, 1], [25, 1], [48, 0.9], [120, 0.75], [180, 0.7], [225, 1], [275, 0.8], [320, 0.7],
];

const state = {
  devices: new Map(),
  layout: {},
  floorplan: null,
  customFloorplan: false,
  status: [],
  mock: false,
  editing: false,
  sheetId: null,
  connected: true,
  busy: new Set(),
};
const markerEls = new Map();
const poolEls = new Map();
let sliderActiveUntil = 0;

// ---------- Hjälpfunktioner ----------
async function api(path, opts = {}) {
  const init = { ...opts, headers: { ...(opts.headers || {}) } };
  if (opts.json !== undefined) {
    init.body = JSON.stringify(opts.json);
    init.headers['Content-Type'] = 'application/json';
    init.method ||= 'POST';
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fel ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

function throttle(fn, ms) {
  let last = 0, timer = null, pending = null;
  return (...args) => {
    pending = args;
    const wait = last + ms - Date.now();
    if (wait <= 0) { last = Date.now(); fn(...pending); pending = null; }
    else if (!timer) {
      timer = setTimeout(() => { timer = null; last = Date.now(); if (pending) fn(...pending); pending = null; }, wait);
    }
  };
}

// Ungefärlig färg för en färgtemperatur i Kelvin.
function kelvinToRgb(k) {
  const t = k / 100;
  let r, g, b;
  if (t <= 66) { r = 255; g = 99.47 * Math.log(t) - 161.12; b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04; }
  else { r = 329.7 * Math.pow(t - 60, -0.1332); g = 288.12 * Math.pow(t - 60, -0.0755); b = 255; }
  const c = (v) => Math.round(Math.min(255, Math.max(0, v)));
  return `rgb(${c(r)} ${c(g)} ${c(b)})`;
}

function lightColor(d) {
  const s = d.state || {};
  if (d.type === 'tv') return '#6aa8ff';
  if (d.type === 'outlet') return '#ffb547';
  if (s.colorMode === 'color' && s.hue != null) return `hsl(${s.hue} ${Math.round((s.saturation ?? 1) * 100)}% 62%)`;
  return kelvinToRgb(s.colorTemp || 2700);
}

const isSwitchable = (d) => d.type === 'light' || d.type === 'outlet';
const placed = (id) => !!state.layout[id];
const devices = () => [...state.devices.values()].sort((a, b) => a.name.localeCompare(b.name, 'sv'));

function describe(d) {
  if (!d.reachable) return 'Går inte att nå';
  if (d.type === 'tv') return d.state.on ? (d.state.app ? `På · ${d.state.app}` : 'På') : 'Av';
  if (!d.state.on) return 'Av';
  return d.type === 'light' && d.state.brightness != null ? `På · ${d.state.brightness} %` : 'På';
}

// ---------- Åtgärder ----------
async function doAction(id, action, optimistic) {
  const d = state.devices.get(id);
  if (!d) return;
  const prev = structuredClone(d.state);
  if (optimistic) { Object.assign(d.state, optimistic); renderDevice(id); }
  const busyTimer = setTimeout(() => { state.busy.add(id); renderDevice(id); }, 300);
  try {
    const { device } = await api(`/api/devices/${encodeURIComponent(id)}/action`, { json: action });
    if (device) state.devices.set(id, device);
  } catch (e) {
    d.state = prev;
    toast(`${d.name}: ${e.message}`);
  } finally {
    clearTimeout(busyTimer);
    state.busy.delete(id);
    renderDevice(id);
    renderSummary();
  }
}

async function groupPower(ids, on) {
  if (!ids.length) return;
  const prev = new Map(ids.map((id) => [id, structuredClone(state.devices.get(id).state)]));
  for (const id of ids) { state.devices.get(id).state.on = on; renderDevice(id); }
  renderSummary();
  try {
    const { errors } = await api('/api/group-action', { json: { ids, action: { type: 'power', value: on } } });
    if (errors?.length) toast(errors.join(' · '));
  } catch (e) {
    for (const [id, s] of prev) { state.devices.get(id).state = s; renderDevice(id); }
    renderSummary();
    toast(e.message);
  }
}

function primaryAction(d) {
  if (isSwitchable(d)) {
    if (!d.reachable) return toast(`${d.name} går inte att nå just nu`);
    doAction(d.id, { type: 'toggle' }, { on: !d.state.on });
  } else {
    openSheet(d.id);
  }
}

// ---------- Rendering ----------
function render() {
  document.body.classList.toggle('editing', state.editing);
  document.body.classList.toggle('no-plan', !state.floorplan);
  document.body.classList.toggle('dark-plan', localStorage.getItem('darkPlan') !== '0');
  $('#darkPlan').checked = localStorage.getItem('darkPlan') !== '0';
  $('#mockBadge').hidden = !state.mock;
  $('#resetPlan').hidden = !state.customFloorplan;
  $('#map').hidden = !state.floorplan;
  $('#empty').hidden = !!state.floorplan;
  $('#editor').hidden = !state.editing;
  $('#editToggle').setAttribute('aria-pressed', String(state.editing));
  const plan = $('#plan');
  if (state.floorplan && plan.getAttribute('src') !== state.floorplan) plan.src = state.floorplan;

  renderMarkers();
  renderSummary();
  renderRooms();
  renderTray();
  renderBanners();
  renderEditorList();
  if (state.sheetId) renderSheet();
  fitPlan();
}

function renderMarkers() {
  const layer = $('#markers'), pools = $('#pools');
  for (const [id, el] of markerEls) {
    if (!placed(id) || !state.devices.has(id)) { el.remove(); markerEls.delete(id); poolEls.get(id)?.remove(); poolEls.delete(id); }
  }
  for (const d of state.devices.values()) {
    if (!placed(d.id)) continue;
    if (!markerEls.has(d.id)) {
      const el = createMarker(d.id);
      layer.append(el);
      markerEls.set(d.id, el);
      const pool = document.createElement('div');
      pool.className = 'pool';
      pools.append(pool);
      poolEls.set(d.id, pool);
    }
    renderDevice(d.id);
  }
}

function renderDevice(id) {
  const d = state.devices.get(id);
  const el = markerEls.get(id);
  if (d && el) {
    const pos = state.layout[id];
    const on = !!d.state.on;
    const color = lightColor(d);
    el.className = `marker ${d.type}${on ? ' on' : ''}${d.reachable ? '' : ' unreachable'}${state.busy.has(id) ? ' busy' : ''}`;
    el.style.left = `${pos.x}%`;
    el.style.top = `${pos.y}%`;
    el.style.setProperty('--c', color);
    $('.bulb', el).innerHTML = ICONS[d.type] || ICONS.light;
    $('.label', el).textContent = d.name;
    el.setAttribute('aria-label', `${d.name}, ${describe(d)}`);
    el.title = `${d.name}: ${describe(d)}`;

    const pool = poolEls.get(id);
    if (pool) {
      pool.style.left = `${pos.x}%`;
      pool.style.top = `${pos.y}%`;
      pool.style.setProperty('--c', color);
      const lvl = d.type === 'light' ? (d.state.brightness ?? 100) / 100 : 0.5;
      pool.style.setProperty('--o', (0.25 + 0.6 * lvl).toFixed(2));
      pool.style.width = d.type === 'tv' ? '18%' : '';
      pool.classList.toggle('on', on && d.type !== 'outlet');
    }
  }
  if (id === state.sheetId) renderSheet();
}

function renderSummary() {
  const lights = devices().filter((d) => d.type === 'light');
  const on = lights.filter((d) => d.state.on).length;
  const tv = devices().find((d) => d.type === 'tv');
  let text = !lights.length ? '' : on ? `${on} av ${lights.length} lampor tända` : 'Alla lampor släckta';
  if (tv?.state.on) text += `${text ? ' · ' : ''}${tv.name} på${tv.state.app ? `: ${tv.state.app}` : ''}`;
  $('#summary').textContent = text;
  $('#allOff').disabled = !devices().some((d) => isSwitchable(d) && d.state.on);
  renderRooms();
}

function renderRooms() {
  const nav = $('#rooms');
  const rooms = new Map();
  for (const d of devices()) {
    if (!isSwitchable(d) || !d.room || !d.reachable) continue;
    if (!rooms.has(d.room)) rooms.set(d.room, []);
    rooms.get(d.room).push(d);
  }
  if (rooms.size < 2 || state.editing) { nav.innerHTML = ''; return; }
  nav.innerHTML = [...rooms].sort(([a], [b]) => a.localeCompare(b, 'sv')).map(([room, list]) => {
    const lit = list.some((d) => d.state.on);
    return `<button class="chip${lit ? ' lit' : ''}" type="button" data-room="${esc(room)}" aria-pressed="${lit}"
      title="${lit ? 'Släck' : 'Tänd'} ${esc(room)}"><span class="dot"></span>${esc(room)}</button>`;
  }).join('');
  for (const btn of $$('.chip', nav)) {
    btn.onclick = () => {
      const list = rooms.get(btn.dataset.room);
      const anyOn = list.some((d) => d.state.on);
      groupPower(list.filter((d) => d.state.on === anyOn).map((d) => d.id), !anyOn);
    };
  }
}

function renderTray() {
  const tray = $('#tray');
  const unplaced = devices().filter((d) => !placed(d.id));
  tray.hidden = state.editing || !state.floorplan || !unplaced.length;
  if (tray.hidden) return;
  tray.innerHTML = `<span>${unplaced.length === 1 ? '1 enhet är' : `${unplaced.length} enheter är`} inte utplacerade på kartan.</span>
    <button class="chip" type="button" id="trayEdit">Placera ut</button>`;
  $('#trayEdit').onclick = () => setEditing(true);
}

function renderBanners() {
  const msgs = [];
  if (!state.connected) msgs.push('Tappade kontakten med servern. Ansluter igen …');
  for (const s of state.status) if (!s.ok && s.error) msgs.push(`${s.name}: ${s.error}. Försöker igen …`);
  if (state.connected && !state.status.length && !state.mock) msgs.push('Inga enheter är inställda. Kör "npm run setup" i terminalen och starta om.');
  $('#banners').innerHTML = msgs.map((m) => `<div class="banner">${esc(m)}</div>`).join('');
}

function fitPlan() {
  const extra = ['#rooms', '#banners', '#tray', '#hint']
    .reduce((sum, s) => sum + ($(s).hidden ? 0 : $(s).offsetHeight), 0) + 28;
  document.documentElement.style.setProperty('--chrome-extra', `${extra}px`);
}

// ---------- Markörer: tryck, håll inne, dra ----------
function createMarker(id) {
  const el = document.createElement('button');
  el.type = 'button';
  el.dataset.id = id;
  el.innerHTML = `<span class="bulb"></span><span class="label"></span>
    <span class="remove" role="button" aria-label="Ta bort från kartan" title="Ta bort från kartan">${ICONS.x}</span>`;

  let start = null, timer = null, longPressed = false;

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.remove')) return;
    el.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY, moved: false };
    longPressed = false;
    if (state.editing) {
      el.classList.add('dragging');
    } else {
      timer = setTimeout(() => {
        longPressed = true;
        navigator.vibrate?.(15);
        openSheet(id);
      }, 450);
    }
  });

  el.addEventListener('pointermove', (e) => {
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) {
      start.moved = true;
      clearTimeout(timer);
    }
    if (state.editing && start.moved) {
      state.layout[id] = pointToPercent(e.clientX, e.clientY);
      renderDevice(id);
    }
  });

  const end = (e, cancelled) => {
    if (!start) return;
    clearTimeout(timer);
    el.classList.remove('dragging');
    const s = start;
    start = null;
    if (state.editing) {
      if (s.moved) saveLayout();
      return;
    }
    if (!cancelled && !s.moved && !longPressed) primaryAction(state.devices.get(id));
  };
  el.addEventListener('pointerup', (e) => end(e, false));
  el.addEventListener('pointercancel', (e) => end(e, true));

  // Tangentbord: Enter/mellanslag = huvudåtgärd, Shift+F10/menytangenten = panel.
  el.addEventListener('click', (e) => {
    if (e.detail === 0 && !state.editing) primaryAction(state.devices.get(id));
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!state.editing) openSheet(id);
  });
  $('.remove', el).addEventListener('click', (e) => {
    e.stopPropagation();
    delete state.layout[id];
    saveLayout();
    render();
  });
  return el;
}

function pointToPercent(clientX, clientY) {
  const r = $('#plan').getBoundingClientRect();
  const clamp = (v) => Math.min(100, Math.max(0, v));
  return {
    x: +clamp(((clientX - r.left) / r.width) * 100).toFixed(2),
    y: +clamp(((clientY - r.top) / r.height) * 100).toFixed(2),
  };
}

function overPlan(clientX, clientY) {
  if (!state.floorplan) return false;
  const r = $('#plan').getBoundingClientRect();
  return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
}

async function saveLayout() {
  try {
    await api('/api/layout', { method: 'PUT', json: { layout: state.layout } });
  } catch (e) {
    toast(`Kunde inte spara: ${e.message}`);
  }
}

// ---------- Redigeringsläge ----------
function setEditing(on) {
  state.editing = on;
  if (on) closeSheet();
  render();
}

function renderEditorList() {
  if (!state.editing) return;
  const ul = $('#deviceList');
  ul.innerHTML = devices().map((d) => `
    <li class="device-item${placed(d.id) ? ' placed' : ''}" data-id="${esc(d.id)}">
      <span class="ico" style="touch-action:none">${ICONS[d.type] || ICONS.light}</span>
      <span class="meta"><b>${esc(d.name)}</b><span>${placed(d.id) ? 'På kartan' : 'Inte utplacerad'}${d.room ? ` · ${esc(d.room)}` : ''}</span></span>
      ${placed(d.id) ? '<button class="unplace" type="button">Ta bort</button>' : ''}
    </li>`).join('') || '<li class="muted small">Inga enheter hittades.</li>';

  for (const li of $$('.device-item', ul)) {
    const id = li.dataset.id;
    $('.unplace', li)?.addEventListener('click', (e) => {
      e.stopPropagation();
      delete state.layout[id];
      saveLayout();
      render();
    });
    li.addEventListener('pointerdown', (e) => startListDrag(e, id));
  }
}

function startListDrag(e, id) {
  if (e.button !== 0 || e.target.closest('.unplace')) return;
  const d = state.devices.get(id);
  const startX = e.clientX, startY = e.clientY;
  let ghost = null;
  const move = (ev) => {
    if (!ghost && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
      ghost = document.createElement('div');
      ghost.className = 'ghost';
      ghost.innerHTML = ICONS[d.type] || ICONS.light;
      document.body.append(ghost);
    }
    if (ghost) { ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; }
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    if (ghost) {
      ghost.remove();
      if (overPlan(ev.clientX, ev.clientY)) {
        state.layout[id] = pointToPercent(ev.clientX, ev.clientY);
        saveLayout();
        render();
      }
    } else if (!placed(id) && state.floorplan) {
      // Tryck: lägg i mitten, sedan kan man dra den rätt på kartan.
      state.layout[id] = { x: 50, y: 50 };
      saveLayout();
      render();
    }
  };
  const cancel = () => { ghost?.remove(); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
}

async function uploadPlan(file) {
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) return toast('Bilden är för stor (max 20 MB).');
  const fd = new FormData();
  fd.append('image', file);
  const first = !state.floorplan;
  try {
    const { url } = await api('/api/floorplan', { method: 'POST', body: fd });
    state.floorplan = url;
    state.customFloorplan = true;
    if (first) state.editing = true;
    render();
  } catch (e) {
    toast(e.message);
  }
}

// ---------- Kontrollpanel ----------
function openSheet(id) {
  state.sheetId = id;
  $('#sheet').hidden = false;
  $('#scrim').hidden = false;
  $('#sheetBody').innerHTML = '';
  renderSheet(true);
  $('#sheetClose').focus({ preventScroll: true });
}

function closeSheet() {
  const id = state.sheetId;
  state.sheetId = null;
  $('#sheet').hidden = true;
  $('#scrim').hidden = true;
  if (id) markerEls.get(id)?.focus({ preventScroll: true });
}

function renderSheet(rebuild = false) {
  const d = state.devices.get(state.sheetId);
  if (!d) return closeSheet();
  $('#sheetTitle').textContent = d.name;
  $('#sheetSub').textContent = [d.room, TYPE_NAME[d.type], d.reachable ? null : 'går inte att nå'].filter(Boolean).join(' · ');
  const body = $('#sheetBody');
  if (rebuild || body.dataset.id !== d.id) {
    body.dataset.id = d.id;
    body.innerHTML = d.type === 'tv' ? tvTemplate(d) : lightTemplate(d);
    d.type === 'tv' ? bindTv(d.id) : bindLight(d.id);
  }
  d.type === 'tv' ? updateTv(d) : updateLight(d);
}

function lightTemplate(d) {
  const c = d.capabilities || {};
  const [lo, hi] = c.colorTempRange || [2202, 4000];
  return `
    <div class="power-row">
      <span id="powerLabel"></span>
      <label class="switch"><input type="checkbox" id="powerSwitch" role="switch" aria-label="På/av"><span></span></label>
    </div>
    ${c.brightness ? `
    <div class="control">
      <div class="control-head"><label for="bright">Ljusstyrka</label><output id="brightOut"></output></div>
      <input type="range" id="bright" class="range-brightness" min="1" max="100" step="1">
    </div>` : ''}
    ${c.colorTemp ? `
    <div class="control">
      <div class="control-head"><label for="temp">Färgtemperatur</label><output id="tempOut"></output></div>
      <input type="range" id="temp" class="range-temp" min="${lo}" max="${hi}" step="10">
      <div class="range-labels"><span>Varm</span><span>Kall</span></div>
    </div>` : ''}
    ${c.color ? `
    <div class="control">
      <div class="control-head"><span>Färg</span></div>
      <div class="swatches">${COLOR_PRESETS.map(([h, s]) =>
        `<button class="swatch" type="button" data-h="${h}" data-s="${s}" style="--c:hsl(${h} ${s * 100}% 60%)" aria-label="Färg ${h}°"></button>`).join('')}
      </div>
    </div>` : ''}`;
}

function bindLight(id) {
  $('#powerSwitch').addEventListener('change', (e) => doAction(id, { type: 'power', value: e.target.checked }, { on: e.target.checked }));

  const bright = $('#bright');
  if (bright) {
    const send = throttle((v) => doAction(id, { type: 'brightness', value: v }, { on: true, brightness: v }), 250);
    bright.addEventListener('input', () => {
      sliderActiveUntil = Date.now() + 1500;
      $('#brightOut').textContent = `${bright.value} %`;
      send(Number(bright.value));
    });
  }
  const temp = $('#temp');
  if (temp) {
    const send = throttle((v) => doAction(id, { type: 'colorTemp', value: v }, { colorMode: 'temperature', colorTemp: v }), 250);
    temp.addEventListener('input', () => {
      sliderActiveUntil = Date.now() + 1500;
      $('#tempOut').textContent = `${temp.value} K`;
      send(Number(temp.value));
    });
  }
  for (const sw of $$('.swatch')) {
    sw.addEventListener('click', () => {
      const value = { hue: Number(sw.dataset.h), saturation: Number(sw.dataset.s) };
      doAction(id, { type: 'color', value }, { colorMode: 'color', ...value });
    });
  }
}

function updateLight(d) {
  const s = d.state;
  const sw = $('#powerSwitch');
  if (!sw) return;
  sw.checked = !!s.on;
  sw.disabled = !d.reachable;
  $('#powerLabel').textContent = s.on ? 'På' : 'Av';
  const sliding = Date.now() < sliderActiveUntil;
  const bright = $('#bright');
  if (bright) {
    bright.disabled = !d.reachable;
    bright.style.setProperty('--c', lightColor(d));
    if (!sliding) { bright.value = s.brightness ?? 100; $('#brightOut').textContent = `${bright.value} %`; }
  }
  const temp = $('#temp');
  if (temp) {
    temp.disabled = !d.reachable;
    if (!sliding && s.colorTemp) { temp.value = s.colorTemp; $('#tempOut').textContent = `${s.colorTemp} K`; }
    if (!s.colorTemp) $('#tempOut').textContent = s.colorMode === 'color' ? 'Färgläge' : '';
  }
  for (const sw2 of $$('.swatch')) {
    sw2.disabled = !d.reachable;
    sw2.setAttribute('aria-pressed', String(s.colorMode === 'color' && Number(sw2.dataset.h) === s.hue));
  }
}

const k = (key, label, extra = '') => `<button class="rbtn" type="button" data-key="${key}" aria-label="${label}" ${extra}>`;
function tvTemplate(d) {
  return `
    <button class="rbtn power-btn" type="button" id="tvPower"></button>
    <div class="now-on" id="tvNow" aria-live="polite">
      <span class="now-on-label">Nu på TV:n</span>
      <strong id="tvNowApp"></strong>
    </div>
    <div class="remote" id="remote">
      <div class="dpad">
        <span></span>${k('KEY_UP', 'Upp')}▲</button><span></span>
        ${k('KEY_LEFT', 'Vänster')}◀</button>${k('KEY_ENTER', 'OK', 'class="rbtn ok"')}OK</button>${k('KEY_RIGHT', 'Höger')}▶</button>
        <span></span>${k('KEY_DOWN', 'Ner')}▼</button><span></span>
      </div>
      <div class="remote-row">
        ${k('KEY_RETURN', 'Tillbaka')}↩ Tillbaka</button>
        ${k('KEY_HOME', 'Hem')}⌂ Hem</button>
        ${k('KEY_SOURCE', 'Källa')}Källa</button>
      </div>
      <div class="remote-row">
        <div class="rocker">${k('KEY_VOLUP', 'Volym upp')}＋</button><small>Volym</small>${k('KEY_VOLDOWN', 'Volym ner')}−</button></div>
        <div class="rocker" style="align-self:center">${k('KEY_MUTE', 'Ljud av')}${ICONS.mute}</button><small>Ljud av</small>${k('KEY_PLAY', 'Spela/paus')}${ICONS.playpause}</button></div>
        <div class="rocker">${k('KEY_CHUP', 'Kanal upp')}＋</button><small>Kanal</small>${k('KEY_CHDOWN', 'Kanal ner')}−</button></div>
      </div>
      ${d.apps?.length ? `
      <div class="control">
        <div class="control-head"><span>Appar</span></div>
        <div class="apps">${d.apps.map((a) => `<button class="rbtn" type="button" data-app="${esc(a)}">${esc(a)}</button>`).join('')}</div>
      </div>` : ''}
    </div>`;
}

function bindTv(id) {
  $('#tvPower').addEventListener('click', () => {
    const d = state.devices.get(id);
    doAction(id, { type: 'power', value: !d.state.on }, { on: !d.state.on });
  });
  for (const b of $$('#remote [data-key]')) {
    b.addEventListener('click', () => doAction(id, { type: 'key', value: b.dataset.key }));
  }
  for (const b of $$('#remote [data-app]')) {
    b.addEventListener('click', () => doAction(id, { type: 'app', value: b.dataset.app }));
  }
}

function updateTv(d) {
  const p = $('#tvPower');
  if (!p) return;
  const on = !!d.state.on;
  p.className = `rbtn power-btn ${on ? 'on' : 'off'}`;
  p.textContent = on ? 'Stäng av TV:n' : 'Slå på TV:n';
  p.disabled = !on && d.capabilities?.wake === false;
  if (p.disabled) p.textContent = 'Kan inte slås på (MAC-adress saknas)';
  $('#remote').classList.toggle('off', !on);

  const app = on ? d.state.app : null;
  $('#tvNow').classList.toggle('known', !!app);
  $('#tvNowApp').textContent = !on ? 'TV:n är avstängd'
    : app || 'TV-kanal, HDMI eller annan app';
  for (const b of $$('#remote [data-app]')) b.setAttribute('aria-pressed', String(b.dataset.app === app));
}

const TV_KEYS = { ArrowUp: 'KEY_UP', ArrowDown: 'KEY_DOWN', ArrowLeft: 'KEY_LEFT', ArrowRight: 'KEY_RIGHT', Enter: 'KEY_ENTER', Backspace: 'KEY_RETURN' };

// ---------- Live-uppdateringar ----------
function connectEvents() {
  const es = new EventSource('/api/events');
  let downTimer;
  es.addEventListener('open', async () => {
    clearTimeout(downTimer);
    if (!state.connected) { state.connected = true; await load(); }
  });
  es.addEventListener('error', () => {
    clearTimeout(downTimer);
    downTimer = setTimeout(() => { state.connected = false; renderBanners(); fitPlan(); }, 3000);
  });
  es.addEventListener('device', (e) => {
    const d = JSON.parse(e.data);
    const isNew = !state.devices.has(d.id);
    state.devices.set(d.id, d);
    if (isNew) render(); else { renderDevice(d.id); renderSummary(); }
  });
  es.addEventListener('layout', (e) => {
    if (state.editing) return; // vår egen ändring
    state.layout = JSON.parse(e.data);
    render();
  });
  es.addEventListener('floorplan', (e) => {
    const fp = JSON.parse(e.data);
    state.floorplan = fp.url;
    state.customFloorplan = fp.custom;
    render();
  });
  es.addEventListener('status', (e) => {
    state.status = JSON.parse(e.data);
    renderBanners();
    fitPlan();
  });
}

async function load() {
  try {
    const s = await api('/api/state');
    state.devices = new Map(s.devices.map((d) => [d.id, d]));
    state.layout = s.layout || {};
    state.floorplan = s.floorplan;
    state.customFloorplan = s.customFloorplan;
    state.status = s.status || [];
    state.mock = s.mock;
    render();
  } catch (e) {
    toast(`Kunde inte läsa in: ${e.message}`);
  }
}

// ---------- Start ----------
$('#editToggle').addEventListener('click', () => setEditing(!state.editing));
$('#editDone').addEventListener('click', () => setEditing(false));
$('#allOff').addEventListener('click', () => groupPower(devices().filter((d) => isSwitchable(d) && d.state.on && d.reachable).map((d) => d.id), false));
$('#sheetClose').addEventListener('click', closeSheet);
$('#scrim').addEventListener('click', closeSheet);
$('#darkPlan').addEventListener('change', (e) => { localStorage.setItem('darkPlan', e.target.checked ? '1' : '0'); render(); });
for (const input of $$('.planInput')) input.addEventListener('change', (e) => { uploadPlan(e.target.files[0]); e.target.value = ''; });
$('#plan').addEventListener('load', fitPlan);
$('#resetPlan').addEventListener('click', async () => {
  if (!confirm('Ta bort den uppladdade bilden och använda lägenhetens planlösning igen?')) return;
  try {
    const { url } = await api('/api/floorplan', { method: 'DELETE' });
    state.floorplan = url;
    state.customFloorplan = false;
    render();
  } catch (e) { toast(e.message); }
});
window.addEventListener('resize', fitPlan);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (state.sheetId) closeSheet(); else if (state.editing) setEditing(false); return; }
  const d = state.sheetId && state.devices.get(state.sheetId);
  const nativeEnter = (e.key === 'Enter' || e.key === ' ') && e.target.closest('button');
  if (d?.type === 'tv' && d.state.on && TV_KEYS[e.key] && !nativeEnter && !e.target.closest('input')) {
    e.preventDefault();
    doAction(d.id, { type: 'key', value: TV_KEYS[e.key] });
  }
});

await load();
connectEvents();
