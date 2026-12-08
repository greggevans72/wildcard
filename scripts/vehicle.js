import { SWADE } from "./swade.js";
import { rollAttack } from "./flows.js";
import { pickIndex, rollPool } from "./roll.js";
import { ID, esc, nameOf, BENNY_REROLL, KEEP_RESULT } from "./util.js";
import { postRoll } from "./cards.js";

/* ---------- Crew detection ----------
 * SWADE's crew data layout has changed between versions, so instead of
 * hard-coding a path we search the vehicle's crew/driver data for any
 * record that references the actor, then read its role and weapon ids.
 * WildCard.diagnose() prints what was found if this ever misses.
 */
const plain = a => { try { return a.toObject().system; } catch { return a.system ?? {}; } };
const refMatches = (s, doc) => typeof s === "string" && !!s &&
  (s === doc.id || s === doc.uuid || s.endsWith(`.${doc.id}`));

function allStrings(node, out = [], d = 0) {
  if (d > 6 || node == null) return out;
  if (typeof node === "string") out.push(node);
  else if (typeof node === "object") for (const v of Object.values(node)) allStrings(v, out, d + 1);
  return out;
}

function crewRecords(vehicle, actor) {
  const sys = plain(vehicle);
  const hits = [];
  const visit = (node, d) => {
    if (d > 6 || !node || typeof node !== "object") return;
    if (!Array.isArray(node)) {
      if (Object.values(node).some(v => refMatches(v, actor))) hits.push(node);
      for (const [k, v] of Object.entries(node)) if (refMatches(k, actor) && v && typeof v === "object") hits.push(v);
    }
    for (const v of Object.values(node)) visit(v, d + 1);
  };
  visit(sys.crew, 0);
  visit(sys.driver, 0);
  return hits;
}

// A weapon knocked out by a Critical Hit (flags.wildcard.destroyed) can't be fired.
export const vehicleWeapons = v => v.items.filter(i => i.type === "weapon" && !i.getFlag?.(ID, "destroyed"));

export function crewInfo(vehicle, actor) {
  const recs = crewRecords(vehicle, actor);
  if (!recs.length) return null;
  const weapons = vehicle.items.filter(i => i.type === "weapon");
  const assigned = new Set();
  for (const r of recs) for (const s of allStrings(r))
    for (const w of weapons) if (s === w.id || s.endsWith(`.${w.id}`)) assigned.add(w.id);
  const role = recs.map(r => r.role).find(x => typeof x === "string") ?? "crew";
  // If SWADE stores a weapons list for this crew member, it is authoritative (even when empty).
  const hasList = recs.some(r => Array.isArray(r.weapons));
  return { role, assigned, hasList };
}

export function candidateVehicles() {
  const map = new Map();
  for (const t of canvas.scene?.tokens ?? []) if (SWADE.isVehicle(t.actor)) map.set(t.actor.uuid, t.actor);
  for (const a of game.actors) if (SWADE.isVehicle(a) && !map.has(a.uuid)) map.set(a.uuid, a);
  return [...map.values()];
}

/** Console helper: WildCard.diagnose() with a token selected. */
export function diagnose() {
  const actor = canvas.tokens.controlled[0]?.actor ?? game.user.character;
  console.group("WildCard diagnostics");
  console.log("Foundry", game.version, "| SWADE", game.system.version);
  console.log("Actor:", actor?.name, "| type:", actor?.type);
  if (!actor) console.warn("No token selected. Click a CREW MEMBER's token first.");
  else if (SWADE.isVehicle(actor)) console.warn("You selected the vehicle. Select a crew member's token instead.");
  else {
    const src = actor.toObject().system;
    console.log("globalMods:", JSON.stringify(src.stats?.globalMods));
    console.log("bennies:", JSON.stringify(src.bennies), "| powerPoints:", JSON.stringify(src.powerPoints));
    const w1 = actor.itemTypes.weapon[0], p1 = actor.itemTypes.power[0];
    if (w1) console.log("First weapon:", w1.name, JSON.stringify({ rof: w1.system.rof, minStr: w1.system.minStr, range: w1.system.range, ap: w1.system.ap, damage: w1.system.damage, actions: w1.system.actions }));
    if (p1) console.log("First power:", p1.name, JSON.stringify({ arcane: p1.system.arcane, pp: p1.system.pp, damage: p1.system.damage, range: p1.system.range, actions: p1.system.actions }));
    console.log("Actor data:", JSON.stringify({ wildcard: src.wildcard, toughness: actor.system?.stats?.toughness, wounds: src.wounds }));
    console.log("Skills:", JSON.stringify(actor.itemTypes.skill.slice(0, 3).map(s => ({ name: s.name, die: s.toObject().system.die, wild: s.toObject().system["wild-die"] }))));
  }
  for (const v of candidateVehicles()) {
    console.log(`Vehicle "${v.name}" raw crew data:`, JSON.stringify(plain(v).crew));
    if (actor && !SWADE.isVehicle(actor)) console.log("  match for actor:", JSON.stringify(crewInfo(v, actor) && { ...crewInfo(v, actor), assigned: [...crewInfo(v, actor).assigned] }));
    console.log("  weapons:", v.items.filter(i => i.type === "weapon").map(w => `${w.name} (${w.id}) skill=${SWADE.weaponTrait(w)} dmg=${w.system?.damage}`));
  }
  console.groupEnd();
}

