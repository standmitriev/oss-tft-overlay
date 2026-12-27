# oss-tft-overlay

Ad-free Teamfight Tactics overlay for Windows. It shows live meta comps, marks which shop units to buy for the comp you picked, recommends which offered augment to take, and shows that comp's items, augments, and positioning. No Overwolf, no ads, and no game memory reading.

![Overlay in a live TFT match: comp panel, Buy marks, and player list](docs/screenshots/overview.jpg)

## Download for Windows

You need **Windows 10 or 11**.

1. Download **[TFT-Overlay-Setup.exe](https://github.com/standmitriev/oss-tft-overlay/releases/latest/download/TFT-Overlay-Setup.exe)** from the [latest release](https://github.com/standmitriev/oss-tft-overlay/releases/latest) and run the installer.
2. Prefer a folder without installing? Use **[TFT-Overlay-Portable.zip](https://github.com/standmitriev/oss-tft-overlay/releases/latest/download/TFT-Overlay-Portable.zip)** instead: unzip anywhere and run `TFT Overlay.exe`.

Windows may show a SmartScreen warning because the app is not code-signed. Choose **More info**, then **Run anyway**.

Start the overlay before or during a match. It finds the TFT window on its own and docks its panels into empty corners of the game screen. When TFT is not running, the overlay sits on your second monitor (or the right edge of your main one).

Project page: [tft.stanislavos.com](https://tft.stanislavos.com)

## Development setup

Clone the repo and run from source with [Node.js](https://nodejs.org/) 18+:

```bash
git clone https://github.com/standmitriev/oss-tft-overlay.git
cd oss-tft-overlay
npm install
npm start
```

`npm start` is the same as `npx electron .`. Meta cache files are written under `data/` in the repo.

To refresh the meta cache without opening the overlay:

```bash
npm run refresh
```

Windows installers are built on version tags (`v*`) by [GitHub Actions](.github/workflows/release.yml).

The app icon is drawn in `build/icon.svg` (with `build/icon-small.svg` for 16 to 24 px). After editing either file, run `npm run icon` to regenerate `build/icon.ico` and `build/icon.png`.

## Shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+Shift+T` | Hide or show the overlay |
| `Ctrl+Shift+Y` | Click-through on or off (mouse clicks pass through the overlay to the game) |
| `Ctrl+Shift+P` | Compact view on or off |
| `Esc` | Close the Search comps window |

The tray icon has the same controls: click it to hide or show the overlay, or right-click for Show overlay, Refresh meta, Click-through, See-through, Start with Windows, and Quit.

### Start with Windows

Right-click the tray icon and check **Start with Windows** to launch the overlay when you sign in. It is off by default and remembered between launches. At sign-in the overlay starts quietly in the tray without taking focus, then docks into the game once TFT is running. Click the tray icon to show it sooner. Uncheck the option, or disable **TFT Overlay** in Task Manager's Startup apps, to turn it off. Uninstalling removes the entry too.

The option works in the installed app and the portable zip. When running from source (`npm start`) it is greyed out, so the bare Electron binary is never registered.

## Using it in a match

### Select a comp

The **Comps** panel in the top-left corner lists the current meta comps. Press **Select** on one, or click it, to make it your comp. The panel then shows:

- the comp's champions (click a champion to mark that you already own it)
- recommended items for the carries
- augments that fit the comp, from a static tier list

Press **Change** to go back to the list and pick another comp.

![Selected comp with items and augments](docs/screenshots/comp-dock.jpg)

### Shop Buy marks

Once a comp is selected, the overlay reads your shop and puts a green **Buy** mark on shop units that belong to that comp. The marks follow whichever comp you have selected.

![Buy marks on shop units](docs/screenshots/shop-buy.jpg)

The player list also shows next-opponent percentages. These are an even split of the living opponents the overlay can read, not weighted odds.

### Augment recommendation

When the augment choice screen opens, the overlay reads the names of the offered augments and marks the one to take for your selected comp:

- a green **Take** mark above the best card, with its tier and the reason it fits (for example the carry item it builds)
- a smaller tier mark above each other card
- a **Take** line in the Comps panel naming the same augment

The marks are click-through, so you still click the card in the game yourself. They appear within about a fifth of a second of the cards, follow a reroll within about half a second, and hide while you hide the cards to look at the board. The **Take** line in the Comps panel stays up until you pick. Without a selected comp, the overlay ranks the offered augments by meta tier alone.

![Take mark on the augment choice screen](docs/screenshots/augment-pick.jpg)

![Take line in the Comps panel](docs/screenshots/augment-pick-panel.jpg)

Each offered augment gets a score from its MetaTFT tier (S, A, B, C, D), plus points when its name or description mentions the comp's carries, traits, units, recommended items, or those items' components.

### Search and Expand

Press **Search** or **Expand** in the Comps panel to open the large Search comps window. The comps list is on the left and the selected comp's details are on the right; each side scrolls on its own. The details cover:

- recommended positioning on a hex board
- the full board and traits
- recommended items with their component recipes
- augments matched to the comp

Type in the search box to filter by comp name, champion, trait, or item. Mobalytics and TFT Academy comp names work, and so do short forms such as `jx` for Jax (for example `bodyguard jx`). Press **Select** to make a comp your pick, then **Close** or `Esc` to give control back to the game.

![Search comps window](docs/screenshots/search-comps.jpg)

![Search comps window over a live match](docs/screenshots/search-comps-in-game.jpg)

### Copy a Team Planner code

Press **Copy** (or **Copy code** in the Search window) to copy the comp as a TFT Team Planner code. Paste it into the in-game Team Planner to import the comp. The planner imports champions only, not items or augments.

### See-through setting

Press **Fade** to make the overlay see-through so the board shows behind it. The button then reads **Solid**; press it again to switch back. The setting is also in the tray menu and is remembered between launches.

![Solid and see-through Comps panel side by side](docs/screenshots/see-through.jpg)

## Meta data

The overlay pulls live comp stats on its own, so there is nothing to update by hand:

- Comps and stats come from MetaTFT ranked Diamond+ games.
- Names, traits, item recipes, and augments come from the MetaTFT Set 19 lookup.
- Icons come from the MetaTFT CDN, with Data Dragon as a fallback.

`data/meta.json` is the cache. The overlay refreshes it on launch when it is stale, every 30 minutes, and when the live patch changes. Press **Refresh** (outside a match) or use **Refresh meta** in the tray to refresh now. An outside job can also replace `data/meta.json` with fresher data; see [GROKBOT.md](GROKBOT.md) for the file format.

## How it reads the game

The overlay finds the TFT window, takes screenshots of the shop, player list, and augment card areas, and reads them with the built-in Windows OCR engine. It does not read game memory, inject into TFT, or click, buy, or pick anything for you. Its marks never take focus or mouse clicks from the game. It only shows public stats and reference info.

## License

This project is licensed under the [Apache License 2.0](LICENSE).
