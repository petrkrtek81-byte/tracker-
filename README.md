# DealRadar CZ — Zero-Server PWA Hlídač bazarových nabídek

Kompletní, ihned nasaditelná webová aplikace (**PWA**) navržená pro **100% bezplatný provoz na GitHubu** bez vlastního serveru nebo placeného hostingu:
- **Frontend (PWA)**: statická aplikace ve složce [`docs/`](./docs) hostovaná přes **GitHub Pages** (funguje i offline, instalovatelná na mobil Android / iOS).
- **Backend (Skener na cronu)**: Node.js 22 (ESM, **nulové externí npm závislosti**, běh pod 30 s) spouštěný přes [`.github/workflows/scan.yml`](./.github/workflows/scan.yml) každých 30 minut i ručně tlačítkem (`workflow_dispatch`). Výsledky automaticky zapisuje do [`docs/data/deals.json`](./docs/data/deals.json) a [`docs/data/status.json`](./docs/data/status.json).

---

## Co aplikace umí (3 režimy analýzy)

1. **Levné PC / Hardware (`pc_flip`)** — zdroje `bazos`, `ebay`, `facebook`
   - Automatický přepočet cen z eBay (`EUR` / `USD` / `GBP` + doprava) do Kč dle denního kurzu ČNB.
   - Rozpoznání **CPU, GPU, RAM, SSD/HDD, základní desky, zdroje a skříně**.
   - Výpočet přibližného **stáří PC** podle roku uvedení CPU a GPU na trh.
   - Srovnání **odhadované prodejní ceny v celku** vs. **součtu bazarových cen jednotlivých dílů** + jasné doporučení (**Prodat v celku** / **Rozprodat na díly** / **Nevýhodné**) a čistý zisk po odečtení poplatků.
2. **Cross Motorky (`moto_cross`)** — zdroje **POUZE** `bazos`, `facebook` *(eBay je natvrdo zakázán)*
   - Prioritně **KTM** (`SX`, `SX-F`, `EXC`, `EXC-F`) a podobné značky (`Husqvarna`, `GasGas`, `Honda CRF`, `Yamaha YZ/YZF`).
   - Přísný filtr vyřazuje náhradní díly, samostatné výfuky, plasty, helmy, boty, oblečení, pitbiky, čínské dětské stroje, skútry i silniční motorky (vč. KTM Duke/RC/Adventure).
   - Extrahuje značku, model, kubaturu (ccm), ročník a motohodiny (`mth`) a porovná cenu s českým tržním průměrem.
3. **Obecné hledání (`general`)** — volitelná kombinace `bazos`, `ebay`, `facebook`
   - Libovolná klíčová slova, vylučovací slova, cenový strop a cílová cena.

---

## Návod krok za krokem: Nasazení zdarma na GitHubu

### Krok 1 — Vytvoř repozitář a nahraj soubory
Vytvoř nový repozitář na GitHubu (veřejný repozitář má GitHub Pages i GitHub Actions neomezeně zdarma; u privátního máš 2 000 minut Actions měsíčně zdarma) a nahraj obsah tohoto projektu do větve `main`.

### Krok 2 — Zapni GitHub Pages (`/docs`)
1. Otevři na GitHubu svůj repozitář a klikni na **Settings** → v levém menu **Pages**.
2. V sekci **Build and deployment** nastav:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` a složka **`/docs`**
3. Klikni **Save**. Během ~1 minuty se nahoře zobrazí adresa tvé PWA (např. `https://tvuj-ucet.github.io/deal-radar-cz/`).

### Krok 3 — Povol zápis pro GitHub Actions
Aby cron skener mohl ukládat nalezené inzeráty zpět do `docs/data/`:
1. Otevři **Settings** → **Actions** → **General**.
2. Sjeď dolů do sekce **Workflow permissions**.
3. Vyber **Read and write permissions** a klikni **Save**.
*(V souboru `.github/workflows/scan.yml` je navíc přímo nastaveno `permissions: contents: write`.)*

### Krok 4 — Vlož GitHub Secrets (klíče a notifikace)
Otevři **Settings** → **Secrets and variables** → **Actions** → klikni na **New repository secret** a vlož podle potřeby:

| Název Secretu | Povinnost | K čemu slouží |
|---|---|---|
| `NTFY_TOPIC` | Doporučeno | Unikátní název tvého kanálu na [ntfy.sh](https://ntfy.sh) (např. `dealradar-karel-9482`) pro bezplatné push notifikace na mobil bez registrace. |
| `GEMINI_API_KEY` | Volitelné | API klíč z [Google AI Studio](https://aistudio.google.com/) pro chytré dočítání komponent, fotek a zimních/jarních cen přes Gemini. Bez klíče funguje offline katalog. |
| `OPENAI_API_KEY` | Volitelné | Alternativa ke Gemini (použije se, pokud není nastaven `GEMINI_API_KEY`). |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Volitelné | Záloha nálezů a historie běhů do Supabase PostgreSQL každých 10 min. |
| `SUPABASE_ACCESS_TOKEN` | Volitelné | Jednorázově umožní workflow `deploy-supabase.yml` nasadit Edge Functions `gemini-analyze` a `fetch-listing`, takže Gemini v PWA poběží na všech zařízeních bez zadávání klíče. |
| `EBAY_CLIENT_ID` | Volitelné | Client ID z [eBay Developers](https://developer.ebay.com/) pro oficiální eBay Browse API (`EBAY_DE`). |
| `EBAY_CLIENT_SECRET` | Volitelné | Client Secret pro eBay Browse API OAuth2. |
| `APIFY_TOKEN` | Volitelné | Token z [Apify](https://apify.com/) pro automatické stahování Facebook Marketplace. **Když chybí, skript nespadne** — Facebook jen přeskočí a v PWA vygeneruje přímé předvyplněné vyhledávací odkazy. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Volitelné | Alternativní notifikace přes Telegram bota. |
| `DISCORD_WEBHOOK_URL` | Volitelné | Alternativní notifikace na Discord kanál. |

### Krok 5 — Spusť první sken ručně
1. Přejdi do záložky **Actions** v repozitáři.
2. Vlevo klikni na **Scan Deals**.
3. Klikni na **Run workflow** → **Run workflow**.
4. Za cca 15–30 sekund doběhne sken, uloží reálné nabídky do `docs/data/deals.json` a automaticky se objeví v PWA. Od této chvíle běží automaticky každých 30 minut.

### Krok 6 — Instalace PWA na mobil & Push notifikace
- **Android (Chrome)**: Otevři svou GitHub Pages URL v Chrome → menu `⋮` → **Přidat na plochu / Nainstalovat aplikaci**.
- **iPhone (Safari)**: Otevři URL v Safari → ikona **Sdílet** (čtvereček se šipkou) → **Přidat na plochu**.
- **Push notifikace zdarma přes ntfy.sh**:
  1. Stáhni do mobilu aplikaci **ntfy** (Google Play / App Store).
  2. Klikni `+` (Subscribe to topic) a zadej přesně stejný název, jaký jsi uložil do secretu `NTFY_TOPIC`.
  3. Jakmile skener najde výhodnou nabídku nad limitem skóre, okamžitě pípne na mobilu s odkazem na inzerát.

---

## Úprava hlídacích psů (`config/watchlists.json`)

Hlídací psy můžeš upravit třemi způsoby:
1. Ručně úpravou [`config/watchlists.json`](./config/watchlists.json) a spuštěním `npm run sync-config` (při běhu Actions se synchronizuje automaticky).
2. Přímo v PWA na záložce **Hlídací psi** → **Stáhnout watchlists.json** a nahráním souboru do repozitáře.
3. Přímo z PWA jedním kliknutím přes **GitHub API**: na záložce **Hlídací psi** zadej `owner/repo` a svůj GitHub Personal Access Token (s právem `Contents: Read & Write`), který zůstává uložený **pouze v `localStorage` tvého prohlížeče**. Tlačítko **Uložit watchlists.json na GitHub** zapíše změnu přímo do `config/watchlists.json` i `docs/data/watchlists.json` v jednom commitu.

---

## Struktura projektu

```text
├── .github/workflows/
│   ├── scan.yml              # Cron každých 30 min + ruční spuštění
│   └── test.yml              # Automatické testy při push/PR
├── config/
│   └── watchlists.json       # Výchozí pravidla pro všechny 3 režimy
├── docs/                     # Kořen GitHub Pages (PWA)
│   ├── .nojekyll
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── sw.js                 # Service Worker (offline + instalace)
│   ├── manifest.json
│   ├── icons/                # PNG (192/512/Apple) + SVG ikona
│   ├── shared/               # Sdílený katalog cen & evaluátor (Node i browser offline)
│   └── data/                 # Výstupy skeneru (deals.json, status.json, watchlists.json)
├── scanner/
│   ├── run.js                # Hlavní spouštěč skeneru
│   ├── config.js             # Validátor a synchronizace watchlists
│   ├── exchangeRates.js      # Kurzovní lístek ČNB + offline fallback
│   ├── adapters/             # bazos.js, ebay.js, facebook.js
│   ├── ai/llmAnalyzer.js     # Volitelný Gemini / OpenAI analyzátor
│   └── notify/notifier.js    # ntfy.sh, Telegram, Discord
└── tests/                    # Unit & integrační testy přes node --test
```

---

## Lokální testování (Node.js 22+)

Nevyžaduje `npm install` (žádné externí závislosti):

```bash
# Spuštění všech jednotkových a integračních testů
npm test

# Lokální testovací běh skeneru bez odesílání notifikací
npm run scan:dry

# Synchronizace config/watchlists.json -> docs/data/watchlists.json
npm run sync-config
```
