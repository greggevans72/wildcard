import { SWADE } from "./swade.js";
import { ID, esc, modSum, sign, actorOf, fa, ICON, supersede, aceNum, BENNY_SM_I } from "./util.js";
import { powerDamageReduction, casterTokenFor } from "./power-status.js";

/* ---------- Damage ---------- */
/** Rebuilds the damage card from its saved state, so a GM adjustment can redraw it. */
export function buildDamageContent(d) {
  const adjSum = modSum(d.adj);
  const final = d.rolled + adjSum;
  const each = !!d.each;
  const rows = [];
  for (const t of d.targets) {
    const tActor = actorOf(t.uuid);
    if (!tActor) continue;
    const cover = Number(t.cover) || 0, reduce = Number(t.reduce) || 0, prone = t.prone ? 4 : 0;
    const tFinal = Math.max(0, (each && t.rolled != null ? t.rolled : d.rolled) + adjSum - cover - reduce - prone);
    const r = SWADE.resolveDamage(tActor, tFinal, d.ap, 0, d.heavy);
    const soakable = r.wounds > 0 && !SWADE.isVehicle(tActor) && SWADE.isWildCard(tActor);
    // Nothing to apply or soak when the damage does not get past Toughness (a vehicle's Out of Control roll still needs Apply).
    const noEffect = r.kind === "none" && !r.ooc && !r.clearShaken;
    rows.push(`<div class="wc-target">
      <div><strong>${esc(t.name)}</strong><span class="wc-sub">${each || cover || reduce || prone ? `<b>${tFinal}</b> damage${cover ? ` (cover -${cover})` : ""}${prone ? " (prone -4)" : ""}${reduce ? ` (${esc(t.reduceLabel ?? `-${reduce}`)})` : ""}. ` : ""}${esc(r.label)}</span></div>
      <span class="wc-btnrow">${noEffect ? `<span class="wc-noeffect">No effect</span>` : `
        ${soakable ? `<button type="button" class="wc-secondary wc-soak" data-wc-action="soak" data-wc-target="${esc(t.uuid)}" data-tooltip="Soak: spend a Benny and roll Vigor">${ICON.drop} Soak ${BENNY_SM_I}</button>` : ""}
        <button type="button" data-wc-action="apply" data-wc-target="${esc(t.uuid)}">Apply</button>`}
      </span>
    </div>`);
  }
  const chips = [...d.mods, ...(d.adj ?? [])].map(m => `<span class="wc-chip wc-mod">${esc(m.label)}${m.value ? " " + sign(m.value) : ""}</span>`).join("");
  const dice = (d.dice ?? []).map(x => `<div class="wc-dline wc-on"><span class="wc-dname">${(x.number ?? 1) > 1 ? x.number : ""}d${x.sides}</span><span>${diceVals(x)}${x.rolls.length > 1 ? ` = ${x.total}` : ""}</span>${!x.aced && x.rolls.length > (x.number ?? 1) ? "<em>exploded</em>" : ""}</div>`).join("");
  const perTarget = each ? d.targets.map(t => `<div class="wc-dline wc-on"><span class="wc-dname">${esc(t.name)}</span><span>${(t.dice ?? []).map(x => `${(x.number ?? 1) > 1 ? x.number : ""}d${x.sides}: ${diceVals(x)}`).join(" + ")} = ${t.rolled}</span></div>`).join("") : "";
  const detail = `<details class="wc-detail"><summary>Dice and modifiers</summary>
    <div class="wc-dline wc-on"><span class="wc-dname">Formula</span><span>${esc(d.formula)}</span></div>${each ? perTarget : dice}
    ${each ? "" : `<div class="wc-dline wc-on"><span class="wc-dname">Rolled</span><span>${d.rolled}${(d.adj ?? []).length ? ` ${modSum(d.adj) >= 0 ? "+" : "-"} ${Math.abs(modSum(d.adj))} (GM) = <strong>${final}</strong>` : ""}</span></div>`}
    ${each && (d.adj ?? []).length ? `<div class="wc-dline wc-on"><span class="wc-dname">GM</span><span>${adjSum >= 0 ? "+" : "-"} ${Math.abs(adjSum)} added to every roll</span></div>` : ""}
  </details>`;
  return `
  <div class="wc-card wc-damage">
    <div class="wc-head"><strong>${esc(d.name)}</strong><span class="wc-sub">Damage${d.ap ? `, AP ${d.ap}` : ""}${d.raises ? `, raise die added` : ""}${d.rerolled ? (d.free ? ", free reroll" : ", rerolled") : ""}</span><span class="wc-gm wc-gm-corner" role="button" tabindex="0" data-wc-action="gm" data-tooltip="GM only: add or subtract damage" aria-label="GM adjust damage"></span></div>
    ${each ? `<div class="wc-result"><span class="wc-verdict">Rolled separately for each target<small>${esc(d.formula)}</small></span></div>`
      : `<div class="wc-result"><span class="wc-total">${final}</span>
      <span class="wc-verdict">Damage<small>${esc(d.formula)}</small></span></div>`}
    ${chips ? `<div class="wc-chips">${chips}</div>` : ""}
    <div class="wc-targets">${rows.length ? rows.join("") : `<div class="wc-target">
      <div><strong>Selected token</strong><span class="wc-sub">Select a token on the map, then use these</span></div>
      <span class="wc-btnrow">
        <button type="button" class="wc-secondary wc-soak" data-wc-action="soak" data-wc-target="selected" data-tooltip="Soak: spend a Benny and roll Vigor">${ICON.drop} Soak ${BENNY_SM_I}</button>
        <button type="button" data-wc-action="apply" data-wc-target="selected">Apply</button>
      </span></div>`}</div>
    ${detail}
    <div class="wc-actions">${d.targets.length > 1 ? `<button type="button" class="wc-secondary wc-gm" data-wc-action="apply-all">Apply to all</button>` : ""}${d.src ? `<button type="button" class="wc-secondary wc-mini wc-gm" data-wc-action="reroll-dmg-free" data-tooltip="Free reroll (GM only, no Benny spent)" aria-label="Free reroll damage">${ICON.arrow}</button><button type="button" class="wc-secondary wc-mini" data-wc-action="reroll-dmg" data-tooltip="Reroll damage, spend a Benny" aria-label="Reroll damage with a Benny">${ICON.benny}</button>` : ""}<button type="button" class="wc-secondary wc-mini" data-wc-action="area" data-tooltip="Area damage: hit every token inside a template" aria-label="Area damage">${fa("bullseye")}</button></div>
  </div>`;
}

