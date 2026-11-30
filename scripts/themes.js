// Genre themes. A theme is just a CSS class on <body>; the look lives in styles/themes.css (chat cards and dialogs) and
// styles/sheets.css (sheets, SWADE's windows and, optionally, the whole interface). The GM picks it for everyone.
import { ID } from "./util.js";

export const THEMES = {
  default: "Default (none)",
  heroic: "Heroic Fantasy (vellum, oxblood and gold leaf)",
  darkfantasy: "Dark Fantasy (soot, moss and old blood)",
  scifi: "Sci-Fi (starship console)",
  horror: "Horror (bone and blood)",
  modern: "Modern (clean, signal orange)",
  lightside: "Light Side (worn paper, gunmetal and holograms)",
  darkside: "Dark Side (dark and red)",
  cyberpunk: "Cyberpunk (neon and warning yellow)",
  western: "Western (newsprint and brass)",
  supers: "Supers (comic panels and halftone ink)"
};

// Themes that bring their own fonts (styles/fonts.css). Dark Side keeps the game's font.
const FONT_THEMES = new Set(["lightside", "scifi", "horror", "cyberpunk", "western", "modern", "darkfantasy", "supers", "heroic"]);

// Which theme is in force: the table theme the GM chose, for everyone. An unknown saved value counts as Default.
export function activeTheme() {
  let table = "default";
  try { table = game.settings.get(ID, "theme"); } catch (e) { /* not registered yet */ }
  return THEMES[table] ? table : "default";
}

// Load the theme stylesheets from here, not from module.json, so a running Foundry picks them up without a server restart.
// They go in the same cascade layer Foundry puts module styles in ("modules"); outside it, the plain card styles would win.
// A fresh stamp on the URL each load stops the browser serving an old cached copy after an update.
// The fonts come first; @font-face rules don't depend on the layer, but @import has to lead the sheet.
// sheets.css comes before themes.css in that layer, so the card rules win where both style the same element.
function ensureSheet() {
  if (document.getElementById("wc-themes-css")) return;
  const style = document.createElement("style");
  style.id = "wc-themes-css";
  const v = Date.now();
  style.textContent = `@import url("modules/${ID}/styles/fonts.css?v=${v}");\n@import url("modules/${ID}/styles/sheets.css?v=${v}") layer(modules);\n@import url("modules/${ID}/styles/themes.css?v=${v}") layer(modules);`;
  // The palette arrives with themes.css, a moment after the classes are set: switch the sheets on once it's there.
  style.addEventListener("load", () => applyTheme());
  document.head.appendChild(style);
}

/* ---------- Sheets and interface ----------
   body.wct-on: actor and item sheets and SWADE's own windows take the active theme's palette.
   body.wct-all: also every other window, the sidebar, chat, combat tracker, menus.
   Setting "sheetTheme" (world): all | sheets | off. Default (none) has no palette, so it leaves SWADE's look. */
const SHEET_THEME = { all: "Whole interface", sheets: "Sheets and SWADE windows", off: "Off (SWADE's own look)" };
const hasPalette = () => getComputedStyle(document.body).getPropertyValue("--wc-t-bg").trim() !== "";
function sheetMode() { try { return game.settings.get(ID, "sheetTheme"); } catch { return "all"; } }
const setClass = (name, on) => { if (document.body.classList.contains(name) !== on) document.body.classList.toggle(name, on); };

export function applyTheme() {
  ensureSheet();
  const cur = activeTheme();
  for (const k of Object.keys(THEMES)) document.body.classList.toggle(`wc-theme-${k}`, k === cur);
  // wc-pal: a theme with a palette is on (every theme but Default); the shared themed rules hang off it.
  // wc-fonts: the theme brings its own fonts.
  document.body.classList.toggle("wc-pal", cur !== "default");
  document.body.classList.toggle("wc-fonts", FONT_THEMES.has(cur));
  const mode = sheetMode();
  const wanted = mode !== "off" && cur !== "default";
  const on = wanted && hasPalette();
  setClass("wct-on", on);
  setClass("wct-all", on && mode === "all");
  // Palette not there yet (themes.css still loading): look again shortly, as well as on the stylesheet's load event.
  clearTimeout(paletteRetry);
  if (wanted && !on) { let tries = 0; const again = () => { if (hasPalette()) return applyTheme(); if (++tries < 40) paletteRetry = setTimeout(again, 250); }; paletteRetry = setTimeout(again, 250); }
}
let paletteRetry = null;

export function registerThemeSettings() {
  game.settings.register(ID, "theme", {
    name: "Table theme",
    hint: "The look for everyone at the table: WildCard chat cards and dialogs, and (see below) the sheets and interface. Only the GM can change this.",
    scope: "world", config: true, type: String, default: "default",
    choices: THEMES, onChange: applyTheme
  });
  game.settings.register(ID, "sheetTheme", {
    name: "Theme the sheets and interface",
    hint: "Give the rest of the game the table theme's look too. Whole interface: actor and item sheets, SWADE's windows, and every other window, the sidebar, chat log, combat tracker, menus and tooltips. Sheets and SWADE windows: just those. Off: SWADE's own look. With the Default (none) theme, SWADE's own look either way.",
    scope: "world", config: true, type: String, default: "all", choices: SHEET_THEME, onChange: applyTheme
  });
}
