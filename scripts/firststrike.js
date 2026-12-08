import { SWADE } from "./swade.js";
import { esc, nameOf } from "./util.js";
import { pickIndex } from "./roll.js";
import { rollAttack } from "./flows.js";

/**
 * First Strike: once per round, a free Fighting attack against a foe who moves adjacent. Improved First Strike: against up to
 * three foes per round, one attack each. The GM's client notices the move and posts a card with a button for the player (or GM)
 * who owns the hero.
 */
const FLAG = "firstStrike";
// Last known position of every token, kept by the GM's own client. preUpdateToken only fires on the client that
// requested the move (the mover's own, usually a player's), so it cannot supply the GM's "where it came from" —
// this map is filled from updateToken instead, which every connected client (the GM included) receives.
const lastPos = new Map();
// A holder in any of these states can't make the free attack at all.
const HOLDER_OUT = ["defeated", "dead", "incapacitated", "shaken", "stunned"];
// A mover in any of these states isn't meaningfully "moving" under its own power (a token being repositioned
// by the GM, say); Shaken and Stunned are deliberately not here, since a Shaken or Stunned creature can still be
// moved into melee range and still presents an opportunity.
const MOVER_OUT = ["defeated", "dead", "incapacitated"];

const rect = d => ({ x: d.x, y: d.y, width: d.width, height: d.height });
const centre = (scene, r) => ({ x: r.x + (r.width * scene.grid.size) / 2, y: r.y + (r.height * scene.grid.size) / 2 });

/** Same test as SWADE.isAdjacent, but for plain positions so a token's old spot can be checked. */
function touching(scene, a, b) {
  try {
    const d = scene.grid.measurePath([centre(scene, a), centre(scene, b)], {})?.distance;
    if (d == null) return false;
    const w = r => Math.max(Number(r.width) || 1, Number(r.height) || 1);
    return d <= scene.grid.distance * (0.5 * (w(a) + w(b)) + 0.5) + 0.01;
  } catch { return false; }
}

const statusIn = (a, list) => !!a && list.some(s => a.statuses?.has?.(s));
/** A melee weapon: uses Fighting, or has no range and isn't a shooting or throwing weapon. */
const isMelee = w => {
  const trait = SWADE.weaponTrait(w);
  if (/fight/i.test(trait)) return true;
  const hasRange = !!String(w.system?.range ?? "").replace(/[\s0/]/g, "");
  return !hasRange && !/shoot|throw|pilot|gunn/i.test(trait);
};
const meleeWeapons = actor => actor.items.filter(i => i.type === "weapon" && isMelee(i));
const hasImproved = a => SWADE.hasEdge(a, "improved-first-strike");

/** This round's free attacks so far: { count, foes } (foes: the movers' token uuids). */
function thisRound(actor) {
  const c = game.combat, f = actor.getFlag("wildcard", FLAG);
  if (!(c && f && f.combat === c.id && f.round === c.round)) return { count: 0, foes: [] };
  return { count: Number(f.count) || 1, foes: Array.isArray(f.foes) ? f.foes : [] };
}
/** No free attack left against this mover: First Strike once a round; Improved, three a round and one per foe. */
function usedThisRound(actor, moverUuid = null) {
  const r = thisRound(actor);
  if (!hasImproved(actor)) return r.count >= 1;
  return r.count >= 3 || (!!moverUuid && r.foes.includes(moverUuid));
}

async function offer(holder, mover) {
  const actor = holder.actor;
  const rule = hasImproved(actor) ? "Improved First Strike: a free Fighting attack against up to three foes a round, one each" : "First Strike: one free Fighting attack, once per round";
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ token: holder }),
    content: `<div class="wc-card wc-note"><strong>${esc(nameOf(actor))}</strong>
      <span class="wc-sub">${esc(mover.name)} moved next to ${esc(nameOf(actor))}. ${rule}.</span>
      <div class="wc-actions"><button type="button" data-wc-fs="1">First Strike on ${esc(mover.name)}</button></div></div>`,
    flags: { wildcard: { firstStrike: { holder: holder.uuid, mover: mover.uuid } } }
  });
}

