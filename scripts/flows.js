import { SWADE } from "./swade.js";
import { esc, nameOf } from "./util.js";
import { askMods, rollPool, extraCritCheck } from "./roll.js";
import { postRoll, rollDamageDirect, aimTemplate, withGang } from "./cards.js";
import { quickOptions } from "./quickmods.js";
import { powerSpec, powerEffectsOn, makePowerFx, askPowerChoice, rollResistance, castingPenalties, empathyMods } from "./power-status.js";

/** The full "click, choose modifiers, roll, post" flows. Shared by character sheets and vehicle crew. */

const targetsNow = () => [...game.user.targets].map(t => ({ uuid: t.document.uuid, name: t.name, actor: t.actor }));
const attrOf = skill => skill?.system?.attribute || "";
const wild = actor => SWADE.isWildCard(actor);
/** Group rolls: an Extra may roll a Wild Die like a Wild Card (SWADE Group Roll). Offered only to Extras, if the setting is on. */
const groupOffer = actor => {
  try { return !wild(actor) && game.settings.get("wildcard", "groupRolls"); } catch { return false; }
};
const groupNote = (r) => r.group ? ["Group roll: this Extra rolled a Wild Die"] : [];
/**
 * Running (-2 to every trait roll that turn) and, for ranged attacks, an Unstable Platform (-2: firing from a moving vehicle or mount).
 * Steady Hands ignores the Unstable Platform and makes running only -1.
 */
const situational = (actor, kind) => {
  const steady = SWADE.hasEdge(actor, "steady-hands");
  const out = [{ cat: "situation", label: "Ran", value: steady ? -1 : -2, hint: steady ? "ran this turn (Steady Hands: -1 instead of -2)" : "ran this turn" }];
  if (kind === "ranged") out.push(steady
    ? { cat: "situation", label: "Unstable Platform", value: 0, flag: "unstable", hint: "Steady Hands: no penalty" }
    : { cat: "situation", label: "Unstable Platform", value: -2, hint: "firing from a moving vehicle or mount" });
  return out;
};

/* ---------- Skills and attributes ---------- */
/**
 * `outcome`: what the roll is for, shown on its card (a vehicle's Maneuver Check). A Test replaces it.
 * `skill` may be null for an unskilled roll (d4-2); `name` then names the skill being attempted.
 */
export async function rollSkill(actor, skill, { mods = [], outcome = null, name = null } = {}) {
  const label = skill?.name ?? (name ? `${name} (unskilled)` : "Unskilled");
  const targets = targetsNow();
  const auto = [...SWADE.traitMods(actor, { skill, attr: attrOf(skill) }), ...mods, ...empathyMods(actor, skill?.name ?? name, targets)];
  // A Test (SWADE): with one token targeted, the skill can be used against it. The target resists with the skill's linked attribute.
  const tgt = targets.length === 1 && targets[0].actor && !SWADE.isVehicle(targets[0].actor) ? targets[0] : null;
  const resist = attrOf(skill) || "smarts";
  const resistLabel = resist[0].toUpperCase() + resist.slice(1);
  const testOpt = tgt ? [{ cat: "target", label: `Test ${tgt.name}`, value: 0, flag: "test", hint: `${tgt.name} resists with ${resistLabel}; a win makes them Distracted or Vulnerable` }] : [];
  const r = await askMods({ title: `${nameOf(actor)}: ${label}`, kind: "trait", auto, group: groupOffer(actor), options: [...situational(actor, "trait"), ...testOpt, ...quickOptions(actor, "skill", skill?.name ?? name ?? "")] });
  if (!r) return;
  if (tgt && (r.flags ?? []).includes("test")) {
    // The target rolls first; its total is the TN to beat (at least 4).
    const ta = tgt.actor;
    const def = await rollPool(wild(ta), SWADE.attributeDie(ta, resist), SWADE.traitMods(ta, { attr: resist }), 1, ta);
    const defTotal = def.shots[0].total;
    await def.roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: ta }), flavor: `${tgt.name} resists ${nameOf(actor)}'s Test (${label}) with ${resistLabel}: ${defTotal}` });
    const res = await rollPool(wild(actor) || r.group, SWADE.skillDie(skill), [...auto, ...r.mods], 1, actor);
    return postRoll({ actor, mode: "trait", subtitle: `${label} Test vs ${tgt.name}`, res, tn: Math.max(4, defTotal), notes: groupNote(r),
      outcome: { type: "test", name: tgt.name, actorUuid: tgt.uuid, attrLabel: resistLabel, defTotal } });
  }
  const res = await rollPool(wild(actor) || r.group, SWADE.skillDie(skill), [...auto, ...r.mods], 1, actor);
  return postRoll({ actor, mode: "trait", subtitle: outcome?.type === "maneuver" ? `${label}: Maneuver Check (${outcome.name})` : label, res, tn: r.tn, notes: groupNote(r), outcome });
}