/**
 * Works out everything one damage roll needs (formula, modifiers, raise dice) and hands back rollOne(), which rolls it once.
 * Area damage calls rollOne() once per token when each token gets its own roll. Returns null (after a notice) when it cannot roll.
 */
export async function damageSetup(st, shotIdx, { benny = false } = {}) {
  const item = await fromUuid(st.itemUuid);
  const actor = await fromUuid(st.actorUuid);
  if (!item) { ui.notifications.error("WildCard: that weapon or power no longer exists."); return null; }

  let formula = String(item.system?.damage ?? "").trim();
  if (!formula) { ui.notifications.error(`WildCard: ${item.name} has no damage set.`); return null; }

  const shot = st.shots[shotIdx];
  // Breaking things (SWADE): no bonus damage from raises, and damage dice don't Ace.
  const raises = st.object ? 0 : shot && shot.total >= st.tn ? Math.floor((shot.total - st.tn) / 4) : 0;

  const mods = [...(st.dmgMods ?? [])];
  if (st.object) mods.push({ label: "Inanimate object: no Aces or raise bonus", value: 0 });
  if (benny) {
    if (!actor?.isOwner) return null;
    if (!(await SWADE.spendBenny(actor))) return null;
    if (SWADE.hasEdge(actor, "no-mercy")) mods.push({ label: "No Mercy", value: 2 });
  }
  // A melee or thrown weapon's own damage die is limited by the user's Strength die (Str d4 with Str+d8 rolls d4+d4).
  const cap = actor ? SWADE.strDamageCap(actor, item, st.kind) : 0;
  if (cap) {
    let capped = false;
    formula = formula.replace(/(\d*)d(\d+)/gi, (m, n, sides) => { if (Number(sides) <= cap) return m; capped = true; return `${n}d${cap}`; });
    if (capped) mods.push({ label: `Strength d${cap} limits the weapon's die`, value: 0 });
  }

  formula = Roll.replaceFormulaData(formula, actor ? SWADE.damageData(actor) : {}, { missing: "0" }); // @str etc.
  if (!st.object) formula = formula.replace(/(\d*d\d+)(?![\dxXkKdD])/g, "$1x"); // dice ace
  else formula = formula.replace(/(\d*d\d+)x\d*/gi, "$1"); // breaking things: no Aces, even on a die from @str that SWADE writes as "1d8x"

  const wd = SWADE.weaponDamageMod(item);
  if (wd) mods.push({ label: "Weapon", value: wd });
  if (actor) mods.push(...SWADE.effectMods(actor, ["damage"]).filter(m => typeof m.value === "number"));
  // Smite on this weapon: +2 damage (+4 with a raise).
  const smite = actor ? SWADE.powerFx(actor, "smite").find(p => p.weaponId === item.id) : null;
  if (smite) mods.push({ label: "Smite", value: Number(smite.bonus) || 2 });
  // Joker: +2 to damage rolls for the round, on top of (not instead of) Dead Shot/Mighty Blow's doubling below.
  if (actor && SWADE.hasJoker(actor)) mods.push({ label: "Joker", value: 2 });
  const bonus = modSum(mods);
  if (raises) {
    const n = Number(item.system?.bonusDamageDice) || 1, d = Number(item.system?.bonusDamageDie) || 6;
    formula += ` + ${n}d${d}x`;
  }
  if (bonus) formula += ` ${bonus > 0 ? "+" : "-"} ${Math.abs(bonus)}`;

  const rollOne = async () => {
    let roll;
    try { roll = await new Roll(formula).evaluate(); }
    catch (e) { ui.notifications.error(`WildCard: can't read damage "${item.system?.damage}" on ${item.name}.`); return null; }
    // Dead Shot (ranged) and Mighty Blow (melee): double the damage of the first successful attack of the round when the attacker
    // holds a Joker.
    let total = roll.total, doubled = null;
    if (actor && SWADE.hasJoker(actor)) {
      const edge = st.kind === "ranged" ? ["dead-shot", "Dead Shot"] : st.kind === "melee" ? ["mighty-blow", "Mighty Blow"] : null;
      if (edge && SWADE.hasEdge(actor, edge[0]) && await firstHitThisRound(actor, st.attackKey)) { total = roll.total * 2; doubled = `${edge[1]} (Joker): damage doubled`; }
    }
    return { roll, total, doubled };
  };
  return { item, actor, mods, raises, ap: Number(item.system?.ap) || 0, heavy: !!item.system?.isHeavyWeapon, rollOne };
}