/* ---------- Main entry ----------
 * fireVehicleWeapon()                          pick actor from selection
 * fireVehicleWeapon({ actor, vehicle, weapon }) preset (used by buttons)
 */
export async function fireVehicleWeapon(preset = {}) {
  const actor = preset.actor ?? canvas.tokens.controlled[0]?.actor ?? game.user.character;
  if (!actor) return ui.notifications.warn("WildCard: select your token first.");

  const options = [];
  for (const v of preset.vehicle ? [preset.vehicle] : candidateVehicles()) {
    const info = crewInfo(v, actor);
    if (!info && !game.user.isGM) continue;
    const all = vehicleWeapons(v);
    const list = info?.hasList ? all.filter(w => info.assigned.has(w.id)) : all;
    for (const w of list) options.push({ vehicle: v, weapon: w, info });
  }
  if (!options.length) {
    return ui.notifications.warn(`WildCard: ${nameOf(actor)} has no weapons assigned on a vehicle. Assign one in the vehicle's Crew tab.`);
  }

  let pick = preset.weapon ? options.find(o => o.weapon.id === preset.weapon.id && o.vehicle.id === preset.vehicle?.id) : null;
  if (!pick) {
    if (options.length === 1) pick = options[0];
    else {
      const i = await pickIndex(`${nameOf(actor)}: Vehicle weapon`,
        options.map(o => `${o.weapon.name} on ${o.vehicle.name}${o.info ? ` (${o.info.role})` : ""}`), "Weapon");
      if (i == null) return;
      pick = options[i];
    }
  }
  return rollAttack(actor, pick.weapon, { subtitle: `${pick.weapon.name} on ${pick.vehicle.name}` });
}
/**
 * The roll to avoid Out of Control, then the vehicle goes Out of Control on a failure. `marks` (optional) collects the statuses the
 * table put on people aboard ({uuid, status}), so a damage Undo can take them off again.
 */
export async function outOfControl(vehicle, marks = null) {
  const op = SWADE.operator(vehicle);
  if (!op) return "No operator: nobody rolls to avoid Out of Control.";
  const skill = SWADE.operatorSkill(vehicle, op);
  const mods = [...SWADE.traitMods(op, { skill, attr: skill?.system?.attribute || "" })];
  const hand = SWADE.handlingMod(vehicle);
  if (hand) mods.push({ label: "Handling", value: hand });
  const rollOnce = async () => {
    const res = await rollPool(SWADE.isWildCard(op), SWADE.skillDie(skill), mods, 1, op);
    const ok = !res.crit && res.shots[0].total >= 4;
    await postRoll({ actor: op, mode: "trait", subtitle: `Avoid Out of Control (${vehicle.name})`, res, tn: 4 });
    return ok;
  };
  let ok = await rollOnce();
  while (!ok && SWADE.benniesAvailable(op) > 0) {
    const again = await foundry.applications.api.DialogV2.confirm({
      window: { title: `${op.name}: Out of Control` }, classes: ["wildcard"],
      content: `<p>${esc(op.name)} failed the roll to keep ${esc(vehicle.name)} under control. Spend a Benny to reroll?</p>`,
      yes: { ...BENNY_REROLL }, no: { ...KEEP_RESULT }, rejectClose: false
    });
    if (!again || !(await SWADE.spendBenny(op))) break;
    ok = await rollOnce();
  }
  if (ok) return `${vehicle.name} avoids Out of Control.`;
  return goOutOfControl(vehicle, marks);
}

