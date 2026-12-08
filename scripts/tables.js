import { SWADE } from "./swade.js";
import { rollPool } from "./roll.js";
import { postRoll, postFixedDamage, toGM, vehicleOccupants, mayAct, succeeds, creativeFor } from "./cards.js";
import { ID, esc, nameOf, actorFromUuid, BENNY_REROLL, KEEP_RESULT } from "./util.js";

/**
 * Table results applied to tokens: the SWADE core Fear Table, Vehicle Critical Hits, Injury Table (with its Guts and Head
 * sub-tables) and Creative Combat. Results are recognised by their name (the words before the colon), so a table worded like
 * the core one works too. Everything here runs on the GM client, because it changes actors the player may not own.
 */

const strip = s => String(s ?? "").replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1").replace(/@\w+\[[^\]]*\]/g, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const on = () => { try { return game.settings.get(ID, "tableEffects"); } catch { return true; } };

/** Each drawn result as { label, text }: "Distracted: The hero is ..." gives label "distracted". */
export function parseResults(results) {
  return (results ?? []).map(r => {
    const text = strip(`${r.name ?? ""} ${r.description ?? r.text ?? ""}`);
    const m = text.match(/^\s*(?:\d+\s*:\s*)?([^:]{2,40}):/);
    return { label: (m ? m[1] : text.split(/\s+/).slice(0, 3).join(" ")).trim().toLowerCase(), text };
  });
}

/** A short WildCard note in chat. */
export async function note(name, lines) {
  const body = (Array.isArray(lines) ? lines : [lines]).filter(Boolean);
  if (!body.length) return;
  await ChatMessage.create({
    content: `<div class="wc-card wc-note"><strong>${esc(name)}</strong>${body.map(l => `<span class="wc-sub">${esc(l)}</span>`).join("")}</div>`,
    speaker: { alias: "WildCard" }
  });
}

async function mark(actor, id) {
  try { await SWADE.setStatus(actor, id, true); return true; } catch (e) { console.warn(`WildCard | couldn't mark ${actor?.name} ${id}`, e); return false; }
}
const pick = list => list[Math.floor(Math.random() * list.length)];

/* ---------- Fear Table ---------- */
/** Applies a drawn Fear Table result to the character who failed the Fear check. */
export async function applyFearResult(actor, results) {
  if (!actor || !on()) return;
  const lines = [];
  for (const { label } of parseResults(results)) {
    if (/adrenaline/.test(label)) lines.push("Adrenaline Surge: acts as if he had a Joker this action.");
    else if (/^distracted/.test(label)) { if (await mark(actor, "distracted")) lines.push("Distracted until the end of his next turn."); }
    else if (/^vulnerable/.test(label)) { if (await mark(actor, "vulnerable")) lines.push("Vulnerable until the end of his next turn."); }
    else if (/^shaken/.test(label)) { if (await mark(actor, "shaken")) lines.push("Shaken."); }
    else if (/mark of fear/.test(label)) { if (await mark(actor, "stunned")) lines.push("The Mark of Fear: Stunned, and a lasting cosmetic change (white streak, twitch...)."); }
    else if (/frightened/.test(label)) {
      const hesitant = actor.itemTypes?.hindrance?.some(h => /hesitant/i.test(h.name));
      if (hesitant) { await mark(actor, "shaken"); lines.push("Frightened, but already Hesitant, so Panicked instead: Shaken, and moves full Pace plus running die away from the danger."); }
      else lines.push("Frightened: gains the Hesitant Hindrance for the rest of this encounter.");
    }
    else if (/panicked/.test(label)) { await mark(actor, "shaken"); lines.push("Panicked: Shaken, and moves full Pace plus running die away from the danger."); }
    else if (/minor phobia/.test(label)) lines.push("Minor Phobia: add a Minor Phobia Hindrance tied to what scared him.");
    else if (/major phobia/.test(label)) lines.push("Major Phobia: add the Major Phobia Hindrance.");
    else if (/heart attack/.test(label)) lines.push(await heartAttack(actor));
  }
  await note(nameOf(actor), lines);
}