export async function rollAttribute(actor, key, label) {
  const auto = SWADE.traitMods(actor, { attr: key });
  const r = await askMods({ title: `${nameOf(actor)}: ${label}`, kind: "trait", auto, group: groupOffer(actor) });
  if (!r) return;
  const res = await rollPool(wild(actor) || r.group, SWADE.attributeDie(actor, key), [...auto, ...r.mods], 1, actor);
  return postRoll({ actor, mode: "trait", subtitle: label, res, tn: r.tn, notes: groupNote(r) });
}

/* ---------- Weapons (also vehicle weapons fired by crew) ---------- */
export async function rollAttack(actor, weapon, { subtitle } = {}) {
  const traitName = SWADE.weaponTrait(weapon);
  let skill = SWADE.findSkill(actor, traitName);
  const needPick = !skill;
  let targets = targetsNow();

  const fighting = !!skill && (skill.system?.swid === "fighting" || /fight/i.test(skill.name));
  const hasRange = !!String(weapon.system?.range ?? "").replace(/[\s0/]/g, "");
  const kind = fighting ? "melee" : (hasRange || /shoot|throw|pilot|gunn/i.test(traitName) ? "ranged" : "melee");
  // A burst, cone or stream weapon: the template goes on the map first, and the attack is aimed at it.
  const aim = await aimTemplate(weapon);
  if (aim === null) return;
  const aimed = aim ?? null;
  const dropAim = () => { if (aimed?.placed) aimed.tpl.document.delete().catch(() => {}); };
  if (aimed) targets = [];
  let tn = kind === "melee" && targets[0]?.actor ? SWADE.parry(targets[0].actor) : 4;
  const bonus = SWADE.rofBonus(actor, weapon, kind, fighting);
  const rof = (kind === "ranged" ? SWADE.rof(weapon) : 1) + bonus.n;
  const options = [];
  if (kind === "melee") options.push({ cat: "attack", label: "Wild Attack", value: 2, dmg: 2, hint: "+2 damage, then you are Vulnerable until your next turn", group: "wild" });
  // Sweep (SWADE): one Fighting roll against everyone adjacent, friend and foe; Improved Sweep avoids allies. Either is -2 without a
  // two-handed weapon.
  const improvedSweep = SWADE.hasEdge(actor, "improved-sweep");
  if (kind === "melee" && (improvedSweep || SWADE.hasEdge(actor, "sweep"))) {
    const twoHanded = Number(weapon.system?.equipStatus) === 5 || /two[\s-]hand/i.test(String(weapon.system?.notes ?? ""));
    options.push({ cat: "attack", label: improvedSweep ? "Improved Sweep" : "Sweep", value: twoHanded ? 0 : -2, group: "sweep",
      hint: `one roll against ${improvedSweep ? "every adjacent foe (allies are avoided)" : "everyone adjacent, allies too"}, each at its own Parry${twoHanded ? "" : "; -2 without a two-handed weapon"}` });
  }
  if (kind === "melee" && (() => { try { return game.settings.get("wildcard", "desperateAttack"); } catch { return false; } })()) {
    options.push({ cat: "attack", label: "Desperate Attack", value: 2, dmg: -2, hint: "+2 to hit, -2 damage", group: "wild" });
    options.push({ cat: "attack", label: "Desperate Attack (all in)", value: 4, dmg: -4, hint: "+4 to hit, -4 damage", group: "wild" });
  }
  // Two-Fisted (melee) and Two-Gun Kid (ranged and thrown): ticked by hand on the attack made with the other hand. With the edge the
  // off-hand attack doesn't count toward the Multi-Action penalty, so it is left out of "Actions this turn" on every roll that turn;
  // the chip only adds the Off-Hand -2, or nothing with Ambidextrous.
  const twoHand = kind === "melee" ? (SWADE.hasEdge(actor, "two-fisted") ? "Two-Fisted" : null) : (SWADE.hasEdge(actor, "two-gun-kid") ? "Two-Gun Kid" : null);
  if (twoHand) {
    const ambi = SWADE.hasEdge(actor, "ambidextrous");
    options.push({ cat: "attack", label: twoHand, value: ambi ? 0 : -2, modLabel: ambi ? `${twoHand} (Ambidextrous: no Off-Hand penalty)` : `${twoHand}: Off-Hand`,
      hint: `Tick this on the attack made with the weapon in your other hand. With ${twoHand} that attack doesn't count toward the Multi-Action penalty, so don't count it in "Actions this turn", on this roll or your other rolls this turn. Just the two attacks: Actions stays at One for both. ${ambi ? "Ambidextrous: no Off-Hand penalty." : "Off-Hand penalty: -2 (no Ambidextrous)."}` });
  }
  options.push(...situational(actor, kind));
  if (kind === "ranged") options.push({ cat: "situation", label: "Aiming", value: 2, hint: "aimed last turn (the Aim action): +2" });
  options.push({ cat: "situation", label: "The Drop", value: 4, dmg: 4, hint: "the target is caught off guard: +4 to hit and +4 damage" });
  options.push({ cat: "target", label: "Attack Inanimate Object", value: 0, flag: "object", hint: "breaking things: damage dice don't Ace and raises add no bonus damage" });
  options.push(...quickOptions(actor, kind, `${weapon.name} ${traitName}`));
  if (kind === "ranged" && SWADE.hasEdge(actor, "marksman"))
    options.push({ cat: "edge", label: "Marksman", value: 1, hint: "only if you didn't move and fire 1 shot" });
  // Cannons, howitzers and mortars can bombard: fire at a target they cannot see. -4 (-2 with precise coordinates), and a miss deviates twice as far.
  if (kind === "ranged" && aimed && !/athletic|throw/i.test(String(traitName)) && !(weapon.type === "power")) {
    options.push({ cat: "attack", label: "Bombard (indirect fire)", value: -4, hint: "target not seen: -4, and a miss deviates twice as far", group: "bombard" });
    options.push({ cat: "attack", label: "Bombard with a spotter or coordinates", value: -2, hint: "-2 instead of -4, and a miss deviates twice as far", group: "bombard" });
  }
  const ammo = SWADE.usesAmmo(weapon);

  // Range band and size difference, measured the way SWADE does it (token to token).
  const tokenDoc = targets[0] ? fromUuidSync(targets[0].uuid) : null;
  const geo = SWADE.attackGeometry(actor, weapon, tokenDoc, kind, aimed?.point);
  const autoRange = (() => { try { return game.settings.get("wildcard", "autoRange"); } catch { return true; } })();
  const srcTok = SWADE.attackerToken(actor, weapon);
  const def = autoRange && tokenDoc ? SWADE.defense(actor, weapon, srcTok, tokenDoc, kind) : { cover: null, illum: null, extras: [] };
  const gang = kind === "melee" && tokenDoc ? SWADE.gangUp(actor, SWADE.attackerToken(actor, weapon), tokenDoc) : [];
  // Ignore Shield: in melee whenever the target's shield adds Parry; at range only when the shield is the cover being counted.
  const shieldOpt = SWADE.ignoreShieldOption(srcTok, tokenDoc, kind === "ranged" && srcTok && tokenDoc?.actor && SWADE.isAdjacent(srcTok, tokenDoc) ? "melee" : kind);
  const shieldCover = /^Shield cover/.test(def.cover?.label ?? "");
  if (shieldOpt.length && !shieldOpt[0].value && shieldCover) shieldOpt[0].resetCover = true;
  if (shieldOpt.length && (kind === "melee" || shieldOpt[0].value || shieldCover)) {
    const at = options.findIndex(o => o.label === "Attack Inanimate Object");
    options.splice(at < 0 ? options.length : at, 0, ...shieldOpt);
  }
  // A ranged weapon used against an adjacent foe is a melee-range attack: the target number is the foe's Parry.
  const rangedInMelee = kind === "ranged" && !!tokenDoc?.actor && !!srcTok && SWADE.isAdjacent(srcTok, tokenDoc);
  if (rangedInMelee) tn = SWADE.parry(tokenDoc.actor);
  const geoNote = [
    rangedInMelee ? `Ranged weapon in melee: the target number is ${tn} (the target's Parry).` : "",
    aimed ? "Aimed with the template you placed: range is measured to it." : "",
    autoRange && geo.distance != null ? `Distance ${Math.round(geo.distance * 10) / 10}${geo.bandLabel ? `: ${geo.bandLabel} range` : ""}.` : "",
    def.cover ? `Cover: ${def.cover.label}.` : "", def.illum ? `Lighting: ${def.illum.label}.` : "",
    targets[0]?.actor?.hasHeavyArmor && !weapon.system?.isHeavyWeapon ? "Target has Heavy Armor: only Heavy Weapons can hurt it." : ""
  ].filter(Boolean).join(" ");

  /** Everything the rules add without asking, for a given skill. */
  const autoFor = sk => {
    const out = SWADE.traitMods(actor, { skill: sk, attr: attrOf(sk) });
    out.push(...SWADE.attackMods(actor, weapon, kind));
    const ms = SWADE.minStrPenalty(actor, weapon, kind);
    if (ms) out.push(ms);
    if (targets[0]?.actor) out.push(...SWADE.targetAttackMods(targets[0].actor, kind));
    if (autoRange && geo.scale) out.push(geo.scale);
    out.push(...gang, ...def.extras);
    return out;
  };

  const sys = weapon.system ?? {};
  const stat = (k, v) => `<div><b>${k}:</b> ${esc(String(v))}</div>`;
  const header = [
    stat("Damage", `${sys.damage || "none"}${Number(sys.ap) ? ` (AP ${sys.ap})` : ""}`),
    kind === "ranged" ? stat("RoF", `${SWADE.rof(weapon)}${bonus.n ? ` (+${bonus.n} ${bonus.label})` : ""}`) : stat("Reach", sys.reach ?? 0),
    kind === "ranged" && String(sys.range ?? "").trim() ? stat("Range", sys.range) : "",
    Number(sys.shots) > 0 ? stat("Shots", `${sys.currentShots ?? 0}/${sys.shots}`) : ""
  ].join("");

  const r = await askMods({
    header, baseRof: rof - bonus.n, bonusLabel: bonus.label, tools: { damage: !!String(sys.damage ?? "").trim(), reload: ammo || Number(sys.shots) > 0 },
    title: `${nameOf(actor)}: ${weapon.name}`, kind, tn, rof, options, calledShot: true, recoil: kind === "ranged", rockRoll: kind === "ranged" && SWADE.hasRockAndRoll(actor),
    shotsLabel: kind === "melee" ? "Fighting dice (Frenzy)" : "Shots (rate of fire)", auto: autoFor(skill), targets: targets.map(t => t.name), aimed: !!aimed,
    skills: needPick ? actor.itemTypes.skill.map(s => s.name) : null,
    defaults: {
      ...(autoRange && geo.band != null ? { range: geo.rangeMod } : {}),
      ...(def.cover ? { cover: def.cover.value } : {}),
      ...(def.illum ? { light: def.illum.value } : {})
    },
    defaultLabels: { cover: def.cover?.label, light: def.illum?.label },
    note: [geoNote, bonus.n ? `${bonus.label}: +${bonus.n} ${kind === "melee" ? "Fighting di" + (bonus.n > 1 ? "ce" : "e") : "rate of fire"}.` : "", ammo ? `Ammo: ${weapon.system.currentShots ?? 0} / ${weapon.system.shots ?? 0} loaded` : ""].filter(Boolean).join(" ")
  });
  if (!r) return dropAim();
  if (r.action === "reload") {
    dropAim();
    let ok = false;
    try { ok = await weapon.reload?.(); } catch { ok = false; }
    // Without SWADE's ammo management, just refill the magazine counter.
    if (!ok && !ammo && Number(sys.shots) > 0) { await weapon.update({ "system.currentShots": Number(sys.shots) }); ok = true; }
    return ui.notifications[ok ? "info" : "warn"](ok ? `${weapon.name} reloaded.` : `${weapon.name} could not be reloaded. Check that SWADE ammo management is on, and that there is ammo to load.`);
  }
  if (r.action === "damage") { dropAim(); return rollDamageDirect({ actor, item: weapon, kind, targets, raise: r.raise, mod: r.mod, object: (r.flags ?? []).includes("object"), dmgMods: r.dmg ?? [] }); }
  if (needPick) skill = SWADE.findSkill(actor, r.skill);

  // Ammunition is spent before the roll, like SWADE does. A burst of N dice uses SWADE's bullet table.
  const notes = [];
  if (ammo) {
    const used = SWADE.ammoFor(r.shots);
    if (!SWADE.canFire(weapon, used)) { ui.notifications.warn(`${weapon.name} doesn't have enough ammo (needs ${used}).`); dropAim(); return; }
    if (await SWADE.consume(weapon, used)) notes.push(`${used} round${used > 1 ? "s" : ""} used`);
  }
  if (r.shots > 1) notes.push(kind === "melee" ? `${r.shots} Fighting dice (Frenzy)` : `${r.shots} dice fired (rate of fire)`);
  if (r.rockRoll) notes.push("Rock and Roll!: no Recoil penalty (the shooter didn't move)");
  const object = (r.flags ?? []).includes("object");
  if (object) notes.push("Attacking an inanimate object: damage dice don't Ace and raises add no bonus damage");
  if ((r.flags ?? []).includes("ignoreShield")) notes.push("The target's shield is ignored");

  const res = await rollPool(wild(actor), SWADE.skillDie(skill), [...autoFor(skill), ...r.mods], r.shots, actor);
  if (r.mods.some(m => m.label === "Wild Attack")) {
    await SWADE.setStatus(actor, "vulnerable", true);
    notes.push("Wild Attack: the attacker is Vulnerable until their next turn");
  }
  const sweep = r.mods.some(m => /Sweep$/.test(m.label));
  let sweepTargets = [];
  if (sweep) {
    const me = SWADE.attackerToken(actor, weapon), scene = me?.parent;
    // Improved Sweep avoids allies; plain Sweep hits everyone adjacent.
    sweepTargets = !me ? [] : scene.tokens.filter(t => t !== me && t.actor && !SWADE.isVehicle(t.actor) && (!improvedSweep || t.disposition * me.disposition === -1)
      && !["defeated", "dead", "incapacitated"].some(s => t.actor.statuses?.has?.(s)) && SWADE.isAdjacent(me, t));
    if (!sweepTargets.length) ui.notifications.warn(`WildCard: Sweep found nobody adjacent${improvedSweep ? " to attack" : ""}. Rolling against your current target instead.`);
  }
  const skillLabel = skill ? `${skill.name} d${Number(skill.system?.die?.sides) || 4}${Number(skill.system?.die?.modifier) ? (skill.system.die.modifier > 0 ? "+" : "") + skill.system.die.modifier : ""}` : "Unskilled (d4-2)";
  if (sweepTargets.length) {
    // One roll, one card per adjacent foe: each card compares the same dice with that foe's Parry.
    let last;
    const sweepGroup = foundry.utils.randomID();
    const n = sweepTargets.length;
    const who = improvedSweep ? (n === 1 ? "foe" : "foes") : (n === 1 ? "target" : "targets, allies included");
    const me = SWADE.attackerToken(actor, weapon);
    for (const t of sweepTargets) {
      // Gang Up is worked out for each target (none against an ally).
      last = await postRoll({ actor, mode: "attack", subtitle: `${subtitle ?? weapon.name} (Sweep)`, item: weapon, res: withGang(res, SWADE.gangUp(actor, me, t)), tn: SWADE.parry(t.actor), targets: [{ uuid: t.uuid, name: t.name }], notes: [...notes, `Sweep: the same roll against ${n} adjacent ${who}`], kind, dmgMods: r.dmg ?? [], skillLabel, object, sweepGroup });
    }
    return last;
  }
  return postRoll({ actor, mode: "attack", subtitle: subtitle ?? weapon.name, item: weapon, res, tn: r.tn, targets, notes, kind, dmgMods: r.dmg ?? [], skillLabel, object, tplUuid: aimed?.tpl.document.uuid ?? null, bombard: r.mods.some(m => /^Bombard/.test(m.label)) });
}