/**
 * Dead Shot and Mighty Blow double only the first successful attack of a round. The first attack (card and shot, or Sweep) whose
 * damage is rolled in a round is remembered on the attacker; a reroll or re-aim of that same damage still doubles, a later attack
 * doesn't. Outside a started combat there is no round to count, so it always doubles.
 */
async function firstHitThisRound(actor, key) {
  const c = game.combat;
  if (!c?.started || !key) return true;
  const round = `${c.id}:${c.round}`;
  const f = actor.getFlag(ID, "jokerHit");
  if (f?.round === round) return f.key === key;
  if (actor.isOwner) await actor.setFlag(ID, "jokerHit", { round, key });
  return true;
}

export const diceOf = roll => roll.dice.map(t => { const rs = t.results.map(r => r.result); return { sides: t.faces, number: t.number, rolls: rs, aced: t.results.map(r => !!r.exploded), total: rs.reduce((x, y) => x + y, 0) }; });
/** A damage die's results, Aces marked. Cards from earlier versions have no `aced` list, so they keep the "exploded" note. */
const diceVals = x => x.aced ? x.rolls.map((n, i) => aceNum(n, x.aced[i])).join(" + ") : esc(x.rolls.join(" + "));

/**
 * Roll damage and post the card. area = { targets, each }: aim it at those tokens instead of the attack's targets, and with each = true
 * roll separately for every one of them, all on this one card.
 */
