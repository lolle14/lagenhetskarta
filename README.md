# Lägenhetskartan

En interaktiv karta över lägenheten där du tänder, släcker och dimrar IKEA-lamporna och styr Samsung-TV:n. Den körs som en liten webbserver på din dator, och du öppnar den i webbläsaren, även från mobilen på samma Wi-Fi.

## Krav

- **Node.js 20 eller senare** (https://nodejs.org)
- En **IKEA Dirigera**-hubb. Den äldre Trådfri-gatewayen stöds inte.
- En **Samsung-TV** med Tizen (2016 eller senare)
- Datorn, hubben och TV:n på samma nätverk

## Kom igång

```bash
cd lagenhetskarta
npm install
npm run setup     # parkoppla hubben och TV:n (görs en gång)
npm start
```

Öppna adressen som skrivs ut, till exempel `http://localhost:3000`. På mobilen använder du adressen under "Från mobilen". Lägg gärna till den på hemskärmen.

Vill du prova utan riktiga enheter? Kör `npm run mock`.

### Parkoppling (`npm run setup`)

**IKEA Dirigera**
1. Ange hubbens IP-adress, eller lämna tomt så letar den själv.
2. Tryck på knappen under hubben när du blir ombedd (du har 60 sekunder).

**Samsung-TV**
1. Slå på TV:n.
2. Ange TV:ns IP-adress. Du hittar den under *Inställningar → Allmänt → Nätverk → Nätverksstatus → IP-inställningar*.
3. MAC-adressen fylls i automatiskt om TV:n svarar. Den behövs för att kunna slå *på* TV:n.
4. Välj **Tillåt** i rutan som visas på TV:n.
5. Dina installerade appar (till exempel SVT Play) hämtas och visas som snabbknappar.

## Använda kartan

| Gör så här | Det händer |
|---|---|
| Tryck på en lampa | Lampan tänds eller släcks |
| Håll inne eller högerklicka på en lampa | Panel med ljusstyrka, färgtemperatur och färg |
| Tryck på TV:n | Fjärrkontroll: på/av, piltangenter, volym, kanal och appar |
| Rumsknapparna högst upp | Tänder eller släcker ett helt rum (rummen kommer från IKEA-appen) |
| **Släck allt** | Släcker alla lampor |
| **Redigera** | Byt planlösningsbild, dra ut och flytta enheter |

När TV-panelen är öppen styr datorns piltangenter, Enter och Backsteg TV:n.

Kartan uppdateras direkt även när du tänder en lampa med en IKEA-fjärrkontroll eller i IKEA-appen.

## Planlösningen

Lägenhetens planlösning ingår och visas direkt. Den är omritad som vektorbild från mäklarens ritning och ligger i `public/planlosning.svg`. Första gången trycker du på **Placera ut** och drar lamporna och TV:n till rätt ställen.

Vill du använda en annan bild väljer du **Redigera → Byt bild** (PNG, JPG eller WebP, max 20 MB). Med **Återställ** går du tillbaka till den inbyggda planlösningen. Med **Mörk karta** inverteras en vit ritning så att den passar det mörka temat. Stäng av det om din bild redan är mörk eller är ett foto.

## Felsökning

- **TV:n går inte att slå på:** Aktivera *Inställningar → Allmänt → Nätverk → Expertinställningar → Slå på med mobil* (heter ibland *Power On with Mobile* eller *IP-fjärrkontroll*). Kontrollera att MAC-adressen i `data/config.json` stämmer.
- **TV:n nekar anslutningen:** Gå till *Inställningar → Allmänt → Extern enhetshanterare → Enhetsanslutningshanteraren* och tillåt "Lagenhetskarta", eller ta bort den och kör `npm run setup` igen.
- **Hubben hittas inte:** Ange IP-adressen manuellt i setup. Den finns i routerns lista över anslutna enheter.
- **Fasta IP-adresser:** Ge hubben och TV:n fasta IP-adresser (DHCP-reservation) i routern, annars kan adresserna ändras.
- **Mobilen når inte sidan:** Tillåt Node.js i datorns brandvägg och kontrollera att mobilen är på samma Wi-Fi.

## Säkerhet

Kartan har ingen inloggning. Alla på ditt hemnätverk kan styra lamporna och TV:n genom den. **Öppna den inte mot internet** (ingen portvidarebefordran i routern).

Mappen `data/` innehåller nycklarna till hubben och TV:n. Dela den inte med någon.

## Filer

```
server.js            webbserver och API
setup.js             parkoppling
config.js            läser och sparar data/config.json
adapters/dirigera.js IKEA Dirigera (biblioteket "dirigera")
adapters/samsung.js  Samsung-TV (WebSocket på port 8002 och Wake-on-LAN)
adapters/mock.js     låtsasenheter för testläget
public/              webbgränssnittet (HTML, CSS, JS)
data/                dina inställningar och planlösningsbilden (skapas automatiskt)
```

Valfritt: `PORT=8080 npm start` byter port.