/** Heart Attack: Vigor at -2. Success: Stunned. Failure: Incapacitated and dies in 2d6 rounds unless a Healing roll at -4 saves him. */
async function heartAttack(actor) {
  const mods = [...SWADE.traitMods(actor, { attr: "vigor" }), { label: "Heart Attack", value: -2 }];
  const rollOnce = async () => {
    const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, "vigor"), mods, 1, actor);
    await postRoll({ actor, mode: "trait", subtitle: "Heart Attack: Vigor -2", res, tn: 4 });
    return !res.crit && res.shots[0].total >= 4;
  };
  let ok = await rollOnce();
  while (!ok && SWADE.benniesAvailable(actor) > 0) {
    const again = await foundry.applications.api.DialogV2.confirm({
      window: { title: `${nameOf(actor)}: Heart Attack` }, classes: ["wildcard"], rejectClose: false, yes: { ...BENNY_REROLL }, no: { ...KEEP_RESULT },
      content: `<p>${esc(nameOf(actor))} failed the Vigor roll against the heart attack. Spend a Benny to reroll?</p>`
    });
    if (!again || !(await SWADE.spendBenny(actor))) break;
    ok = await rollOnce();
  }
  if (ok) { await mark(actor, "stunned"); return "Heart Attack: made the Vigor roll, so Stunned."; }
  await mark(actor, "incapacitated");
  const rounds = (await new Roll("2d6").evaluate()).total;
  return `Heart Attack: failed the Vigor roll. Incapacitated, and dies in ${rounds} rounds unless someone makes a Healing roll at -4 (he stays Incapacitated if saved).`;
}

/* ---------- Vehicle Critical Hits ---------- */
/**
 * Applies a drawn Vehicle Critical Hits result. hit = { damage, ap, heavy, name } from the attack that caused it, used by the Crew result.
 * Handling and Top Speed losses are counted on the vehicle (flags.wildcard.crit) so the limits hold over many hits.
 */
export async function applyVehicleCrit(vehicle, results, hit = {}) {
  if (!vehicle || !on()) return;
  const lines = [];
  const crit = foundry.utils.deepClone(vehicle.getFlag(ID, "crit") ?? {});
  for (const { label } of parseResults(results)) {
    if (/guidance|traction|engine/.test(label)) {
      const n = Number(crit.handling) || 0;
      if (n >= 4) lines.push("Guidance/Traction: Handling is already at the -4 limit.");
      else {
        crit.handling = n + 1;
        await vehicle.update({ "system.handling": (Number(vehicle.system.handling) || 0) - 1 });
        lines.push(`Guidance/Traction: Handling -1 (now ${vehicle.system.handling}; -${crit.handling} from Critical Hits).`);
      }
    } else if (/locomotion/.test(label)) {
      const n = Number(crit.speed) || 0;
      const base = Number(crit.speedBase) || Number(vehicle.system.topspeed?.value) || 0;
      if (!base) lines.push("Locomotion: Top Speed -10% (no Top Speed set on the vehicle, so adjust it by hand).");
      else if (n >= 4) lines.push("Locomotion: Top Speed is already down to 60%.");
      else {
        crit.speed = n + 1; crit.speedBase = base;
        const now = Math.round(base * (1 - 0.1 * crit.speed));
        await vehicle.update({ "system.topspeed.value": now });
        lines.push(`Locomotion: Top Speed -10% (now ${now} ${vehicle.system.topspeed?.unit ?? ""}, ${100 - 10 * crit.speed}% of ${base}).`.replace(" ,", ","));
      }
    } else if (/^crew/.test(label)) {
      lines.push(await crewHit(vehicle, hit));
    } else if (/^weapon/.test(label)) {
      const live = vehicle.items.filter(i => i.type === "weapon" && !i.getFlag(ID, "destroyed"));
      if (!live.length) lines.push("Weapon: no working weapons, so this is a Chassis hit instead.");
      else {
        const w = pick(live);
        await w.update({ name: `${w.name} (destroyed)`, [`flags.${ID}.destroyed`]: true });
        lines.push(`Weapon: ${w.name.replace(/ \(destroyed\)$/, "")} is destroyed. "(destroyed)" is added to its name and its crew can no longer fire it.`);
      }
    } else if (/scratch/.test(label)) lines.push("Scratch and Dent: no permanent damage.");
    else if (/chassis/.test(label)) lines.push("Chassis: a hit in the body, no special effect.");
    else if (/system/.test(label)) lines.push("System: the GM picks a system or feature that's lost (or a Chassis hit if it has none).");
  }
  await vehicle.setFlag(ID, "crit", crit);
  await note(`${vehicle.name}: Critical Hit`, lines);
}

