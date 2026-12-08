import { SWADE } from "./swade.js";
import { esc, nameOf } from "./util.js";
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

async function attributeCheck(actor, attr, title, extra = [], { ignoreWounds = false, skipLabel = null } = {}) {
  let mods = [...SWADE.traitMods(actor, { attr })];
  if (ignoreWounds) mods = mods.filter(m => !/wound/i.test(m.label));
  if (skipLabel) mods = mods.filter(m => m.label !== skipLabel);
  mods.push(...extra.filter(m => m.value));
  const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, attr), mods, 1, actor);
  await postRoll({ actor, mode: "trait", subtitle: title, res, tn: 4 });
  return levelOf(res);
}

const bonus = (actor, path) => Number(foundry.utils.getProperty(actor, path)) || 0;
const say = text => ui.notifications.info(text);
const note = (actor, text) => ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<div class="wc-card wc-note"><strong>${esc(nameOf(actor))}</strong><span class="wc-sub">${esc(text)}</span></div>` });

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
          if (lvl >= 1) { await effect.delete(); say(`${nameOf(actor)} is no longer Shaken.`); failed = false; }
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
        window: { title: `${nameOf(actor)}: Shaken` }, classes: ["wildcard"],
        content: `<p>${esc(nameOf(actor))} is Shaken. ${failed ? "The roll failed. Accept it, or spend a Benny to recover." : "Roll Spirit to recover?"}</p>`,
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
  if (lvl < 1) return say(`${nameOf(actor)} remains Stunned.`);
  // SWADE's Stunned effect carries Vulnerable, so it goes with it. The rule keeps the character Vulnerable after recovering: until
  // the end of their next turn (SWADE's usual Vulnerable), or with a raise, until the end of this turn.
  await effect.delete();
  let ends = lvl === 1 ? "next" : "this";
  try {
    await SWADE.setStatus(actor, "vulnerable", true);
    if (lvl >= 2) {
      const v = actor.effects.find(e => e.statuses?.has("vulnerable"));
      const turn = game.combat?.started ? game.combat.combatant : null;
      if (v && turn?.actor && (turn.actor.uuid === actor.uuid || turn.actorId === actor.id)) await v.setFlag("wildcard", "endsTurn", turn.id);
      else if (v) { await v.delete(); ends = null; }
    }
  } catch (e) { console.warn("WildCard | couldn't set Vulnerable after Stunned", e); }
  say(ends === "next" ? `${nameOf(actor)} is no longer Stunned, but stays Vulnerable until the end of their next turn.`
    : ends === "this" ? `${nameOf(actor)} is no longer Stunned, and Vulnerable only until the end of this turn.`
    : `${nameOf(actor)} is no longer Stunned or Vulnerable.`);
}

/** Vulnerable that lasts "until the end of this turn" (a raise on the Stunned roll): taken off when that combatant's turn ends. */
function endTurnEffects(combat, prior) {
  const c = combat.combatants.get(prior?.combatantId);
  const actor = c?.actor;
  if (!actor) return;
  const gone = actor.effects.filter(e => e.flags?.wildcard?.endsTurn === c.id).map(e => e.id);
  if (gone.length) actor.deleteEmbeddedDocuments("ActiveEffect", gone).catch(e => console.warn("WildCard | couldn't end a turn's effect", e));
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
    return say(`${nameOf(actor)} has bled out and dies.`);
  }
  if (lvl === 1) return say(`${nameOf(actor)} is still bleeding out, but hangs on.`);
  await effect.delete();
  say(`${nameOf(actor)} stabilizes and is no longer Bleeding Out.`);
}

/**
 * Power statuses that are shaken off at the end of each of the victim's turns (Blind, Lower Trait, Sloth, Intangibility on an
 * unwilling target). They last one round, so SWADE calls this as each turn ends: Vigor (Blind) or Spirit, -2 if the casting
 * used Strong. A raise ends it; a success ends it or, for Blind -4 and a two-step Lower, takes it one step down; a failure asks,
 * like Shaken: accept, or spend a Benny to roll again. A status without a shake-off (a willing Intangibility) gets SWADE's prompt.
 */
export async function shakeOff(effect) {
  const actor = effect.parent, p = effect.flags?.wildcard?.power;
  if (!actor) return;
  if (!p?.shake) return effect.promptEffectDeletion ? effect.promptEffectDeletion() : effect.delete();
  const attr = p.shake === "vigor" ? "vigor" : "spirit";
  const Attr = attr === "vigor" ? "Vigor" : "Spirit";
  const extra = p.choice?.strong ? [{ label: "Strong", value: -2 }] : [];
  for (;;) {
    // The roll to shake an effect off doesn't suffer that effect's own penalty (Blind's -2 is to things that need sight).
    const lvl = await attributeCheck(actor, attr, `${Attr} to shake off ${effect.name}`, extra, { skipLabel: effect.name });
    if (lvl >= 2) { await effect.delete(); return say(`${nameOf(actor)} shook off ${effect.name}.`); }
    if (lvl === 1) return stepDown(effect, actor, p);
    const pick = await foundry.applications.api.DialogV2.wait({
      window: { title: `${nameOf(actor)}: ${effect.name}` }, classes: ["wildcard"],
      content: `<p>${esc(nameOf(actor))} failed to shake off ${esc(effect.name)}. Accept it, or spend a Benny to roll again.</p>`,
      buttons: [
        { action: "accept", label: "Accept result", icon: "fa-solid fa-check", default: true },
        { action: "benny", label: "Spend a Benny", icon: "wc-benny-i" }
      ],
      rejectClose: false
    });
    if (pick === "benny" && await SWADE.spendBenny(actor)) continue;
    await effect.resetDuration();
    return say(`${nameOf(actor)} is still affected by ${effect.name}.`);
  }
}

/** A shake-off success: Blind -4 becomes -2 and a two-step Lower becomes one step; anything else ends. */
async function stepDown(effect, actor, p) {
  const changes = effect.system?.changes ?? [];
  if (p.swid === "blind" && Number(p.penalty) > 2) {
    await effect.update({ name: "Blinded (-2)", "system.changes": changes.map(c => ({ ...c, value: "-2" })), "flags.wildcard.power.penalty": 2 });
  } else if (p.swid === "boostlower-trait" && Number(p.steps) > 1) {
    await effect.update({ name: effect.name.replace(/\(-\d+ steps?\)/, "(-1 step)"), "system.changes": changes.map(c => ({ ...c, value: "-2" })), "flags.wildcard.power.steps": 1 });
  } else {
    await effect.delete();
    return say(`${nameOf(actor)} shook off ${effect.name}.`);
  }
  await effect.resetDuration();
  say(`${nameOf(actor)} shook off part of it: now ${effect.name}.`);
}

/** Replace SWADE's callbacks with ours. Skipped if the setting is off or SWADE doesn't expose the registry. */
export function registerEffectRolls() {
  Hooks.on("combatTurnChange", (combat, prior) => {
    if (game.users.activeGM?.isSelf) endTurnEffects(combat, prior);
  });
  try {
    // WildCard's own shake-off statuses always need their roll (SWADE has none for them), whatever the setting below.
    const shakers = game.swade?.effectCallbacks;
    if (shakers?.set) for (const id of ["wc-blinded", "wc-lower", "wc-sloth", "wc-intangible"]) shakers.set(id, shakeOff);
    if (!game.settings.get("wildcard", "ownEffectRolls")) return;
    const reg = game.swade?.effectCallbacks;
    if (!reg?.set) return console.warn("WildCard | SWADE effect callbacks not found; SWADE's own Shaken, Stunned and Bleeding Out rolls stay in place.");
    reg.set("shaken", removeShaken);
    reg.set("stunned", removeStunned);
    reg.set("bleeding-out", bleedOut);
  } catch (e) { console.warn("WildCard | couldn't register effect rolls", e); }
}
