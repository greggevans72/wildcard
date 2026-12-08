import { SWADE } from "./swade.js";
import { rollPool } from "./roll.js";
import { postRoll } from "./cards.js";
import { ID, esc, nameOf, actorFromUuid } from "./util.js";
import { applyFearResult, note } from "./tables.js";

/**
 * Fear check (SWADE Terror): the GM names a Fear modifier (for example -2) and picks who is afraid. Each of them rolls Spirit
 * with that penalty (Brave: +2). A Wild Card who fails gets a GM button to roll the Fear Table; an Extra is typically Panicked,
 * so its card offers Panicked first and the table as well. On the table, a Fear penalty is a bonus (Fear -2 means d20 + 2),
 * a Critical Failure on the check adds +2, and Brave subtracts 2.
 */
const fmt = n => (n > 0 ? `+${n}` : String(n));
const BRAVE_KEY = "system.attributes.spirit.die.modifier";
/** Brave's +2 to Fear checks. SWADE's core Brave item puts +2 on Spirit through an effect; then it's in the roll already. */
function braveMod(actor) {
  if (!SWADE.hasEdge(actor, "brave")) return null;
  const changes = e => e.changes ?? e.system?.changes ?? [];
  const inSpirit = (actor.appliedEffects ?? []).some(e => /brave/i.test(e.name ?? "") && changes(e).some(c => c.key === BRAVE_KEY));
  return inSpirit ? null : { label: "Brave", value: 2 };
}

function candidates() {
  const sel = canvas.tokens?.controlled?.filter(t => t.actor && !SWADE.isVehicle(t.actor)) ?? [];
  if (sel.length) return { list: sel, selected: true };
  const chars = (canvas.tokens?.placeables ?? []).filter(t => t.actor?.type === "character" && !SWADE.isVehicle(t.actor));
  // Player-owned characters if there are any; otherwise the friendly characters (a game with no player accounts yet).
  const owned = chars.filter(t => t.actor.hasPlayerOwner);
  return { list: owned.length ? owned : chars.filter(t => t.document.disposition > 0), selected: false };
}

export async function fearCheck({ mod } = {}) {
  if (!game.settings.get(ID, "fearCheck")) return ui.notifications.warn("WildCard: Fear checks are off. The GM can turn them on in the WildCard settings (Enable Fear checks).");
  if (!game.user.isGM) return ui.notifications.warn("WildCard: only the GM calls for a Fear check.");
  const { list, selected } = candidates();
  if (!list.length) return ui.notifications.warn("WildCard: select the tokens that should make the Fear check, or put player characters on the scene.");
  const rows = list.map((t, i) => `<label class="wc-check"><input type="checkbox" name="t${i}" checked> ${esc(t.name)}</label>`).join("");
  const pick = await foundry.applications.api.DialogV2.wait({
    window: { title: "Fear check" }, classes: ["wildcard"], rejectClose: false,
    content: `<div class="wc-dialog">
      <p class="wc-hint wc-wide">${selected ? "The selected tokens roll Spirit." : "No tokens selected, so these player characters are listed."} A Fear penalty is entered as a negative number.</p>
      <label>Fear modifier<input type="number" name="mod" value="${Number(mod) || 0}" step="1"></label>
      ${rows}</div>`,
    buttons: [{ action: "ok", label: "Roll Fear checks", icon: "fa-solid fa-ghost", default: true,
      callback: (ev, b) => ({ mod: Number(b.form.elements.mod.value) || 0, who: list.filter((t, i) => b.form.elements[`t${i}`]?.checked) }) }]
  });
  if (!pick?.who?.length) return;
  for (const t of pick.who) await rollFear(t.actor, pick.mod);
}