/** Crew result: the attack's damage, less the vehicle's Armor (after AP), goes to a random crew member on a damage card. */
async function crewHit(vehicle, hit) {
  const crew = await vehicleOccupants(vehicle);
  if (!crew.length) return "Crew: nobody is on the vehicle's Crew tab, so pick the victim and apply the damage by hand.";
  const victim = pick(crew);
  if (hit.damage == null) return `Crew: ${victim.name} is hit. Subtract the vehicle's Armor from the attack's damage and apply the rest.`;
  const armor = Number(vehicle.system?.toughness?.armor) || 0;
  const eff = Math.max(0, armor - (Number(hit.ap) || 0));
  const left = Math.max(0, Number(hit.damage) - eff);
  if (left <= 0) return `Crew: ${victim.name} is hit, but the vehicle's Armor (${eff}) stops all ${hit.damage} damage.`;
  const tok = victim.token ?? victim.getActiveTokens?.()[0]?.document;
  await postFixedDamage({
    name: `${hit.name ?? "Critical Hit"}: Crew hit`, rolled: left, ap: Number(hit.ap) || 0, heavy: !!hit.heavy,
    formula: `${hit.damage} damage - ${eff} vehicle Armor`, targets: [{ uuid: tok?.uuid ?? victim.uuid, name: tok?.name ?? victim.name }]
  });
  return `Crew: ${victim.name} takes ${left} damage (${hit.damage} less the vehicle's Armor ${eff}). Apply it from the damage card.`;
}

/* ---------- Injury Table ---------- */
const DIE = { agility: "Agility", vigor: "Vigor", strength: "Strength", smarts: "Smarts", spirit: "Spirit" };

/** One die type down (two sides), never below d4. Returns the change, or null when the die is already d4. */
function dieDown(actor, attr) {
  const sides = Number(actor.system?.attributes?.[attr]?.die?.sides) || 4;
  if (sides <= 4) return null;
  return { key: `system.attributes.${attr}.die.sides`, mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: "-2" };
}

/**
 * Adds a named, removable effect for each drawn Injury Table result (the Guts and Head sub-tables are drawn by Foundry and
 * arrive here as their own results). how = "permanent" | "temporary" | "short" | "gritty", from the incapacitation roll.
 */
