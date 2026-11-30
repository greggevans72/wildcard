import { ID, esc } from "./util.js";

/**
 * Quick modifiers: a list the GM edits (Configure Settings, WildCard). Each entry shows up as a checkbox in the roll dialog
 * when it applies, so any new edge or ability from any book can be added in seconds.
 * { name, attack, damage, scope: "any"|"melee"|"ranged"|"skill", feature, match, on }
 */
const KEY = "quickMods";
const SCOPES = [["any", "Any attack"], ["melee", "Melee attack"], ["ranged", "Ranged attack"], ["skill", "Skill roll"]];
const slug = s => String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const num = v => Number(v) || 0;

export const getQuickMods = () => { try { const v = game.settings.get(ID, KEY); return Array.isArray(v) ? v.filter(q => q && typeof q === "object") : []; } catch { return []; } };

/** Does the actor have an edge, hindrance or ability matching this name or swid? */
function hasFeature(actor, feature) {
  const k = slug(feature);
  if (!k) return true;
  return actor.items.some(i => ["edge", "hindrance", "ability"].includes(i.type) && (slug(i.system?.swid) === k || slug(i.name) === k));
}

/**
 * Options for the roll dialog. scope: "melee" | "ranged" | "skill". name: weapon or skill name, matched against an entry's "only for" text.
 */
export function quickOptions(actor, scope, name = "") {
  const out = [];
  for (const q of getQuickMods()) {
    try {
      if (!q.name || (!num(q.attack) && !num(q.damage))) continue;
      const q_scope = q.scope || "any";
      const fits = q_scope === "any" ? scope !== "skill" : q_scope === scope;
      if (!fits) continue;
      if (!hasFeature(actor, q.feature)) continue;
      if (q.match && !String(name).toLowerCase().includes(String(q.match).trim().toLowerCase())) continue;
      const dmg = num(q.damage);
      out.push({ label: q.name, value: num(q.attack), dmg, on: !!q.on, hint: dmg ? `damage ${dmg > 0 ? "+" : ""}${dmg}` : "" });
    } catch (e) { console.warn("WildCard | quick modifier skipped", q, e); }
  }
  return out;
}

const ApplicationV2 = foundry.applications.api.ApplicationV2;

class QuickModsMenu extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "wildcard-quickmods", classes: ["wildcard"], tag: "div",
    window: { title: "WildCard: Quick modifiers", icon: "fa-solid fa-bolt", resizable: true },
    position: { width: 1000, height: "auto" }
  };

  async _renderHTML() {
    const rows = getQuickMods().map((q, i) => this.row(q, i)).join("");
    return `<div style="display:flex;flex-direction:column;gap:10px;padding:10px;width:100%;box-sizing:border-box;overflow:auto">
      <div class="wc-sub" style="line-height:1.55;font-size:15px;color:var(--wc-t-text, inherit)">
        <p style="margin:0 0 10px"><b>What this is:</b> a list of bonuses that appear as tick-boxes when you roll an attack or a skill. Use it for edges, gear or house rules that WildCard does not add by itself. Tick the box in the roll dialog and the bonus is added to that roll.</p>
        <p style="margin:0 0 10px"><b>Each line:</b> <b>Name</b> is the label on the tick-box. <b>Attack</b> is added to the attack or skill roll, <b>Damage</b> to the damage roll (use a minus sign for a penalty, leave blank for none). <b>Applies to</b> says which rolls offer it. <b>Edge or ability</b> limits it to characters who have that edge (type its name exactly as on the sheet), or leave it blank to offer it to everyone. <b>Only for</b> limits it to a weapon or skill whose name contains that text, or leave it blank for all. <b>On</b> makes the box already ticked when the dialog opens.</p>
        <p style="margin:0"><b>Examples:</b> "Trademark Weapon", Attack +1, Applies to Any attack, Edge Trademark Weapon, Only for the weapon's name. "Laser sight", Attack +1, Applies to Ranged attack, everything else blank. "Hard-hitting ammo", Damage +1, Ranged attack, ticked On.</p>
      </div>
      <table class="wc-qm-table" style="width:100%;border-spacing:4px;table-layout:auto"><thead><tr>
        <th align="left">Name</th><th>Attack</th><th>Damage</th><th align="left">Applies to</th><th align="left">Edge or ability</th><th align="left">Only for</th><th title="Checked by default">On</th><th></th>
      </tr></thead><tbody data-rows>${rows}</tbody></table>
      <div style="display:flex;gap:8px;justify-content:space-between">
        <button type="button" class="wc-qm-btn" data-add><i class="fa-solid fa-plus"></i> Add modifier</button>
        <button type="button" class="wc-qm-btn wc-qm-save" data-save><i class="fa-solid fa-floppy-disk"></i> Save</button>
      </div></div>`;
  }

  row(q = {}, i = 0) {
    const sel = SCOPES.map(([v, l]) => `<option value="${v}"${(q.scope || "any") === v ? " selected" : ""}>${l}</option>`).join("");
    return `<tr data-row>
      <td><input type="text" name="name" value="${esc(q.name ?? "")}" placeholder="Trademark Weapon" style="width:160px"></td>
      <td><input type="number" name="attack" value="${num(q.attack) || ""}" style="width:52px"></td>
      <td><input type="number" name="damage" value="${num(q.damage) || ""}" style="width:52px"></td>
      <td><select name="scope" style="width:125px">${sel}</select></td>
      <td><input type="text" name="feature" value="${esc(q.feature ?? "")}" placeholder="(everyone)" style="width:130px"></td>
      <td><input type="text" name="match" value="${esc(q.match ?? "")}" placeholder="(any)" style="width:100px"></td>
      <td align="center"><input type="checkbox" name="on"${q.on ? " checked" : ""}></td>
      <td><button type="button" class="wc-qm-del" data-del title="Remove" aria-label="Remove"><i class="fa-solid fa-trash"></i></button></td></tr>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const body = content.querySelector("[data-rows]");
    const wire = () => body.querySelectorAll("[data-del]").forEach(b => { b.onclick = () => { b.closest("tr").remove(); }; });
    wire();
    content.querySelector("[data-add]").onclick = () => { body.insertAdjacentHTML("beforeend", this.row()); wire(); };
    content.querySelector("[data-save]").onclick = async () => {
      const list = [...body.querySelectorAll("[data-row]")].map(tr => {
        const f = n => tr.querySelector(`[name=${n}]`);
        return { name: f("name").value.trim(), attack: num(f("attack").value), damage: num(f("damage").value), scope: f("scope").value, feature: f("feature").value.trim(), match: f("match").value.trim(), on: f("on").checked };
      }).filter(q => q.name);
      await game.settings.set(ID, KEY, list);
      ui.notifications.info(`WildCard: saved ${list.length} quick modifier${list.length === 1 ? "" : "s"}.`);
      this.close();
    };
  }
}

export function registerQuickModSettings() {
  game.settings.register(ID, KEY, { scope: "world", config: false, type: Array, default: [] });
  game.settings.registerMenu(ID, "quickModsMenu", {
    name: "Quick modifiers",
    label: "Edit quick modifiers",
    hint: "Your own list of bonuses that show up as tick-boxes when you roll an attack or a skill, such as an edge, a piece of gear or a house rule that WildCard does not add by itself. Click the button, add a line (name, attack bonus, damage bonus), and the box appears in the roll dialog.",
    icon: "fa-solid fa-bolt", type: QuickModsMenu, restricted: true
  });
}