async function rollFear(actor, mod) {
  const mods = [...SWADE.traitMods(actor, { attr: "spirit" })];
  if (mod) mods.push({ label: "Fear", value: mod });
  const brave = braveMod(actor);
  if (brave) mods.push(brave);
  const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, "spirit"), mods, 1, actor);
  await postRoll({ actor, mode: "trait", subtitle: "Fear check", res, tn: 4, outcome: { type: "fear", name: nameOf(actor), actorUuid: actor.uuid, mod, wild: SWADE.isWildCard(actor) } });
}

async function fearTable(message) {
  const f = message.flags?.[ID]?.fear ?? message.flags?.[ID]?.state?.outcome;
  if (!f?.actorUuid || !game.user.isGM) return;
  const actor = await actorFromUuid(f.actorUuid);
  const parts = [];
  if (Number(f.mod)) parts.push({ why: `Fear ${fmt(f.mod)}`, n: -Number(f.mod) });
  if (message.flags[ID].state?.crit) parts.push({ why: "Critical Failure", n: 2 });
  if (actor && SWADE.hasEdge(actor, "brave")) parts.push({ why: "Brave", n: -2 });
  const bonus = parts.reduce((s, p) => s + p.n, 0);
  const why = parts.map(p => `${p.why}: ${fmt(p.n)}`).join(", ");
  const roll = await new Roll(`1d20${bonus ? ` ${bonus > 0 ? "+" : "-"} ${Math.abs(bonus)}` : ""}`).evaluate();
  let table = null;
  try { const id = game.settings.get(ID, "fearTable"); if (id) table = await fromUuid(id); } catch { /* none set */ }
  const speaker = ChatMessage.getSpeaker({ actor });
  await message.setFlag(ID, "fearRolled", true);
  if (table) {
    const drawn = await table.draw({ roll, displayChat: true });
    if (why) await note(`${nameOf(actor)}: Fear Table`, `Rolled d20 ${fmt(bonus)} (${why}).`);
    return applyFearResult(actor, drawn?.results ?? []);
  }
  await roll.toMessage({ speaker, flavor: `Fear Table for ${actor?.name ?? "the character"}${why ? ` (${why})` : ""}. Choose a Fear table in the WildCard settings to have it looked up for you.` });
}

/** An Extra who fails a Terror check is typically Panicked: Shaken, and runs from the danger. */
async function panic(message) {
  const f = message.flags?.[ID]?.state?.outcome;
  if (!f?.actorUuid || !game.user.isGM) return;
  const actor = await actorFromUuid(f.actorUuid);
  if (!actor) return;
  await message.setFlag(ID, "fearRolled", "panic");
  await SWADE.setStatus(actor, "shaken", true);
  await note(nameOf(actor), "Panicked: Shaken, and moves full Pace plus running die away from the danger.");
}

export function registerFear() {
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (!message.flags?.[ID]?.fear && message.flags?.[ID]?.state?.outcome?.type !== "fear") return;
    for (const btn of html.querySelectorAll("[data-wc-fear]")) {
      if (!game.user.isGM) { btn.remove(); continue; }
      if (message.flags[ID].superseded && !message.flags[ID].fearRolled) { btn.disabled = true; btn.textContent = "Rerolled below"; continue; }
      const done = message.flags[ID].fearRolled;
      if (done) {
        // The choice made stays as a greyed label; the other button goes.
        const panicked = done === "panic", isPanic = btn.dataset.wcFear === "panic";
        if (panicked !== isPanic) { btn.remove(); continue; }
        btn.disabled = true; btn.textContent = panicked ? "Panicked" : "Fear Table rolled";
        continue;
      }
      btn.addEventListener("click", async ev => {
        ev.preventDefault();
        html.querySelectorAll("[data-wc-fear]").forEach(b => { b.disabled = true; });
        try { await (btn.dataset.wcFear === "panic" ? panic(message) : fearTable(message)); }
        catch (e) { console.error("WildCard | Fear failed", e); html.querySelectorAll("[data-wc-fear]").forEach(b => { b.disabled = false; }); }
      });
    }
  });
}