export async function applyInjury(actor, results, how = "permanent") {
  if (!actor || !on()) return;
  const lasts = { permanent: "Permanent.", temporary: "Goes away when all Wounds are healed.", short: "Short-term: goes away in 24 hours.", gritty: "From Gritty Damage." }[how] ?? "";
  const effects = [], lines = [];
  const add = (name, changes, desc) => {
    effects.push({ name: `Injury: ${name}`, img: "icons/svg/blood.svg", changes: changes.filter(Boolean), description: `${desc} ${lasts}`.trim(), flags: { [ID]: { injury: { how } } } });
    lines.push(`${name}: ${desc}`);
  };
  for (const { label } of parseResults(results)) {
    if (/unmentionables/.test(label)) add("Unmentionables", [], "No game effect.");
    else if (/^arm/.test(label)) { const side = Math.random() < 0.5 ? "Left" : "Right"; add(`${side} arm`, [], `Can't use the ${side.toLowerCase()} arm.`); }
    else if (/^leg/.test(label)) {
      const already = actor.itemTypes?.hindrance?.some(h => /^slow/i.test(h.name)) || actor.effects.some(e => /^Injury: Leg/.test(e.name));
      // Slow (Major) is Pace -2 with the same one-step running die as Minor, so going from Minor to Major is one more Pace only.
      add(already ? "Leg (Slow, Major)" : "Leg (Slow)", already
        ? [{ key: "system.pace.ground", mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: "-1" }]
        : [{ key: "system.pace.ground", mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: "-1" }, { key: "system.pace.running.die", mode: CONST.ACTIVE_EFFECT_MODES.ADD, value: "-2" }],
      already ? "Slow becomes Major: Pace -1 more (-2 in all; the running die stays one type lower), and -2 to Athletics and to resist Athletics (apply that by hand)." : "Slow (Minor): Pace -1, running die one type lower.");
    }
    else if (/broken guts/.test(label)) add("Broken Guts", [dieDown(actor, "agility")], dieDown(actor, "agility") ? "Agility one die type lower." : "Agility would drop a die type, but it is already d4.");
    else if (/battered guts/.test(label)) add("Battered Guts", [dieDown(actor, "vigor")], dieDown(actor, "vigor") ? "Vigor one die type lower." : "Vigor would drop a die type, but it is already d4.");
    else if (/busted guts/.test(label)) add("Busted Guts", [dieDown(actor, "strength")], dieDown(actor, "strength") ? "Strength one die type lower." : "Strength would drop a die type, but it is already d4.");
    else if (/hideous scar/.test(label)) add("Hideous Scar", [], "Ugly (Major) Hindrance.");
    else if (/blinded/.test(label)) {
      const oneEye = actor.itemTypes?.hindrance?.some(h => /one eye/i.test(h.name)) || actor.effects.some(e => /^Injury: Blinded \(One Eye\)/.test(e.name));
      add(oneEye ? "Blinded (Blind)" : "Blinded (One Eye)", [], oneEye ? "Lost the only good eye: Blind Hindrance." : "An eye is damaged: One Eye Hindrance.");
    }
    else if (/brain damage/.test(label)) add("Brain Damage", [dieDown(actor, "smarts")], dieDown(actor, "smarts") ? "Smarts one die type lower." : "Smarts would drop a die type, but it is already d4.");
  }
  if (!effects.length) return;
  try { await actor.createEmbeddedDocuments("ActiveEffect", effects); }
  catch (e) { console.warn("WildCard | couldn't add injury effects", e); lines.push("(Couldn't add the effect to the sheet; add it by hand.)"); }
  await note(`${nameOf(actor)}: Injury`, [...lines, lasts, "Shown on the sheet's Effects tab; delete it there when it heals."]);
}

/* ---------- Tests and Creative Combat ---------- */
/** The table used for Creative Combat: the WildCard setting, or the SWADE core one. */
async function creativeTable() {
  try { const id = game.settings.get(ID, "creativeTable"); if (id) { const t = await fromUuid(id); if (t) return t; } } catch { /* unset */ }
  const pack = game.packs.get("swade-core-rules.swade-tables");
  const e = pack ? (await pack.getIndex()).find(x => /creative combat/i.test(x.name)) : null;
  return e ? pack.getDocument(e._id) : null;
}

/**
 * GM client: the acting character won a Test and chose Distracted or Vulnerable for the target. A raise adds Shaken, or with
 * Creative Combat on, a roll on the Creative Combat table instead (only for a Wild Card in combat, as the rule says).
 */
export async function executeTest({ messageId, choice }) {
  if (choice !== "distracted" && choice !== "vulnerable") return;
  const msg = game.messages.get(messageId);
  const st = msg?.flags?.[ID]?.state, o = st?.outcome;
  if (!st || o?.type !== "test" || msg.flags[ID].testApplied || msg.flags[ID].superseded) return;
  const shot = st.shots?.[0];
  // Only a Test the acting character won has an effect.
  if (st.crit || !shot || !succeeds(st, shot.total)) return;
  const target = await actorFromUuid(o.actorUuid);
  const hero = await actorFromUuid(st.actorUuid);
  if (!target) return ui.notifications.warn("WildCard: the Test target is gone.");
  const raise = shot.total >= st.tn + 4;
  await msg.setFlag(ID, "testApplied", choice);
  const lines = [];
  await mark(target, choice);
  lines.push(`${o.name} is ${choice === "distracted" ? "Distracted" : "Vulnerable"} until the end of their next turn.`);
  if (raise) {
    const table = creativeFor(st) ? await creativeTable() : null;
    if (table) {
      const drawn = await table.draw({ displayChat: true });
      lines.push(...await applyCreative(hero, target, o.name, drawn?.results ?? []));
    } else { await mark(target, "shaken"); lines.push(`Raise: ${o.name} is also Shaken.`); }
  }
  await note(`Test: ${hero?.name ?? st.actorName} vs ${o.name}`, lines);
}