/** The vehicle goes Out of Control: it is marked, and the Out of Control table (set in the WildCard settings) is drawn and applied. */
export async function goOutOfControl(vehicle, marks = null) {
  try { await vehicle.update({ "system.status.isOutOfControl": true }); } catch (e) { console.warn("WildCard | couldn't mark Out of Control", e); }
  const id = (() => { try { return game.settings.get(ID, "outOfControlTable"); } catch { return ""; } })();
  let applied = "";
  if (id) {
    try {
      const table = await fromUuid(id);
      if (table) { const drawn = await table.draw(); applied = await applyOutOfControlResult(vehicle, drawn?.results ?? [], marks); }
    } catch (e) { console.warn("WildCard | Out of Control table failed", e); }
  }
  return `${vehicle.name} is Out of Control${id ? "" : ". Choose an Out of Control table in the WildCard settings to roll on it automatically."}${applied}`;
}

/** Everyone aboard: the operator plus every crew member on the vehicle's Crew tab. Unlinked NPC crew resolve to their token on the scene when there is exactly one. */
export async function vehicleOccupants(vehicle) {
  const out = new Map();
  const add = a => { if (a && !SWADE.isVehicle(a)) out.set(a.uuid, a); };
  add(SWADE.operator(vehicle));
  const scene = vehicle.token?.parent ?? canvas.scene;
  for (const m of vehicle.system?.crew?.members ?? []) {
    let a = null;
    try { a = m.uuid ? await fromUuid(m.uuid) : null; } catch { a = null; }
    if (a && !a.isToken && !a.prototypeToken?.actorLink) {
      const toks = (scene?.tokens ?? []).filter(t => t.actorId === a.id && !t.actorLink);
      if (toks.length === 1) a = toks[0].actor;
    }
    add(a);
  }
  return [...out.values()].filter(a => ![...out.values()].some(o => o !== a && o.isToken && o.id === a.id && !a.isToken));
}

/**
 * Out of Control table results that hit the people aboard (SWADE core: "Everyone in the vehicle is Distracted",
 * "The vehicle and everyone on board is Vulnerable"). Reads the drawn result's text, so any table worded that way works.
 * Wounds and Critical Hits in a result are left to the GM. Returns a sentence for the damage card.
 */
export async function applyOutOfControlResult(vehicle, results, marks = null) {
  const text = results.map(r => `${r.name ?? ""} ${r.description ?? r.text ?? ""}`).join(" ")
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/<[^>]+>/g, " ");
  const aboard = /\b(everyone|everybody|all (?:crew|passengers|occupants))\b/i.test(text);
  if (!aboard) return "";
  const conds = ["distracted", "vulnerable"].filter(c => new RegExp(`\\b${c}\\b`, "i").test(text));
  if (!conds.length) return "";
  const people = await vehicleOccupants(vehicle);
  const vehicleToo = /\bthe vehicle and\b/i.test(text);
  const parts = [];
  for (const c of conds) {
    const hit = [];
    for (const a of people) {
      try {
        const had = a.statuses?.has(c);
        await SWADE.setStatus(a, c, true);
        hit.push(a.name);
        if (!had && marks) marks.push({ uuid: a.uuid, status: c });
      } catch (e) { console.warn(`WildCard | couldn't mark ${a.name} ${c}`, e); }
    }
    if (vehicleToo) { try { await SWADE.setStatus(vehicle, c, true); hit.unshift(vehicle.name); } catch (e) { console.warn(`WildCard | couldn't mark ${vehicle.name} ${c}`, e); } }
    const label = c[0].toUpperCase() + c.slice(1);
    parts.push(hit.length ? `${label}: ${hit.join(", ")}` : `${label}: nobody aboard (no crew on the vehicle's Crew tab)`);
  }
  return `. ${parts.join(". ")}.`;
}