/* ---------- Powers ---------- */
export async function rollPower(actor, power) {
  const arcane = power.system?.arcane;
  let skill = SWADE.findSkill(actor, SWADE.weaponTrait(power)) ?? SWADE.findSkill(actor, arcane) ?? SWADE.arcaneSkill(actor);
  const needPick = !skill;
  const cost = SWADE.ppCost(power);
  const free = SWADE.isInnate(power) || SWADE.noPP(actor);
  const pool = free ? null : SWADE.ppPool(actor, power);
  let targets = targetsNow();
  // A power WildCard puts on by itself (Deflection, Boost Trait ...): its choices first, then the usual casting dialog.
  const spec = powerEffectsOn() ? powerSpec(power) : null;
  const casterToken = actor.getActiveTokens?.(false, true)?.[0] ?? null;
  let choice = {};
  if (spec) {
    choice = await askPowerChoice(power, actor, makePowerFx({ power, caster: actor, casterToken, targets }).recipients);
    if (choice === null) return;
  }

  // A damaging power with a burst, cone or stream: the template goes on the map first, like an area weapon. Powers without damage (Fear, Empathy ...) are left alone.
  const aim = !spec && String(power.system?.damage ?? "").trim() ? await aimTemplate(power) : undefined;
  if (aim === null) return;
  const aimed = aim ?? null;
  const dropAim = () => { if (aimed?.placed) aimed.tpl.document.delete().catch(() => {}); };
  if (aimed) targets = [];

  // An attack power (it does damage) cast at a targeted token is a ranged attack: Size difference, cover, illumination, Dodge and the
  // target's own modifiers apply, as for a weapon. The range band is pre-set only when the power's range is written "12/24/48";
  // SWADE's usual power ranges (Smarts, Smarts x2) are a maximum with no range penalty.
  const attack = !spec && !aimed && !!targets[0]?.actor && !!String(power.system?.damage ?? "").trim();
  const autoRange = (() => { try { return game.settings.get("wildcard", "autoRange"); } catch { return true; } })();
  const tokenDoc = attack ? fromUuidSync(targets[0].uuid) : null;
  // SWADE's own range getter reads "Smarts x2" as Short 2 and nothing else (so anything past 2" looks Extreme): measure with the
  // written range only, and only when it is three numbers.
  const rawRange = String(power.system?.range ?? "").trim();
  const rangeSrc = { actor: power.actor, system: { range: /^\d+\s*\/\s*\d+\s*\/\s*\d+$/.test(rawRange) ? rawRange : "" } };
  const geo = attack ? SWADE.attackGeometry(actor, rangeSrc, tokenDoc, "ranged") : null;
  const srcTok = attack ? SWADE.attackerToken(actor, power) : null;
  const def = attack && autoRange ? SWADE.defense(actor, power, srcTok, tokenDoc, "ranged") : { cover: null, illum: null, extras: [] };
  // An attack power cast at an adjacent foe is a ranged attack in melee: it hits on the foe's Parry. It still activates (and spends
  // its points) on a 4.
  const adjacent = attack && !!srcTok && !!tokenDoc?.actor && SWADE.isAdjacent(srcTok, tokenDoc);
  const parryTn = adjacent ? SWADE.parry(tokenDoc.actor) : null;
  // Arcane Protection on a hostile target makes the casting harder.
  const arcaneProt = castingPenalties(power, actor, casterToken, targets);
  const autoFor = sk => {
    const out = [...SWADE.traitMods(actor, { skill: sk, attr: attrOf(sk) }), ...arcaneProt];
    if (!attack) return out;
    out.push(...SWADE.targetAttackMods(targets[0].actor, "ranged"));
    if (autoRange && geo?.scale) out.push(geo.scale);
    out.push(...def.extras);
    return out;
  };
  const r = await askMods({
    title: `${nameOf(actor)}: ${power.name}`, kind: attack ? "ranged" : "trait", auto: autoFor(skill),
    pp: pool ? { cost, value: pool.value, max: pool.max } : null,
    targets: targets.map(t => t.name),
    defaults: attack ? {
      ...(autoRange && geo?.band != null ? { range: geo.rangeMod } : {}),
      ...(def.cover ? { cover: def.cover.value } : {}),
      ...(def.illum ? { light: def.illum.value } : {})
    } : {},
    defaultLabels: { cover: def.cover?.label, light: def.illum?.label },
    note: [aimed ? "Aimed with the template you placed." : "",
      adjacent ? `Attack power in melee: it activates on a 4, and hits on ${parryTn} (the target's Parry).` : "",
      attack && autoRange && geo?.distance != null ? `Distance ${Math.round(geo.distance * 10) / 10}${geo.bandLabel ? `: ${geo.bandLabel} range` : ""}.` : "",
      def.cover ? `Cover: ${def.cover.label}.` : "", def.illum ? `Lighting: ${def.illum.label}.` : "",
      free ? "No power points are spent for this power." : (pool && cost > pool.value ? `${nameOf(actor)} only has ${pool.value} power points: casting with fewer is Shorting (-1 per point short, and a failure is a Critical Failure).` : "")].filter(Boolean).join(" "),
    skills: needPick ? actor.itemTypes.skill.map(s => s.name) : null,
    options: situational(actor, attack ? "ranged" : "trait")
  });
  if (!r) return dropAim();
  if (needPick) skill = SWADE.findSkill(actor, r.skill);

  // Shorting (SWADE): casting with fewer points than the power needs (the cost, or more if the caster raised it for modifiers)
  // is -1 per point short, and failing a shorted roll is a Critical Failure.
  const spendable = pool ? Math.min(r.pp, pool.value) : 0;
  const short = pool ? Math.max(0, Math.max(cost, r.pp) - spendable) : 0;
  const castTn = adjacent ? 4 : r.tn;
  const res = await rollPool(wild(actor), SWADE.skillDie(skill), [...autoFor(skill), ...r.mods, ...(short ? [{ label: "Shorting", value: -short }] : [])], 1, actor);
  const notes = [];
  const extraCrit = await extraCritCheck(res);
  if (extraCrit) notes.push(extraCrit);
  const shortCrit = !!short && !res.crit && res.shots[0].total < castTn;
  if (shortCrit) res.crit = true;

  // Power points: full cost on a success, 1 on a failure (SWADE core rule). ppState is carried on the card so a
  // later Benny reroll that flips success/failure can correct how many points were actually spent.
  const success = !res.crit && res.shots[0].total >= castTn;
  let ppState = null;
  if (pool) {
    const spend = success ? spendable : (r.pp > 0 || short ? Math.min(1, pool.value) : 0);
    const base = { poolKey: pool.key, cost: spendable, tn: castTn, short, shortCrit };
    if (spend > 0) {
      const pp = await SWADE.spendPP(actor, power, spend);
      if (pp) {
        notes.push(`Power points ${pp.before} to ${pp.after}${success ? "" : " (failed: lose 1)"}`);
        ppState = { ...base, spent: pp.before - pp.after };
      }
    } else ppState = { ...base, spent: 0 };
  } else if (!free) notes.push("No power point pool found. Adjust power points by hand.");
  if (short) notes.push(`Shorting: ${short} point${short > 1 ? "s" : ""} short, -${short}${shortCrit ? "; the roll failed, so it is a Critical Failure" : ""}`);
  if (res.crit) notes.push("Backlash: a level of Fatigue, and all the caster's active powers end. Use the Backlash button.");

  // Resisted powers (Puppet, Slumber, Growth on a foe ...): each recipient rolls Spirit now, so a Benny reroll compares against the same rolls.
  const powerFx = spec ? makePowerFx({ power, caster: actor, casterToken, targets, choice }) : null;
  if (powerFx) powerFx.resist = await rollResistance(spec, power, actor, casterToken, powerFx.recipients);
  return postRoll({ actor, mode: "power", subtitle: power.name, item: power, res, tn: parryTn ?? r.tn, targets, notes, tplUuid: aimed?.tpl.document.uuid ?? null, pp: ppState ?? (adjacent ? { tn: castTn } : null), powerFx });
}
