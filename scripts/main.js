import { ID, setIconArt } from "./util.js";
import { SWADE } from "./swade.js";
import { fireVehicleWeapon, diagnose } from "./vehicle.js";
import { registerCardHooks } from "./cards.js";
import { registerEffectRolls } from "./effects.js";
import { registerFirstStrike } from "./firststrike.js";
import { registerFear, fearCheck } from "./fear.js";
import { registerTables } from "./tables.js";
import { registerManeuver } from "./maneuver.js";
import { registerWildLook } from "./roll.js";
import { registerQuickModSettings } from "./quickmods.js";
import { registerThemeSettings, applyTheme } from "./themes.js";
import { registerUI } from "./ui.js";
import { registerTokenSetup, setupSceneTokens } from "./tokens.js";
import { registerSheetClicks, setClickDebug } from "./sheet.js";
import { registerTrade } from "./trade.js";
import { registerLootSettings } from "./lootsettings.js";
import { registerPartyLoot } from "./party-loot.js";
import { registerDeckArt } from "./deckart.js";
import { registerMapLoot } from "./map-loot.js";
import { registerMerchants } from "./merchant.js";
import { registerPowerStatuses } from "./power-status.js";
import { registerTurnBanner } from "./turnbanner.js";

Hooks.once("init", () => {
  // The chat log draws its saved messages before "ready", so the card hooks must be in place by now or old cards would come back with every button and no click handlers.
  if (game.system.id === "swade") { registerCardHooks(); registerFirstStrike(); registerFear(); registerTables(); registerTrade(); registerPartyLoot(); registerMapLoot(); registerMerchants(); }
  registerQuickModSettings();
  registerLootSettings();
  if (game.system.id === "swade") registerDeckArt();
  registerWildLook();
  registerThemeSettings();
  game.settings.register(ID, "sheetClicks", {
    name: "Click skill and weapon names on sheets to open the WildCard dialog",
    hint: "Hold Shift, Ctrl or Alt while clicking to get SWADE's normal behaviour instead.",
    scope: "client", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "groupRolls", {
    name: "Offer Group Rolls to Extras",
    hint: "Adds a Group roll checkbox to skill and attribute rolls for Extras. A group roll includes a Wild Die.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "outOfControlTable", {
    name: "Out of Control table",
    hint: "A rollable table drawn when a vehicle's operator fails the roll to avoid Out of Control. Leave blank to only mark the vehicle Out of Control.",
    scope: "world", config: true, type: String, default: "",
    choices: { "": "None" }
  });

  game.settings.register(ID, "fearCheck", {
    name: "Enable Fear checks",
    hint: "Adds the GM's Fear check: the /fear chat command, Alt+F and WildCard.fear(). Each chosen character rolls Spirit with the Fear penalty, and a failure offers a Roll Fear Table button. Off by default.",
    scope: "world", config: true, type: Boolean, default: false
  });

  game.settings.register(ID, "fearTable", {
    name: "Fear table",
    hint: "A rollable table drawn when a character fails a Fear check and the GM clicks Roll Fear Table. Leave blank to just roll the d20 and look it up by hand.",
    scope: "world", config: true, type: String, default: "",
    choices: { "": "None" }
  });

  game.settings.register(ID, "critTable", {
    name: "Vehicle Critical Hits table",
    hint: "A rollable table drawn each time a vehicle takes a wound from damage. Leave blank to roll it by hand.",
    scope: "world", config: true, type: String, default: "",
    choices: { "": "None" }
  });

  game.settings.register(ID, "tableEffects", {
    name: "Apply table results",
    hint: "When WildCard rolls the Fear Table, Vehicle Critical Hits, the Injury Table or Creative Combat, apply the result: statuses such as Shaken or Distracted, Handling and Top Speed losses, injuries as effects on the sheet. Off: the table is still rolled, and you apply it by hand.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "creativeCombat", {
    name: "Creative Combat on a Test raise",
    hint: "SWADE setting rule: a raise on a Test rolls on the Creative Combat table instead of making the target Shaken.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "creativeTable", {
    name: "Creative Combat table",
    hint: "The table rolled for Creative Combat. Leave blank to use the SWADE core rules table.",
    scope: "world", config: true, type: String, default: "",
    choices: { "": "None" }
  });

  game.settings.register(ID, "desperateAttack", {
    name: "Offer Desperate Attack choices",
    hint: "Adds Desperate Attack choices to melee attacks: +2 to hit and -2 damage, or +4 and -4. Off by default.",
    scope: "world", config: true, type: Boolean, default: false
  });

  game.settings.register(ID, "ownEffectRolls", {
    name: "Use WildCard cards for Shaken, Stunned and Bleeding Out rolls",
    hint: "SWADE asks for these rolls when a status comes due. On: they are rolled and shown the WildCard way. Off: SWADE's own cards. Takes effect after a reload.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "powerEffects", {
    name: "Apply power effects",
    hint: "When a power such as Deflection, Protection or Boost Trait succeeds, its status goes on the targeted tokens (or the caster) with the success or raise numbers, and comes off again if a Benny reroll turns it into a failure. Off: the power card lists the power's effects to drag onto a token instead.",
    scope: "world", config: true, type: Boolean, default: true
  });
  registerPowerStatuses();

  game.settings.register(ID, "firstStrike", {
    name: "Offer First Strike when a foe moves adjacent",
    hint: "During combat, when an enemy moves next to a hero with the First Strike edge, a chat card offers the free attack (once per round).",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "useEffects", {
    name: "Include active-effect modifiers in rolls",
    hint: "Adds modifiers from system.stats.globalMods (trait, attack, damage and per-attribute effects) and shows them on the roll card.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "minStr", {
    name: "Apply Minimum Strength",
    hint: "Ranged weapons: -1 to the attack roll for each die step the character's Strength is below the weapon's Min Str. Melee and thrown weapons: the weapon's damage die is limited by the character's Strength die (Str d4 with a Str+d8 sword rolls d4+d4).",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "autoRange", {
    name: "Measure range and size for attacks",
    hint: "Pre-selects the range band from the distance between tokens and adds the size difference between attacker and target. You can still change the range in the dialog.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "tokenSetup", {
    name: "Set up new tokens automatically",
    hint: "New tokens get a disposition (player characters friendly, other characters hostile), a grid size from the creature's Size, and wounds and fatigue bars.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "numberNpcTokens", {
    name: "Number NPC tokens",
    hint: "Unlinked NPC tokens of the same creature get a number as they are placed: Goblin (1), Goblin (2). A token you have renamed is left alone.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "playerFreeReroll", {
    name: "Let players use the free reroll on their own cards",
    hint: "On (default): a player also gets the free reroll button on cards they rolled themselves. Off: only the GM sees it. Only the GM can change this.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "areaDamage", {
    name: "Area damage button",
    hint: "On (default): damage cards get a bullseye button that applies one damage roll to every token inside a template or burst. Off: the button is hidden. Reload after changing.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "areaSeparate", {
    name: "Area damage: roll for each token",
    hint: "Sets the starting choice in the area damage dialog. On (default): every token the template touches gets its own damage roll and its own card. Off: one damage roll is used for all of them. You can change it each time in the dialog.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "areaClear", {
    name: "Area damage: offer to clear the template",
    hint: "On (default): once all the area damage on a card has been applied, the GM is asked whether to remove the template from the map. Off: templates stay until you delete them.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "damageUndo", {
    name: "GM Undo for applied damage",
    hint: "On: each applied-damage note gets an Undo button, GM only, that restores the target's wounds and conditions. Off (default): the button is hidden. Reload after changing.",
    scope: "world", config: true, type: Boolean, default: false
  });

  game.settings.register(ID, "rerollKeep", {
    name: "Benny reroll keeps",
    hint: "Better result: keep the higher of the original and the reroll. New result: always keep the reroll.",
    scope: "world", config: true, type: String, default: "better",
    choices: { better: "The better result", new: "The new result" }
  });

  game.settings.register(ID, "turnBanner", {
    name: "Turn banner",
    hint: "Show a banner on every screen when a combat turn starts: who acts, their action card and who's next, in the table theme's style.",
    scope: "world", config: true, type: Boolean, default: true
  });

  game.settings.register(ID, "bannerMotion", {
    name: "Turn banner animation",
    hint: "Always animate: the banner slides and flips whatever your browser or system says. Follow my system: if it asks for reduced motion, the banner just fades. Only affects your own screen.",
    scope: "client", config: true, type: String, default: "always",
    choices: { always: "Always animate", system: "Follow my system" },
    onChange: v => document.body.classList.toggle("wc-motion-always", v === "always")
  });

  game.keybindings.register(ID, "fear", {
    name: "Fear check (GM)",
    editable: [{ key: "KeyF", modifiers: ["Alt"] }],
    restricted: true,
    onDown: () => { fearCheck(); return true; }
  });

  game.keybindings.register(ID, "fire", {
    name: "Fire vehicle weapon",
    editable: [{ key: "KeyG", modifiers: ["Alt"] }],
    onDown: () => { fireVehicleWeapon(); return true; }
  });
});

/** Fill the table picker with every rollable table (world and compendium) once data is available. */
async function fillTableChoices() {
  const cfgs = ["outOfControlTable", "critTable", "fearTable", "creativeTable"].map(k => game.settings.settings.get(`${ID}.${k}`)).filter(Boolean);
  if (!cfgs.length) return;
  const choices = { "": "None" };
  for (const t of game.tables) choices[t.uuid] = t.name;
  for (const p of game.packs.filter(p => p.documentName === "RollTable")) {
    try { for (const e of await p.getIndex()) choices[e.uuid] = `${e.name} (${p.title})`; } catch { /* skip */ }
  }
  for (const cfg of cfgs) cfg.choices = choices;
}

Hooks.once("ready", () => {
  fillTableChoices();
  // The table's Benny art for every Benny button, and again if SWADE's Benny images are changed.
  setIconArt();
  Hooks.on("updateSetting", s => { if (/^swade\.bennyImage/.test(s?.key ?? "")) setIconArt(); });
  registerEffectRolls();
  document.body.classList.add("wc-white");
  applyTheme();
  if (game.system.id !== "swade") return console.warn("WildCard | SWADE system not active.");
  registerManeuver();
  registerUI();
  registerTurnBanner();
  registerSheetClicks();
  registerTokenSetup();

  const api = { fear: fearCheck, fire: fireVehicleWeapon, diagnose, debug: setClickDebug, setupTokens: setupSceneTokens };
  game.modules.get(ID).api = api;
  globalThis.WildCard = api;

  // Self-check: warn once if SWADE moved something we depend on.
  if (game.user.isGM) {
    const pc = game.actors.find(a => a.type === "character");
    const problems = [];
    if (pc && !pc.system?.stats?.toughness) problems.push("toughness");
    if (pc && !pc.system?.wounds) problems.push("wounds");
    if (!CONFIG.statusEffects.some(s => s.id === "shaken")) problems.push("shaken status");
    if (problems.length) ui.notifications.warn(`WildCard: SWADE data layout changed (${problems.join(", ")}). Edit scripts/swade.js.`, { permanent: true });
  }
});

Hooks.on("chatMessage", (log, text) => {
  const t = text.trim().toLowerCase();
  if (t === "/gun") { fireVehicleWeapon(); return false; }
  const m = game.settings.get(ID, "fearCheck") ? t.match(/^\/fear(?:\s+(-?\d+))?$/) : null;
  if (m) { fearCheck({ mod: m[1] ? Number(m[1]) : 0 }); return false; }
});

/** Shows the installed version at the top of this module's section in Game Settings. Read from module.json so it is right even before a restart. */
Hooks.on("renderSettingsConfig", async (app, html) => {
  try {
    const root = html instanceof HTMLElement ? html : html?.[0];
    const first = root?.querySelector(`[name^="wildcard."]`);
    if (!first || root.querySelector(".wc-version")) return;
    let version = game.modules.get("wildcard")?.version ?? "";
    try { version = (await (await fetch("modules/wildcard/module.json", { cache: "no-store" })).json()).version ?? version; } catch { /* use the loaded manifest */ }
    const row = first.closest(".form-group");
    if (!row) return;
    const css = "display:flex;align-items:center;gap:0.5rem;padding:0.4rem 0.6rem;margin-bottom:0.5rem;border:1px solid var(--color-border, rgba(127,127,127,0.4));border-radius:4px;font-size:var(--font-size-13, 13px)";
    const esc = foundry.utils.escapeHTML;
    const top = row.closest("section[data-tab]") ?? row.parentElement;
    top.insertAdjacentHTML("afterbegin", `<div class="wc-version" style="${css}"><i class="fa-solid fa-dice-d20" inert></i> WildCard <strong>version ${esc(String(version))}</strong> <span style="margin-left:auto;opacity:0.7;font-size:var(--font-size-12, 12px)">Foundry VTT ${esc(String(game.version))}</span></div>`);
  } catch (e) { console.warn("WildCard | could not show the version", e); }
});
