// Interaktiv parkoppling: `npm run setup`
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { loadConfig, saveConfig } from './config.js';
import { fetchTvInfo, connectTv, requestInstalledApps } from './adapters/samsung.js';

const rl = readline.createInterface({ input, output });
const ask = async (q, def = '') => {
  const a = (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim();
  return a || def;
};
const yes = async (q, def = true) => {
  const a = (await ask(`${q} (${def ? 'J/n' : 'j/N'})`)).toLowerCase();
  return a ? a.startsWith('j') || a.startsWith('y') : def;
};

const cfg = loadConfig();
console.log('\n=== Lägenhetskartan: inställningar ===\n');

// ---------- IKEA Dirigera ----------
if (await yes(cfg.dirigera?.token ? 'IKEA Dirigera är redan parkopplad. Parkoppla igen?' : 'Ställa in IKEA Dirigera-hubben?', !cfg.dirigera?.token)) {
  const { createDirigeraClient } = await import('dirigera');
  const ip = await ask('Hubbens IP-adress (lämna tomt för att söka automatiskt)', cfg.dirigera?.ip || '');
  try {
    console.log(ip ? `Ansluter till ${ip} …` : 'Söker efter hubben på nätverket …');
    const client = await createDirigeraClient({ gatewayIP: ip || undefined });
    console.log('\n👉 Tryck på knappen under Dirigera-hubben nu (du har 60 sekunder).\n');
    const token = await client.authenticate({ verbose: false });
    const authed = await createDirigeraClient({ gatewayIP: ip || undefined, accessToken: token });
    const lights = await authed.lights.list();
    cfg.dirigera = { ip: ip || null, token };
    saveConfig(cfg);
    console.log(`✓ Klart! Hittade ${lights.length} lampor:`);
    for (const l of lights) console.log(`   • ${l.attributes.customName || l.attributes.model}${l.room ? ` (${l.room.name})` : ''}`);
  } catch (e) {
    console.error(`✗ Det gick inte att parkoppla hubben: ${e.message}`);
    console.error('  Kontrollera att datorn är på samma nätverk som hubben, och prova att ange IP-adressen (finns i routern).');
  }
  console.log('');
}

// ---------- Samsung-TV ----------
if (await yes(cfg.tv?.ip ? 'Samsung-TV:n är redan inställd. Ställa in igen?' : 'Ställa in Samsung-TV:n?', !cfg.tv?.ip)) {
  console.log('Slå på TV:n först. IP-adressen hittar du på TV:n under Inställningar → Allmänt → Nätverk → Nätverksstatus → IP-inställningar.');
  const ip = await ask('TV:ns IP-adress', cfg.tv?.ip || '');
  if (ip) {
    let info = null;
    try {
      info = await fetchTvInfo(ip);
      console.log(`✓ Hittade ${info.device?.name || info.name || 'TV'} (${info.device?.modelName || 'okänd modell'})`);
    } catch (e) {
      console.warn(`⚠ Fick inget svar från ${ip}:8001 (${e.message}). Är TV:n påslagen?`);
    }
    const mac = await ask('TV:ns MAC-adress (för att kunna slå på den)', cfg.tv?.mac || info?.device?.wifiMac || '');
    const name = await ask('Namn på kartan', cfg.tv?.name || 'TV');
    const tv = { ...(cfg.tv || {}), ip, mac: mac || null, name };

    try {
      console.log('\n👉 Om en ruta visas på TV:n: välj "Tillåt".\n');
      const { ws, token } = await connectTv(ip, tv.token, 45000);
      if (token) tv.token = token;
      try {
        const apps = await requestInstalledApps(ws);
        if (apps.length) {
          tv.apps = apps.sort((a, b) => a.name.localeCompare(b.name, 'sv'));
          console.log(`✓ Hittade ${apps.length} appar: ${apps.map((a) => a.name).join(', ')}`);
        }
      } catch {
        console.log('  (Kunde inte hämta applistan. Standardappar används.)');
      }
      ws.close();
      console.log('✓ TV:n är ansluten.');
    } catch (e) {
      console.error(`✗ ${e.message}`);
      console.error('  Inställningarna sparas ändå. Appen försöker ansluta igen när den startar.');
    }
    cfg.tv = tv;
    saveConfig(cfg);
  }
  console.log('');
}

rl.close();
console.log('Starta kartan med:  npm start\n');
process.exit(0);