async function use(message, btn) {
  const f = message.flags?.wildcard?.firstStrike;
  const holder = await fromUuid(f.holder), mover = await fromUuid(f.mover), actor = holder?.actor;
  if (!actor || !mover) return ui.notifications.warn("WildCard: that token is gone.");
  if (!actor.isOwner) return ui.notifications.warn("WildCard: only the owner of this character can use First Strike.");
  if (usedThisRound(actor, mover.uuid)) return ui.notifications.warn(hasImproved(actor) ? `WildCard: no Improved First Strike left against ${mover.name} this round.` : "WildCard: First Strike was already used this round.");
  const weapons = meleeWeapons(actor);
  if (!weapons.length) return ui.notifications.warn(`WildCard: ${nameOf(actor)} has no Fighting weapon.`);
  let weapon = weapons[0];
  if (weapons.length > 1) {
    const i = await pickIndex("First Strike", weapons.map(w => w.name), "Weapon");
    if (i == null) return;
    weapon = weapons[i];
  }
  btn.disabled = true;
  try { mover.object?.setTarget(true, { releaseOthers: true, groupSelection: false }); } catch { /* not on canvas */ }
  // Mark the round's use only once the attack actually happens, so cancelling the weapon-pick or roll dialog
  // doesn't burn First Strike for the round. rollAttack() resolves to the created card, or undefined if cancelled.
  const posted = await rollAttack(actor, weapon, { subtitle: "First Strike (free attack)" });
  if (posted) {
    const r = thisRound(actor);
    await actor.setFlag("wildcard", FLAG, { combat: game.combat?.id ?? null, round: game.combat?.round ?? 0, count: r.count + 1, foes: [...r.foes, mover.uuid] });
  }
  else btn.disabled = false;
}

/** Seed lastPos with every token's current position: on scene load, and for a token created mid-scene. */
function seed(scene) { for (const t of scene?.tokens ?? []) lastPos.set(t.id, rect(t)); }

export function registerFirstStrike() {
  Hooks.on("canvasReady", () => seed(canvas.scene));
  Hooks.on("createToken", doc => lastPos.set(doc.id, rect(doc)));
  Hooks.on("deleteToken", doc => lastPos.delete(doc.id));

  Hooks.on("updateToken", async (doc, changes) => {
    try {
      if (!("x" in changes || "y" in changes)) return;
      // The "now" position is built from the update's own changes merged onto the document, not trusted from
      // the live document alone: on some Foundry builds doc.x/doc.y can still read as the pre-move position
      // when this hook fires.
      const now = { ...rect(doc), ...changes };
      const old = lastPos.get(doc.id) ?? now; // no prior position on record: nothing to compare, so no trigger
      lastPos.set(doc.id, now);
      if (!game.settings.get("wildcard", "firstStrike")) return;
      if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
      const combat = game.combat;
      if (old === now || !combat?.started || (combat.scene && combat.scene.id !== doc.parent?.id) || statusIn(doc.actor, MOVER_OUT)) return;
      const scene = doc.parent;
      for (const t of scene.tokens) {
        if (t.id === doc.id || !t.actor || t.disposition * doc.disposition !== -1) continue;
        if (statusIn(t.actor, HOLDER_OUT) || !(SWADE.hasEdge(t.actor, "first-strike") || hasImproved(t.actor))) continue;
        if (!combat.combatants.some(c => c.tokenId === t.id) || usedThisRound(t.actor, doc.uuid)) continue;
        if (touching(scene, old, rect(t)) || !touching(scene, now, rect(t))) continue;
        if (!meleeWeapons(t.actor).length) continue;
        await offer(t, doc);
      }
    } catch (e) { console.warn("WildCard | First Strike check failed", e); }
  });

  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (!message.flags?.wildcard?.firstStrike) return;
    for (const btn of html.querySelectorAll("[data-wc-fs]")) {
      btn.addEventListener("click", async () => {
        try { await use(message, btn); } catch (e) { console.error("WildCard | First Strike failed", e); btn.disabled = false; }
      });
    }
  });
}