export async function rollDamage(message, shotIdx, { benny = false, free = false, area = null } = {}) {
  const mf = message.flags[ID];
  const st = mf.kind === "damage" ? mf.dmg.src : mf.state;
  if (mf.kind === "damage") shotIdx = st.shotIdx;
  // Which attack this damage belongs to (Dead Shot and Mighty Blow count the round's first): the attack card and shot, a Sweep's
  // shared roll, or, kept on the damage card, the attack it came from.
  const attackKey = st.attackKey ?? (st.sweepGroup ? `${st.sweepGroup}:${shotIdx}` : message.id ? `${message.id}:${shotIdx}` : foundry.utils.randomID());
  if (free && !game.user.isGM && !game.settings.get(ID, "playerFreeReroll")) { ui.notifications.warn("WildCard: free rerolls are GM only at this table."); return; }
  const setup = await damageSetup({ ...st, attackKey }, shotIdx, { benny });
  if (!setup) return;
  const { item, actor, ap } = setup;

  let targets = area?.targets ?? st.targets;
  if (!targets?.length) targets = [...game.user.targets].map(t => ({ uuid: t.document.uuid, name: t.name }));
  // A power's damage is reduced on targets with Arcane Protection (against a hostile caster) or Intangibility's raise.
  const casterTok = casterTokenFor(actor, targets[0]?.uuid);
  targets = targets.map(t => {
    const red = powerDamageReduction(item, casterTok, t.uuid);
    return { uuid: t.uuid, name: t.name, ...(t.cover ? { cover: t.cover } : {}), ...(t.prone ? { prone: true } : {}), ...(red ? { reduce: red.value, reduceLabel: red.label } : {}) };
  });
  const each = !!area?.each && targets.length > 1;

  const results = [];
  for (let i = 0; i < (each ? targets.length : 1); i++) {
    const r = await setup.rollOne();
    if (!r) return;
    results.push(r);
  }
  const main = results[0];
  const mods = [...setup.mods];
  const doubled = results.find(r => r.doubled)?.doubled;
  if (doubled) mods.push({ label: doubled, value: 0 });

  const d = {
    src: { dmgMods: st.dmgMods ?? [], itemUuid: st.itemUuid, actorUuid: st.actorUuid, kind: st.kind, tn: st.tn, shots: st.shots, object: !!st.object, targets: area?.targets ? targets : st.targets, shotIdx, attackKey },
    rerolled: benny || free, free, name: item.name, ap, raises: setup.raises, heavy: setup.heavy, formula: main.roll.formula, rolled: main.total, mods, adj: [], each,
    targets: targets.map((t, i) => each ? { ...t, rolled: results[i].total, dice: diceOf(results[i].roll) } : t),
    dice: diceOf(main.roll)
  };
  const created = await ChatMessage.create({
    content: buildDamageContent(d), rolls: results.map(r => r.roll),
    speaker: ChatMessage.getSpeaker({ actor }),
    flags: { [ID]: { kind: "damage", dmg: d, total: main.total, ap, applied: [], soaking: [], ...((benny || free) && mf.tplUuid ? { tplUuid: mf.tplUuid } : {}) } }
  });
  if ((benny || free) && mf.kind === "damage") await supersede(message);
  return created;
}

/** A damage card for damage worked out elsewhere (a vehicle Critical Hit passing damage to a crew member, a Damage Field). No reroll. */
export function postFixedDamage({ name, rolled, ap = 0, heavy = false, formula = "", targets = [], dice = [] }) {
  const d = { src: null, rerolled: false, name, ap, raises: 0, heavy, formula, rolled, mods: [], adj: [], each: false, targets, dice };
  return ChatMessage.create({ content: buildDamageContent(d), speaker: { alias: "WildCard" }, flags: { [ID]: { kind: "damage", dmg: d, total: rolled, ap, applied: [], soaking: [] } } });
}

/** Roll a weapon's damage without an attack roll first ("Damage only" in the attack dialog). */
export function rollDamageDirect({ actor, item, kind, targets = [], raise = false, mod = 0, object = false, dmgMods = [] }) {
  const st = {
    itemUuid: item.uuid, actorUuid: actor.uuid, kind, tn: 4, shots: [{ base: raise ? 8 : 4, total: raise ? 8 : 4 }], object,
    targets: targets.map(t => ({ uuid: t.uuid, name: t.name })), dmgMods: [...dmgMods, ...(mod ? [{ label: "Other", value: mod }] : [])]
  };
  return rollDamage({ flags: { [ID]: { state: st } } }, 0);
}

