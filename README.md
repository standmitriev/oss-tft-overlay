# oss-tft-overlay

Ad-free Teamfight Tactics overlay for Windows. It shows live meta comps, marks which shop units to buy for the comp you picked, and shows that comp's items, augments, and positioning. No Overwolf, no ads, and no game memory reading.

![Overlay in a live TFT match](docs/screenshots/in-game-overview.jpg)

## Install

You need Windows 10 or 11, [Node.js](https://nodejs.org/) 18 or newer, and Git.

```bash
git clone https://github.com/standmitriev/oss-tft-overlay.git
cd oss-tft-overlay
npm install
```

## Start

```bash
npx electron .
```

`npm start` does the same thing. Start it before or during a match. It finds the TFT window on its own and docks its panels into empty corners of the game screen. When TFT is not running, the overlay sits on your second monitor (or the right edge of your main one).

To update the meta cache without opening the overlay:

```bash
npm run refresh
```

## Shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+T` | Hide or show the overlay |
| `Ctrl+Shift+Y` | Click-through on or off (mouse clicks pass through the overlay to the game) |
| `Ctrl+Shift+P` | Compact view on or off |
| `Esc` | Close the Search comps window |

The tray icon has the same controls: click it to hide or show the overlay, or right-click for Show overlay, Refresh meta, Click-through, See-through, Start with Windows, and Quit.

## Using it in a match

### Select a comp

The **Comps** panel in the top-left corner lists the current meta comps. Press **Select** on one, or click it, to make it your comp. The panel then shows:

- the comp's champions (click a champion to mark that you already own it)
- recommended items for the carries
- augments that fit the comp, from a static tier list

Press **Change** to go back to the list and pick another comp.

![Selected comp with items and augments](docs/screenshots/comp-dock-closeup.jpg)

### Shop Buy marks

Once a comp is selected, the overlay reads your shop and puts a green **Buy** mark on shop units that belong to that comp. The marks follow whichever comp you have selected.

![Buy mark on a shop unit](docs/screenshots/shop-buy-closeup.jpg)

The player list also shows next-opponent percentages. These are an even split of the living opponents the overlay can read, not weighted odds.

### Search and Expand

Press **Search** or **Expand** in the Comps panel to open the large Search comps window. The comps list is on the left and the selected comp's details are on the right; each side scrolls on its own. The details cover:

- recommended positioning on a hex board
- the full board and traits
- recommended items with their component recipes
- augments matched to the comp

Type in the search box to filter by comp name, champion, trait, or item. Mobalytics and TFT Academy comp names work, and so do short forms such as `jx` for Jax (for example `bodyguard jx`). Press **Select** to make a comp your pick, then **Close** or `Esc` to give control back to the game.

![Search comps window during a match](docs/screenshots/search-comps.jpg)

### Copy a Team Planner code

Press **Copy** (or **Copy code** in the Search window) to copy the comp as a TFT Team Planner code. Paste it into the in-game Team Planner to import the comp. The planner imports champions only, not items or augments.

### See-through setting

Press **Fade** to make the overlay see-through so the board shows behind it. The button then reads **Solid**; press it again to switch back. The setting is also in the tray menu and is remembered between launches.

![See-through mode](docs/screenshots/see-through.jpg)

## Meta data

The overlay pulls live comp stats on its own, so there is nothing to update by hand:

- Comps and stats come from MetaTFT ranked Diamond+ games.
- Names, traits, item recipes, and augments come from the MetaTFT Set 19 lookup.
- Icons come from the MetaTFT CDN, with Data Dragon as a fallback.

`data/meta.json` is the cache. The overlay refreshes it on launch when it is stale, every 30 minutes, and when the live patch changes. Press **Refresh** (outside a match) or use **Refresh meta** in the tray to refresh now. An outside job can also replace `data/meta.json` with fresher data; see [GROKBOT.md](GROKBOT.md) for the file format.

## How it reads the game

The overlay finds the TFT window, takes screenshots of the shop and player list areas, and reads them with the built-in Windows OCR engine. It does not read game memory, inject into TFT, or click or buy anything for you. It only shows public stats and reference info.

## More screenshots

![Shop Buy mark in a full match screenshot](docs/screenshots/shop-buy-mark.jpg)
