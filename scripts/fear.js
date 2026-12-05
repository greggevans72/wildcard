import { SWADE } from "./swade.js";
import { rollPool } from "./roll.js";
import { postRoll } from "./cards.js";
import { ID, esc, nameOf, actorFromUuid } from "./util.js";
import { applyFearResult } from "./tables.js";

/**
 * Fear check: the GM names a Fear modifier (for example -2) and picks who is afraid. Each of them rolls Spirit with that
 * penalty. A failure posts a card with a GM button to roll the Fear Table. As in SWADE, a Fear penalty is a bonus on the
 * table roll (Fear -2 means d20 + 2), which makes the worse results more likely.
 */
const fmt = n => (n > 0 ? `+${n}` : String(n));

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
  const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, "spirit"), mods, 1, actor);
  await postRoll({ actor, mode: "trait", subtitle: "Fear check", res, tn: 4, outcome: { type: "fear", name: nameOf(actor), actorUuid: actor.uuid, mod } });
}

async function fearTable(message) {
  const f = message.flags?.[ID]?.fear ?? message.flags?.[ID]?.state?.outcome;
  if (!f?.actorUuid || !game.user.isGM) return;
  const actor = await actorFromUuid(f.actorUuid);
  const bonus = -(Number(f.mod) || 0);
  const roll = await new Roll(`1d20${bonus ? ` ${bonus > 0 ? "+" : "-"} ${Math.abs(bonus)}` : ""}`).evaluate();
  let table = null;
  try { const id = game.settings.get(ID, "fearTable"); if (id) table = await fromUuid(id); } catch { /* none set */ }
  const speaker = ChatMessage.getSpeaker({ actor });
  if (table) { const drawn = await table.draw({ roll, displayChat: true }); await message.setFlag(ID, "fearRolled", true); await applyFearResult(actor, drawn?.results ?? []); return; }
  else await roll.toMessage({ speaker, flavor: `Fear Table for ${actor?.name ?? "the character"}${bonus ? ` (Fear ${fmt(f.mod)}, so ${fmt(bonus)} on the table)` : ""}. Choose a Fear table in the WildCard settings to have it looked up for you.` });
  await message.setFlag(ID, "fearRolled", true);
}

export function registerFear() {
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (!message.flags?.[ID]?.fear && message.flags?.[ID]?.state?.outcome?.type !== "fear") return;
    for (const btn of html.querySelectorAll("[data-wc-fear]")) {
      if (!game.user.isGM) { btn.remove(); continue; }
      if (message.flags[ID].superseded && !message.flags[ID].fearRolled) { btn.disabled = true; btn.textContent = "Rerolled below"; continue; }
      if (message.flags[ID].fearRolled) { btn.disabled = true; btn.textContent = "Fear Table rolled"; continue; }
      btn.addEventListener("click", async ev => {
        ev.preventDefault(); btn.disabled = true;
        try { await fearTable(message); } catch (e) { console.error("WildCard | Fear Table failed", e); btn.disabled = false; }
      });
    }
  });
}
