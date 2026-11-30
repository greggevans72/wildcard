import { SWADE } from "./swade.js";
import { esc } from "./util.js";
import { rollPool } from "./roll.js";
import { postRoll } from "./cards.js";

/**
 * SWADE calls a registered callback when a status that needs a roll comes due (Shaken, Stunned, Bleeding Out).
 * SWADE's own version posts SWADE's roll card. These replace it with WildCard's roll and card, keeping SWADE's rules.
 * Result levels: -1 critical failure, 0 failure, 1 success, 2+ raise.
 */
const levelOf = (res) => {
  if (res.crit) return -1;
  const t = res.shots[0].total;
  return t < 4 ? 0 : 1 + Math.floor((t - 4) / 4);
};

async function attributeCheck(actor, attr, title, extra = [], { ignoreWounds = false } = {}) {
  let mods = [...SWADE.traitMods(actor, { attr })];
  if (ignoreWounds) mods = mods.filter(m => !/wound/i.test(m.label));
  mods.push(...extra.filter(m => m.value));
  const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, attr), mods, 1, actor);
  await postRoll({ actor, mode: "trait", subtitle: title, res, tn: 4 });
  return levelOf(res);
}

const bonus = (actor, path) => Number(foundry.utils.getProperty(actor, path)) || 0;
const say = text => ui.notifications.info(text);
const note = (actor, text) => ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<div class="wc-card wc-note"><strong>${esc(actor.name)}</strong><span class="wc-sub">${esc(text)}</span></div>` });

async function removeShaken(effect) {
  const actor = effect.parent;
  if (!actor || actor.type === "vehicle") return;
  let failed = false, accepted = false;
  while (actor.effects.has(effect.id)) {
    await new Promise(resolve => {
      let processed = false;
      const done = fn => async () => { processed = true; try { await fn(); } finally { resolve(); } };
      const buttons = failed ? [] : [{
        action: "roll", label: "Roll Spirit", icon: "fa-solid fa-dice-d6", default: true,
        callback: done(async () => {
          const lvl = await attributeCheck(actor, "spirit", "Spirit test to remove Shaken", [{ label: "Unshake bonus", value: bonus(actor, "system.attributes.spirit.unShakeBonus") }]);
          if (lvl >= 1) { await effect.delete(); say(`${actor.name} is no longer Shaken.`); failed = false; }
          else failed = true;
        })
      }];
      if (failed) {
        buttons.push(
          { action: "accept", label: "Accept result", icon: "fa-solid fa-check", callback: done(async () => { failed = false; accepted = true; await effect.resetDuration(); }) },
          { action: "benny", label: "Spend a Benny", icon: "wc-benny-i", callback: done(async () => { failed = false; if (await SWADE.spendBenny(actor)) { await effect.delete(); await note(actor, "Spent a Benny. No longer Shaken."); } else failed = true; }) }
        );
        if (game.user.isGM) buttons.push({ action: "gmBenny", label: "Spend a GM Benny", icon: "wc-benny-i wc-benny-gm", callback: done(async () => { failed = false; if ((await game.user.spendBenny()) !== false) { await effect.delete(); await note(actor, "The GM spent a Benny. No longer Shaken."); } else { failed = true; ui.notifications.warn("The GM has no Bennies left."); } }) });
      }
      foundry.applications.api.DialogV2.wait({
        window: { title: `${actor.name}: Shaken` }, classes: ["wildcard"],
        content: `<p>${esc(actor.name)} is Shaken. ${failed ? "The roll failed. Accept it, or spend a Benny to recover." : "Roll Spirit to recover?"}</p>`,
        buttons, rejectClose: false,
        close: async () => { if (!processed) { await effect.resetDuration(); accepted = true; resolve(); } }
      });
    });
    if (accepted) return;
  }
}

async function removeStunned(effect) {
  const actor = effect.parent;
  if (!actor) return;
  const lvl = await attributeCheck(actor, "vigor", "Vigor test to remove Stunned", [{ label: "Unstun bonus", value: bonus(actor, "system.attributes.vigor.unStunBonus") }]);
  if (lvl < 1) return say(`${actor.name} remains Stunned.`);
  await effect.delete();
  if (lvl >= 2) { try { await SWADE.setStatus(actor, "vulnerable", false); } catch (e) { console.warn("WildCard | couldn't remove Vulnerable", e); } }
  say(lvl === 1 ? `${actor.name} is no longer Stunned, but is still Vulnerable.` : `${actor.name} is no longer Stunned or Vulnerable.`);
}

async function bleedOut(effect) {
  const actor = effect.parent;
  if (!actor) return;
  const b = foundry.utils.getProperty(actor, "system.attributes.vigor.bleedOut") ?? {};
  const lvl = await attributeCheck(actor, "vigor", "Vigor test: Bleeding Out", [{ label: "Bleed out modifier", value: Number(b.modifier) || 0 }], { ignoreWounds: !!b.ignoreWounds });
  if (lvl < 1) {
    // Dead: clear temporary effects, set the defeated overlay, mark any combatants defeated.
    try { await actor.deleteEmbeddedDocuments("ActiveEffect", actor.effects.filter(e => e.isTemporary).map(e => e.id)); } catch { /* none */ }
    try { await SWADE.setStatus(actor, SWADE.deadId(), true); } catch (e) { console.warn("WildCard | defeated overlay failed", e); }
    for (const t of actor.getActiveTokens()) { try { if (t.combatant) await t.combatant.update({ defeated: true }); } catch { /* not in combat */ } }
    return say(`${actor.name} has bled out and dies.`);
  }
  if (lvl === 1) return say(`${actor.name} is still bleeding out, but hangs on.`);
  await effect.delete();
  say(`${actor.name} stabilizes and is no longer Bleeding Out.`);
}

/** Replace SWADE's callbacks with ours. Skipped if the setting is off or SWADE doesn't expose the registry. */
export function registerEffectRolls() {
  try {
    if (!game.settings.get("wildcard", "ownEffectRolls")) return;
    const reg = game.swade?.effectCallbacks;
    if (!reg?.set) return console.warn("WildCard | SWADE effect callbacks not found; SWADE's own Shaken, Stunned and Bleeding Out rolls stay in place.");
    reg.set("shaken", removeShaken);
    reg.set("stunned", removeStunned);
    reg.set("bleeding-out", bleedOut);
  } catch (e) { console.warn("WildCard | couldn't register effect rolls", e); }
}
