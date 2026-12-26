# LOKET – desková hra v1.0

Ostrá hratelná verze deskové hry LOKET pro 2–4 hráče online přes odkaz.
Žádná editace, žádný vlastní backend – statické soubory, hráči se propojí přes PeerJS.

## Obsah složky

- `index.html` – stránka hry
- `styles.css` – historický vzhled (pergamen, hnědá/zlatá, serif)
- `game.js` – herní logika
- `data/board-data.json` – data desky (políčka, trasy, pravidla)
- `assets/loket-board-clean.jpg` – podkladová mapa

## Nahrání na server

Nahraj celou složku `game_v1.0` na libovolný statický hosting
(klasický webhosting přes FTP, GitHub Pages, Netlify, vlastní server…)
a otevři `index.html` v prohlížeči. Není potřeba žádná databáze,
žádné API ani build – hra běží v prohlížečích hráčů; správcův prohlížeč
musí zůstat otevřený.

Poznámka: hra načítá `data/board-data.json` přes `fetch`, takže musí
běžet přes webový server (http/https). Přímo otevřený soubor
(`file://`) v některých prohlížečích data nenačte. Pro lokální zkoušku
stačí ve složce spustit např. `python3 -m http.server 8000`
a otevřít `http://localhost:8000`.

## Jak se hraje

1. Správce zadá jméno, vytvoří online hru a pošle spoluhráčům odkaz.
   Spoluhráči odkaz otevřou, zadají jméno a připojí se; správce pak hru zahájí.
2. První hod každého hráče určí trasu: 1–2 zelená, 3–4 červená, 5–6 oranžová.
3. Hráči se střídají v hodech kostkou a postupují po trase k cíli
   na náměstí v Lokti (#90).
4. Na křižovatkách rozhoduje hod na směr, políčka s hvězdičkou ★
   mají pravidla a nástrahy.
5. Do cíle se musíš trefit přesně – přehozené kroky se odrazí zpět.