async function applyCreative(hero, target, targetName, results) {
  const lines = [];
  for (const { label } of parseResults(results)) {
    if (/second wind/.test(label)) {
      const w = Number(hero?.system?.wounds?.value) || 0, f = Number(hero?.system?.fatigue?.value) || 0;
      let which = w && f ? null : w ? "wound" : f ? "fatigue" : "none";
      if (!which) which = await foundry.applications.api.DialogV2.wait({
        window: { title: `${hero.name}: Second Wind` }, classes: ["wildcard"], rejectClose: false,
        content: `<p>${esc(hero.name)} may remove a Wound or a level of Fatigue.</p>`,
        buttons: [{ action: "wound", label: "Remove a Wound", default: true }, { action: "fatigue", label: "Remove Fatigue" }]
      }) ?? "wound";
      if (which === "wound") { await hero.update({ "system.wounds.value": w - 1 }); lines.push(`Second Wind: ${hero.name} removes a Wound.`); }
      else if (which === "fatigue") { await hero.update({ "system.fatigue.value": f - 1 }); lines.push(`Second Wind: ${hero.name} removes a level of Fatigue.`); }
      else { await mark(target, "shaken"); lines.push(`Second Wind: ${hero?.name ?? "The hero"} has no Wounds or Fatigue, so ${targetName} is Shaken instead.`); }
    }
    else if (/inspiration/.test(label)) {
      try { await hero.getBenny(); lines.push(`Inspiration: ${hero.name} gets a Benny.`); }
      catch { lines.push(`Inspiration: give ${hero?.name ?? "the hero"} a Benny.`); }
    }
    else if (/double whammy/.test(label)) { await mark(target, "distracted"); await mark(target, "vulnerable"); lines.push(`Double Whammy: ${targetName} is Distracted and Vulnerable.`); }
    else if (/^shaken/.test(label)) { await mark(target, "shaken"); lines.push(`Shaken: ${targetName} is Shaken.`); }
    else if (/setback/.test(label)) lines.push(`Setback: ${targetName} suffers a setback (falls, loses minions, acts rashly, or loses the next turn): GM's call.`);
    else if (/insight/.test(label)) lines.push(`Insight: once this encounter, ${hero?.name ?? "the hero"} adds +d6 to a Trait roll that attacks or affects ${targetName}. If Insight comes up again against them this encounter, ${targetName} is Shaken instead.`);
    else if (/seize the moment/.test(label)) lines.push(`Seize the Moment: after this turn, ${hero?.name ?? "the hero"} takes a whole extra turn (movement too).`);
  }
  return lines;
}

/** The buttons on a Test card: the acting character's owner (or the GM) picks Distracted or Vulnerable for the target. */
export function registerTables() {
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const st = message.flags?.[ID]?.state;
    if (st?.outcome?.type !== "test") return;
    const done = message.flags[ID].testApplied;
    const actor = fromUuidSync(st.actorUuid);
    for (const btn of html.querySelectorAll("[data-wc-test]")) {
      if (!mayAct(message, actor)) { btn.remove(); continue; }
      if (done || message.flags[ID].superseded) {
        btn.disabled = true;
        if (done === btn.dataset.wcTest) btn.classList.add("wc-chosen");
        continue;
      }
      btn.addEventListener("click", ev => {
        ev.preventDefault();
        html.querySelectorAll("[data-wc-test]").forEach(b => { b.disabled = true; });
        toGM({ type: "test", messageId: message.id, choice: btn.dataset.wcTest }, executeTest);
      });
    }
  });
}
