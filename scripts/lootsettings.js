import { ID, esc } from "./util.js";

/**
 * "Loot and trading": the GM's switches for WildCard's loot features, in one window so the main settings list doesn't grow.
 * Every switch is off by default. Each feature checks its switch when it is used, so turning
 * one on or off needs no reload; open sheets are redrawn so their buttons appear or go.
 */
export const LOOT_SWITCHES = [
  { key: "giving", name: "Giving gear and money", hint: "A Give button on each weapon, armor, shield, gear and consumable, and by the money field. Dragging an item from one character's sheet onto another's gives it (instead of copying it). A player's gift to someone else's character waits until that player accepts it. Players give only to characters; the GM can give to anyone." },
  { key: "partyLoot", name: "Party Loot stashes", hint: "Named stashes of items and money (the first is called \"Party Loot\"; add more, such as \"Camp chest\" or \"Ship's hold\") in a Party Loot window, opened from a button on the Actors sidebar. The GM fills a stash (drag gear in, or loot selected NPC tokens) and shows it to chosen players; they take items and money, put their own in, and share the money evenly. Every take posts a card the GM can undo." },
  { key: "mapLoot", name: "Loot on the map", hint: "Loot drops and chests on the map, and fallen foes the GM marks Lootable (the sack button on the token HUD). Players double-click one within range to take what's in it. The GM makes a loot drop by dragging an item onto empty ground, or onto a loot drop to add to it, and can turn a loot drop into a chest (closed, open or locked)." },
  { key: "mapDrop", name: "Players can drop gear on the map", hint: "With Loot on the map on, a player drags gear from their sheet onto the ground near their token to leave it there as a loot drop." },
  { key: "removeEmptyDrops", name: "Remove loot drops once they're empty", hint: "A loot drop disappears when its last item and money are taken. Chests and foes always stay.", def: true },
  { key: "merchants", name: "Merchants", hint: "The GM makes an NPC token a merchant (the store button on the token HUD); it sells the gear it carries. Players double-click it within range, or the GM shows the shop to them, to buy (the price comes off their money) and to sell their own gear (drag it onto the shop). The GM sets each merchant's prices, unlimited stock, and open or closed. Every sale posts a card the GM can undo." },
  { key: "lootRange", name: "How close to search loot (squares)", hint: "Players need a token within this many squares of a loot drop, chest or foe to open it, and to drop gear.", type: "number", def: 1 }
];

const ApplicationV2 = foundry.applications.api.ApplicationV2;

class LootMenu extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "wildcard-loot-settings", classes: ["wildcard"], tag: "div",
    window: { title: "WildCard: Loot and trading", icon: "fa-solid fa-sack-dollar" },
    position: { width: 560, height: "auto" }
  };

  async _renderHTML() {
    const rows = LOOT_SWITCHES.map(s => `<label style="display:flex;gap:10px;align-items:flex-start;margin:0 0 12px">
      ${s.type === "number" ? `<input type="number" name="${s.key}" value="${Number(game.settings.get(ID, s.key)) || 0}" min="0" step="1" style="width:56px;flex:0 0 auto">`
        : `<input type="checkbox" name="${s.key}"${game.settings.get(ID, s.key) ? " checked" : ""} style="margin-top:3px">`}
      <span><b>${esc(s.name)}</b><br><span style="opacity:0.8;font-size:0.92em">${esc(s.hint)}</span></span></label>`).join("");
    return `<div style="padding:10px;display:flex;flex-direction:column;gap:6px">
      <p style="margin:0 0 10px;opacity:0.85">Turn on the parts your table uses. Turning one off hides its buttons; nothing is lost.</p>
      ${rows}
      <div style="display:flex;justify-content:flex-end"><button type="button" class="wc-qm-btn wc-qm-save" data-save><i class="fa-solid fa-floppy-disk"></i> Save</button></div></div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    content.querySelector("[data-save]").onclick = async () => {
      for (const s of LOOT_SWITCHES) {
        const el = content.querySelector(`[name="${s.key}"]`);
        await game.settings.set(ID, s.key, s.type === "number" ? Math.max(0, Math.round(Number(el?.value) || 0)) : !!el?.checked);
      }
      for (const app of foundry.applications.instances.values()) {
        if (app.document?.documentName === "Actor" && app.rendered) app.render();
        if (app.id === "wildcard-stashes" && !game.settings.get(ID, "partyLoot")) app.close();
      }
      ui.actors?.render();
      ui.notifications.info("WildCard: loot and trading settings saved.");
      this.close();
    };
  }
}

export function registerLootSettings() {
  for (const s of LOOT_SWITCHES) game.settings.register(ID, s.key, { scope: "world", config: false, type: s.type === "number" ? Number : Boolean, default: s.def ?? false });
  game.settings.registerMenu(ID, "lootMenu", {
    name: "Loot and trading",
    label: "Loot and trading",
    hint: "Giving gear and money between characters, Party Loot stashes, loot on the map (loot drops, chests, lootable foes) and merchants. All off until you turn them on.",
    icon: "fa-solid fa-sack-dollar", type: LootMenu, restricted: true
  });
}
