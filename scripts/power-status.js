import { ID, esc, fa } from "./util.js";
import { SWADE } from "./swade.js";
import { rollPool, pickIndex } from "./roll.js";
import { postFixedDamage } from "./damage.js";

const SOCKET = `module.${ID}`;

/**
 * Power statuses: what a successful power puts on its recipients. SWADE's own statuses are used where they fit (Protection, Smite,
 * Flying, Burrowing, Distracted, Vulnerable, Entangled, Bound). The rest are WildCard's own, ids prefixed "wc-", registered here so
 * they show in the token HUD and the GM can add or remove them by hand too.
 */
export const POWER_STATUSES = [
  { id: "wc-invisibility", name: "Invisible (power)", img: "icons/magic/perception/silhouette-stealth-shadow.webp", description: "Invisibility: anything against them that needs sight is at -4 (-6 with a raise). The token stays on the map." },
  { id: "wc-blinded", name: "Blinded (power)", img: "icons/svg/daze.svg", description: "Blind: -2 to all actions that need sight (-4 with a raise). Vigor at the end of each turn: success removes 2 points, a raise ends it." },
  { id: "wc-deflection", name: "Deflection", img: "icons/magic/defensive/barrier-shield-dome-deflect-blue.webp", description: "Deflection: attackers subtract 2 from melee or ranged attacks (both with a raise). A ranged weapon used in melee always takes it." },
  { id: "wc-arcane-protection", name: "Arcane Protection", img: "icons/magic/defensive/shield-barrier-glowing-triangle-blue.webp", description: "Arcane Protection: hostile powers are at -2 to affect them (-4 with a raise), and their damage is reduced by the same." },
  { id: "wc-boost", name: "Boosted", img: "icons/svg/upgrade.svg", description: "Boost Trait: the chosen trait is one die type higher (two with a raise)." },
  { id: "wc-lower", name: "Lowered", img: "icons/svg/downgrade.svg", description: "Lower Trait: the chosen trait is one die type lower (two with a raise), minimum d4. Spirit at the end of each turn: success improves it one step, a raise ends it." },
  { id: "wc-speed", name: "Speed", img: "icons/svg/wingfoot.svg", description: "Speed: Pace and running are doubled. With a raise, no running penalty." },
  { id: "wc-sloth", name: "Sloth", img: "icons/magic/control/debuff-energy-snare-blue.webp", description: "Sloth: movement is halved (with a raise, moving is also an action). Spirit at the end of each turn to shake it off." },
  { id: "wc-growth", name: "Growth", img: "icons/magic/control/silhouette-grow-shrink-blue.webp", description: "Growth: Size +1, Strength +1 die type and Toughness +1 per step." },
  { id: "wc-shrink", name: "Shrink", img: "icons/magic/control/silhouette-grow-shrink-tan.webp", description: "Shrink: Size -1, Strength -1 die type and Toughness -1 per step (to Size -2, d4, Toughness 2)." },
  { id: "wc-warriors-gift", name: "Warrior's Gift", img: "icons/magic/control/buff-strength-muscle-damage-orange.webp", description: "Warrior's Gift: has a Combat Edge (the Improved version with a raise) while this lasts." },
  { id: "wc-darksight", name: "Darksight", img: "icons/magic/perception/eye-ringed-green.webp", description: "Darksight: ignores up to 4 points of Illumination penalties (6 with a raise, and can see in pitch darkness)." },
  { id: "wc-damage-field", name: "Damage Field", img: "icons/svg/fire-shield.svg", description: "Damage Field: at the end of their turn, everyone adjacent takes 2d4 damage (2d6 with the Damage modifier)." },
  { id: "wc-intangible", name: "Intangible", img: "icons/magic/control/silhouette-aura-energy.webp", description: "Intangibility: can't affect or be affected by the physical world; still hurt by powers and magic items (that damage -4 with a raise)." },
  { id: "wc-asleep", name: "Asleep", img: "icons/svg/sleep.svg", description: "Slumber: asleep for an hour. Loud noise or shaking gives another Spirit roll." },
  { id: "wc-puppet", name: "Puppet", img: "icons/magic/control/control-influence-puppet.webp", description: "Puppet: obeys commands that don't directly harm themselves or those they care about (completely controlled with a raise)." },
  { id: "wc-wall-walker", name: "Wall Walker", img: "icons/svg/ladder.svg", description: "Wall Walker: walks on walls and ceilings at half Pace (full Pace and may run with a raise); +4 to Athletics to climb or hold on." },
  { id: "wc-detect-arcana", name: "Detect Arcana", img: "icons/magic/perception/third-eye-blue-red.webp", description: "Detect Arcana: sees supernatural people, things and effects; ignores up to 4 points of penalties to attack magically hidden foes (all with a raise)." },
  { id: "wc-conceal-arcana", name: "Conceal Arcana", img: "icons/magic/perception/shadow-stealth-eyes-purple.webp", description: "Conceal Arcana: hidden from detect arcana and similar detection." },
  { id: "wc-farsight", name: "Farsight", img: "icons/magic/perception/orb-eye-scrying.webp", description: "Farsight: sees in detail up to a mile away; with a raise, range penalties are halved." },
  { id: "wc-env-protection", name: "Environmental Protection", img: "icons/equipment/head/helm-environment-protection.webp", description: "Environmental Protection: can breathe, speak and move normally in a hostile environment." },
  { id: "wc-speak-language", name: "Speak Language", img: "icons/skills/social/diplomacy-writing-letter.webp", description: "Speak Language: speaks, reads and writes another language (slang and dialect too with a raise)." },
  { id: "wc-mind-link", name: "Mind Link", img: "icons/magic/control/energy-stream-link-blue.webp", description: "Mind Link: telepathic link to the others in it, a mile (five with a raise). A Wound to one makes the others roll Smarts or be Shaken." },
  { id: "wc-disguise", name: "Disguise", img: "icons/equipment/head/mask-carved-wood-white.webp", description: "Disguise: looks like someone else; Notice at -2 (-4 with a raise) to see through it." },
  { id: "wc-beast-friend", name: "Beast Friend", img: "icons/svg/pawprint.svg", description: "Beast Friend: this animal obeys simple commands from the caster." },
  { id: "wc-empathy", name: "Empathy", img: "icons/magic/life/heart-hand-gold-green.webp", description: "Empathy: the caster gets +1 (+2 with a raise) to Intimidation, Persuasion, Performance and Taunt against them." },
  { id: "wc-shape-change", name: "Shape Change", img: "icons/magic/control/silhouette-hold-change-blue.webp", description: "Shape Change: in another creature's form (with a raise, Strength and Vigor one die type higher)." }
];

/** Adds WildCard's power statuses to Foundry's list, after SWADE's. Runs at init. */
export function registerPowerStatuses() {
  for (const s of POWER_STATUSES) {
    if (CONFIG.statusEffects.some(e => e.id === s.id)) continue;
    CONFIG.statusEffects.push({ ...s, _id: `${s.id.replace(/[^a-z]/gi, "")}0000000000000000`.slice(0, 16) });
  }
}

/* ---------- What each power puts on ---------- */

const ROUNDS5 = { value: 5, units: "rounds", expiry: "turnEndPrompt" };
const SHAKE = { value: 1, units: "rounds", expiry: "turnEnd" };
const secs = n => ({ value: n, units: "seconds" });
const add = (key, value) => ({ key, type: "add", value: String(value) });
const set = (key, value) => ({ key, type: "override", value: String(value) });
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
const swadeStatus = id => CONFIG.statusEffects.find(s => s.id === id);

/** The change key for a trait die: an attribute by key ("strength"), a skill by name ("Fighting"). */
const traitKey = t => t.type === "attribute" ? `system.attributes.${t.name}.die.sides` : `@Skill{${t.name}}[system.die.sides]`;
const traitLabel = t => t.type === "attribute" ? cap(t.name) : t.name;

/**
 * Per SWADE swid. `make(ctx)` returns { status, name, changes, duration, flag } for a recipient, or null when the choice doesn't fit it.
 * ctx = { raise, choice, recipient, steps }. SWADE clamps attribute and skill dice itself (never below d4, +1 per step above d12),
 * and Size changes Toughness by itself when Toughness is calculated automatically.
 */
export const POWERS = {
  "protection": { make: ({ raise }) => ({ status: "protection", name: raise ? "Protection (Toughness +2)" : "Protection (Armor +2)",
    changes: [raise ? add("system.stats.toughness.value", 2) : add("system.stats.toughness.armor", 2)], duration: ROUNDS5 }) },
  "smite": { choice: "weapon", make: ({ raise, choice, recipient, recipientUuid }) => {
    // A list, not an object keyed by uuid: Foundry splits dotted keys when it saves flags.
    const pick = (choice.weapons ?? []).find?.(x => x.uuid === recipientUuid || x.uuid === recipient.uuid);
    const w = recipient.items.get(pick?.id ?? choice.weapon ?? "");
    if (!w) return null;
    return { status: "smite", name: `Smite: ${w.name} (+${raise ? 4 : 2} damage)`, duration: ROUNDS5, flag: { weaponId: w.id, bonus: raise ? 4 : 2 } };
  } },
  "fly": { make: ({ raise }) => ({ status: "flying", name: `Fly (Pace ${raise ? 24 : 12})`, duration: ROUNDS5,
    changes: [set("system.pace.fly", raise ? 24 : 12), set("system.pace.base", "fly")] }) },
  "burrow": { make: ({ raise, recipient }) => {
    const ground = Number(recipient.system?.pace?.ground) || 6, p = raise ? ground : Math.ceil(ground / 2);
    return { status: "burrowing", name: `Burrow (Pace ${p})`, duration: ROUNDS5, changes: [set("system.pace.burrow", p), set("system.pace.base", "burrow")] };
  } },
  "invisibility": { make: ({ raise }) => ({ status: "wc-invisibility", name: `Invisible (-${raise ? 6 : 4})`, duration: ROUNDS5, flag: { penalty: raise ? 6 : 4 } }) },
  "blind": { strong: true, shake: "vigor", make: ({ raise }) => ({ status: "wc-blinded", name: `Blinded (-${raise ? 4 : 2})`, duration: SHAKE,
    changes: [add("system.stats.globalMods.trait", raise ? -4 : -2)], flag: { penalty: raise ? 4 : 2 }, shake: "vigor" }) },
  "confusion": { choice: "confusion", make: ({ raise, choice }) => {
    const states = raise ? ["distracted", "vulnerable"] : [choice.state === "vulnerable" ? "vulnerable" : "distracted"];
    return { status: states, name: `Confusion (${states.map(cap).join(" and ")})`, duration: swadeStatus("distracted")?.duration ?? { value: 1, units: "rounds", expiry: "turnEnd" } };
  } },
  "entangle": { make: ({ raise }) => ({ status: raise ? ["bound", "distracted", "vulnerable"] : ["entangled", "vulnerable"], name: raise ? "Entangle (Bound)" : "Entangle (Entangled)", duration: null }) },
  "deflection": { choice: "kind", make: ({ raise, choice }) => {
    const kinds = raise ? ["melee", "ranged"] : [choice.kind === "melee" ? "melee" : "ranged"];
    return { status: "wc-deflection", name: `Deflection (${raise ? "melee and ranged" : kinds[0]})`, duration: ROUNDS5, flag: { kinds } };
  } },
  "arcane-protection": { make: ({ raise }) => ({ status: "wc-arcane-protection", name: `Arcane Protection (-${raise ? 4 : 2})`, duration: ROUNDS5, flag: { penalty: raise ? 4 : 2 } }) },
  "boostlower-trait": { choice: "boostLower", strong: true, make: ({ raise, choice, recipient }) => {
    const t = choice.trait;
    if (!t?.name) return null;
    if (t.type === "skill" && !recipient.items.find(i => i.type === "skill" && i.name === t.name)) return null;
    const steps = raise ? 2 : 1, lower = choice.mode === "lower";
    return { status: lower ? "wc-lower" : "wc-boost", name: `${lower ? "Lower" : "Boost"} ${traitLabel(t)} (${lower ? "-" : "+"}${steps} step${steps > 1 ? "s" : ""})`,
      duration: lower ? SHAKE : ROUNDS5, changes: [add(traitKey(t), (lower ? -2 : 2) * steps)], flag: { steps, trait: t }, shake: lower ? "spirit" : null };
  } },
  "slothspeed": { choice: "speedSloth", strong: true, make: ({ raise, choice, recipient }) => {
    if (choice.mode === "sloth") {
      const ground = Number(recipient.system?.pace?.ground) || 6;
      return { status: "wc-sloth", name: `Sloth (Pace ${Math.ceil(ground / 2)}${raise ? ", moving is an action" : ""})`, duration: SHAKE, changes: [set("system.pace.ground", Math.ceil(ground / 2))], shake: "spirit" };
    }
    return { status: "wc-speed", name: `Speed (Pace x2${raise ? ", no running penalty" : ""}${choice.quickness ? ", Quickness" : ""})`, duration: ROUNDS5,
      changes: [{ key: "system.pace.ground", type: "multiply", value: "2" }] };
  } },
  "growthshrink": { choice: "growthShrink", make: ({ choice, recipient }) => {
    const shrink = choice.mode === "shrink", size = Number(recipient.system?.stats?.size) || 0;
    let steps = Math.max(1, Number(choice.steps) || 1);
    if (shrink) steps = Math.max(0, Math.min(steps, size + 2));
    if (!steps) return null;
    const changes = [add("system.stats.size", shrink ? -steps : steps), add("system.attributes.strength.die.sides", (shrink ? -2 : 2) * steps)];
    // The floor of 2 is on Toughness without armour.
    const tough = recipient.system?.stats?.toughness ?? {};
    const base = (Number(tough.value) || 0) - (Number(tough.armor) || 0);
    if (!recipient.system?.details?.autoCalcToughness) changes.push(add("system.stats.toughness.value", shrink ? -Math.min(steps, Math.max(0, base - 2)) : steps));
    else if (shrink && base - steps < 2) changes.push(add("system.stats.toughness.value", Math.min(steps, 2 - (base - steps))));
    return { status: shrink ? "wc-shrink" : "wc-growth", name: `${shrink ? "Shrink" : "Growth"} (Size ${shrink ? "-" : "+"}${steps})`, duration: ROUNDS5, changes, flag: { steps } };
  } },
  "warriors-gift": { choice: "edge", make: ({ raise, choice }) => ({ status: "wc-warriors-gift", name: `Warrior's Gift (${choice.edgeName ?? "Combat Edge"}${raise && choice.improved ? ", Improved" : ""})`, duration: ROUNDS5, flag: { edge: choice.edge ?? null } }) },
  "darksight": { make: ({ raise }) => ({ status: "wc-darksight", name: `Darksight (ignores ${raise ? 6 : 4})`, duration: secs(3600), flag: { ignore: raise ? 6 : 4 } }) },
  "damage-field": { choice: "damageField", make: ({ choice }) => ({ status: "wc-damage-field", name: `Damage Field (${choice.damage2d6 ? "2d6" : "2d4"})`, duration: ROUNDS5, flag: { dice: choice.damage2d6 ? "2d6" : "2d4" } }) },
  "intangibility": { make: ({ raise, choice }) => ({ status: "wc-intangible", name: `Intangible${raise ? " (power damage -4)" : ""}`, duration: choice.unwilling ? SHAKE : ROUNDS5,
    flag: { reduce: raise ? 4 : 0, unwilling: !!choice.unwilling }, shake: choice.unwilling ? "spirit" : null }) },
  "slumber": { resist: "slumber", make: () => ({ status: "wc-asleep", name: "Asleep", duration: secs(3600) }) },
  "puppet": { resist: "opposed", make: ({ raise }) => ({ status: "wc-puppet", name: raise ? "Puppet (completely controlled)" : "Puppet", duration: ROUNDS5 }) },
  "wall-walker": { make: ({ raise }) => ({ status: "wc-wall-walker", name: `Wall Walker (${raise ? "full Pace" : "half Pace"})`, duration: ROUNDS5 }) },
  "detectconceal-arcana": { choice: "detectConceal", make: ({ raise, choice }) => choice.mode === "conceal"
    ? { status: "wc-conceal-arcana", name: "Conceal Arcana", duration: secs(3600) }
    : { status: "wc-detect-arcana", name: `Detect Arcana${raise ? " (raise)" : ""}`, duration: ROUNDS5, flag: { ignore: raise ? 99 : 4 } } },
  "farsight": { make: ({ raise }) => ({ status: "wc-farsight", name: `Farsight${raise ? " (range penalties halved)" : ""}`, duration: ROUNDS5 }) },
  "environmental-protection": { make: () => ({ status: "wc-env-protection", name: "Environmental Protection", duration: secs(3600) }) },
  "speak-language": { make: ({ raise }) => ({ status: "wc-speak-language", name: `Speak Language${raise ? " (slang and dialect)" : ""}`, duration: secs(600) }) },
  "mind-link": { make: ({ raise }) => ({ status: "wc-mind-link", name: `Mind Link (${raise ? 5 : 1} mile${raise ? "s" : ""})`, duration: secs(1800) }) },
  "disguise": { make: ({ raise }) => ({ status: "wc-disguise", name: `Disguise (Notice -${raise ? 4 : 2})`, duration: secs(600) }) },
  "beast-friend": { make: () => ({ status: "wc-beast-friend", name: "Beast Friend", duration: secs(600) }) },
  "empathy": { resist: "opposed", make: ({ raise }) => ({ status: "wc-empathy", name: `Empathy (+${raise ? 2 : 1})`, duration: ROUNDS5, flag: { bonus: raise ? 2 : 1 } }) },
  "shape-change": { make: ({ raise }) => ({ status: "wc-shape-change", name: `Shape Change${raise ? " (Str and Vig +1 step)" : ""}`, duration: ROUNDS5 }) }
};
// Growth/Shrink and Intangibility are opposed only when cast on an unwilling (hostile) target.
POWERS["growthshrink"].resist = "unwilling";
POWERS["intangibility"].resist = "unwilling";

/** The power's entry, by SWADE swid; null for powers WildCard doesn't handle. */
export function powerSpec(item) {
  const swid = item?.system?.swid;
  return (swid && POWERS[swid]) ? { swid, ...POWERS[swid] } : null;
}

/**
 * Active Effect data for one recipient of a successful casting, or null when it doesn't apply to them.
 * flags.wildcard.power carries what WildCard reads later: the card, the casting's rank (1 success, 2 raise), the choice and the caster.
 */
export function buildEffect({ item, spec, raise = false, choice = {}, recipient, recipientUuid = null, caster, messageId }) {
  if (!spec) return null;
  const m = spec.make({ raise: !!raise, choice: choice ?? {}, recipient, recipientUuid: recipientUuid ?? recipient?.uuid });
  if (!m) return null;
  const statuses = Array.isArray(m.status) ? m.status : [m.status];
  const main = statuses[0];
  const img = POWER_STATUSES.find(s => s.id === main)?.img ?? swadeStatus(main)?.img ?? item?.img;
  const data = {
    name: m.name, img, statuses, origin: caster?.uuid ?? null,
    description: POWER_STATUSES.find(s => s.id === main)?.description ?? "",
    system: { changes: m.changes ?? [] },
    flags: { [ID]: { power: { messageId, swid: spec.swid, raise: !!raise, rank: raise ? 2 : 1, choice: choice ?? {}, casterUuid: caster?.uuid ?? null, shake: m.shake ?? null, ...(m.flag ?? {}) } } }
  };
  if (m.duration) data.duration = { ...m.duration };
  return data;
}

export const powerEffectsOn = () => { try { return game.settings.get(ID, "powerEffects"); } catch { return false; } };

/* ---------- Casting: recipients, choices, resistance ---------- */

/** A recipient uuid (token or actor) as { token, actor }. */
function resolve(uuid) {
  let doc = null;
  try { doc = fromUuidSync(uuid); } catch { /* gone */ }
  if (!doc) return { token: null, actor: null };
  if (doc.documentName === "Token") return { token: doc, actor: doc.actor };
  if (doc.documentName === "Actor") return { token: doc.getActiveTokens?.(false, true)?.[0] ?? null, actor: doc };
  return { token: null, actor: null };
}
const dispositionOf = (token, actor) => token?.disposition ?? actor?.prototypeToken?.disposition ?? CONST.TOKEN_DISPOSITIONS.FRIENDLY;
/** Two dispositions on opposite sides. Secret counts as hostile (it hides a foe); Neutral is on no side. */
export function isHostile(a, b) {
  const side = d => d === CONST.TOKEN_DISPOSITIONS.FRIENDLY ? 1 : d < 0 ? -1 : 0;
  return side(a) * side(b) === -1;
}
const hostile = isHostile;

/**
 * The caster's token, wherever the GM is looking: an unlinked token's own, else the linked actor's token on the scene given
 * (a Scene, or the uuid of a token on it, such as a target), else one on the viewed scene.
 */
export function casterTokenFor(actor, near = null) {
  if (!actor) return null;
  if (actor.isToken) return actor.token;
  const scene = typeof near === "string" ? resolve(near).token?.parent : near;
  return scene?.tokens?.find(t => t.actorLink && t.actorId === actor.id) ?? actor.getActiveTokens?.(false, true)?.[0] ?? null;
}

/** Who the power lands on: the targeted tokens, or the caster when nothing is targeted or the power's range is Self. */
function recipientsFor(power, caster, casterToken, targets) {
  const self = /^\s*self\s*$/i.test(String(power.system?.range ?? ""));
  if (targets?.length && !self) return targets.map(t => ({ uuid: t.uuid, name: t.name }));
  return [{ uuid: casterToken?.uuid ?? caster.uuid, name: casterToken?.name ?? caster.name }];
}

/**
 * The card state's record of a handled power, or null (setting off, or a power WildCard doesn't handle).
 * { swid, choice, recipients: [{ uuid, name }], resist: [{ uuid, total }] | null }
 */
export function makePowerFx({ power, caster, casterToken = null, targets = [], choice = {}, resist = null }) {
  if (!powerEffectsOn()) return null;
  const spec = powerSpec(power);
  if (!spec) return null;
  return { swid: spec.swid, choice: choice ?? {}, recipients: recipientsFor(power, caster, casterToken, targets), resist: resist ?? null, casterUuid: casterToken?.uuid ?? null };
}

/** How a recipient resists: "opposed" (Spirit against the caster's total), "slumber" (Spirit against 4) or null. */
export function resistKind(spec, casterToken, recipientToken) {
  if (spec?.resist === "opposed" || spec?.resist === "slumber") return spec.resist;
  if (spec?.resist === "unwilling") return hostile(dispositionOf(casterToken, casterToken?.actor), dispositionOf(recipientToken, recipientToken?.actor)) ? "opposed" : null;
  return null;
}

/** Each resisting recipient rolls Spirit (posted like a Test's resistance roll). Returns [{ uuid, total }], or null when nobody resists. */
export async function rollResistance(spec, power, caster, casterToken, recipients) {
  const out = [];
  for (const rcp of recipients) {
    const { token, actor } = resolve(rcp.uuid);
    if (!actor || !resistKind(spec, casterToken, token)) continue;
    const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, "spirit"), SWADE.traitMods(actor, { attr: "spirit" }), 1, actor);
    const total = res.shots[0].total;
    await res.roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${rcp.name} resists ${caster.name}'s ${power.name} with Spirit: ${total}` });
    out.push({ uuid: rcp.uuid, total });
  }
  return out.length ? out : null;
}

const ATTRS = ["agility", "smarts", "spirit", "strength", "vigor"];
/**
 * The choices a power needs, asked before the casting dialog. Resolves to the choice object, {} when none is needed,
 * or null when the player closed a dialog.
 */
export async function askPowerChoice(power, caster, recipients) {
  const spec = powerSpec(power);
  if (!spec) return {};
  const title = `${caster.name}: ${power.name}`;
  const pick = async (labels, label) => pickIndex(title, labels, label);
  const strongQ = async () => { const i = await pick(["Normal", "Strong: the shake-off roll is at -2"], "Strong modifier"); return i === null ? null : i === 1; };
  const c = {};
  switch (spec.choice) {
    case "kind": { const i = await pick(["Ranged attacks", "Melee attacks"], "Attackers subtract 2 from (a raise covers both)"); if (i === null) return null; c.kind = i ? "melee" : "ranged"; break; }
    case "confusion": { const i = await pick(["Distracted", "Vulnerable"], "Targets become (a raise gives both)"); if (i === null) return null; c.state = i ? "vulnerable" : "distracted"; break; }
    case "detectConceal": { const i = await pick(["Detect Arcana", "Conceal Arcana"], "Which"); if (i === null) return null; c.mode = i ? "conceal" : "detect"; break; }
    case "damageField": { const i = await pick(["2d4 damage", "Damage modifier: 2d6"], "Damage"); if (i === null) return null; c.damage2d6 = i === 1; break; }
    case "boostLower": {
      const m = await pick(["Boost a trait", "Lower a trait"], "Boost or lower");
      if (m === null) return null;
      c.mode = m ? "lower" : "boost";
      const skills = [...new Set(recipients.flatMap(r => (resolve(r.uuid).actor?.itemTypes?.skill ?? []).map(s => s.name)))].sort();
      const traits = [...ATTRS.map(a => ({ type: "attribute", name: a })), ...skills.map(s => ({ type: "skill", name: s }))];
      const t = await pick(traits.map(traitLabel), "Trait");
      if (t === null) return null;
      c.trait = traits[t];
      if (c.mode === "lower") { const s = await strongQ(); if (s === null) return null; c.strong = s; }
      break;
    }
    case "speedSloth": {
      const m = await pick(["Speed", "Sloth"], "Speed or sloth");
      if (m === null) return null;
      c.mode = m ? "sloth" : "speed";
      if (m) { const s = await strongQ(); if (s === null) return null; c.strong = s; }
      else { const q = await pick(["No Quickness", "Quickness: the Multi-Action penalty is 2 less"], "Quickness modifier"); if (q === null) return null; c.quickness = q === 1; }
      break;
    }
    case "growthShrink": {
      const m = await pick(["Growth", "Shrink"], "Growth or shrink");
      if (m === null) return null;
      c.mode = m ? "shrink" : "growth";
      const s = await pick(["1 step (2 PP)", "2 steps (4 PP)", "3 steps (6 PP)", "4 steps (8 PP)", "5 steps (10 PP)"], "Size steps");
      if (s === null) return null;
      c.steps = s + 1;
      break;
    }
    case "weapon": {
      c.weapons = [];
      for (const r of recipients) {
        const weapons = resolve(r.uuid).actor?.itemTypes?.weapon ?? [];
        if (!weapons.length) continue;
        const i = weapons.length === 1 ? 0 : await pickIndex(`${title}: ${r.name}`, weapons.map(w => w.name), "Weapon");
        if (i === null) return null;
        c.weapons.push({ uuid: r.uuid, id: weapons[i].id });
      }
      break;
    }
    case "edge": { const e = await askGiftEdge(caster, pick); if (e === null) return null; Object.assign(c, e); break; }
  }
  if (spec.swid === "blind") { const s = await strongQ(); if (s === null) return null; c.strong = s; }
  return c;
}

/**
 * Warrior's Gift's list: the core rules' Combat Edges whose Rank requirement the caster meets (other requirements don't count).
 * Each entry is { uuid, name, improved }, improved being the uuid of its "Improved" Edge when there is one.
 */
export async function giftEdges(caster) {
  const pack = game.packs.get("swade-core-rules.swade-edges");
  if (!pack) return [];
  const docs = await pack.getDocuments();
  const rank = Math.max(0, (CONFIG.SWADE?.ranks ?? []).indexOf(caster?.system?.advances?.rank));
  const needs = d => Number((d.system.requirements ?? []).find(q => q.type === "rank")?.value) || 0;
  return docs.filter(d => /combat/i.test(d.system.category ?? "") && needs(d) <= rank)
    .map(d => ({ uuid: d.uuid, name: d.name, improved: docs.find(x => x.name === `Improved ${d.name}`)?.uuid ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Warrior's Gift's Edge choice. With no Edge list (no core rules compendium) the status goes on without an Edge. */
async function askGiftEdge(caster, pick) {
  const list = await giftEdges(caster);
  if (!list.length) { ui.notifications.warn("WildCard: no Combat Edges found in the core rules compendium; Warrior's Gift will go on without an Edge."); return {}; }
  const i = await pick(list.map(e => e.name), "Combat Edge (a raise adds its Improved version)");
  if (i === null) return null;
  return { edge: list[i].uuid, edgeName: list[i].name, improved: list[i].improved };
}

/* ---------- Applying (on the GM's client) ---------- */

/** Ask the GM's client to apply this card's power statuses. The payload is only the card id and the operation. */
export async function requestPowerApply(messageId, op = "apply") {
  if (game.user.isGM) return executePowerApply({ messageId, op });
  if (!game.users.activeGM) return ui.notifications.warn("WildCard: a GM must be online to put the power's effect on.");
  game.socket.emit(SOCKET, { type: "power", messageId, op });
}

/** The socket router's check: the GM, or the player who may act on this card (as for its other buttons). Undo is the GM's. */
export function powerRequestAllowed(data, senderId) {
  const user = game.users.get(senderId);
  if (!user) return false;
  if (user.isGM) return true;
  if (data.op !== "apply") return false;
  const msg = game.messages.get(data.messageId);
  const caster = msg ? resolve(msg.flags?.[ID]?.state?.actorUuid ?? "").actor : null;
  if (!caster?.testUserPermission(user, "OWNER")) return false;
  const mine = user.character;
  return msg.author?.id === user.id || (!!mine && (mine.id === caster.id || mine.id === caster.baseActor?.id));
}

const durText = d => {
  if (!d) return "";
  if (d.units === "rounds") return d.expiry === "turnEnd" && d.value === 1 ? ", until shaken off" : `, ${d.value} round${d.value === 1 ? "" : "s"}`;
  if (d.units === "seconds") return d.value >= 3600 ? `, ${d.value / 3600} hour${d.value > 3600 ? "s" : ""}` : `, ${d.value / 60} minutes`;
  return "";
};
/** Castings that don't stack: the same power with the same choice (trait, weapon, kind, mode). */
const castingKey = p => {
  const c = p?.choice ?? {};
  const k = { "boostlower-trait": `${c.mode}:${c.trait?.type}:${c.trait?.name}`, "deflection": c.kind ?? "", "growthshrink": c.mode ?? "", "slothspeed": c.mode ?? "", "detectconceal-arcana": c.mode ?? "", "smite": p?.weaponId ?? "" }[p?.swid];
  return `${p?.swid}|${k ?? ""}`;
};

async function removeEffects(uuids) {
  for (const u of uuids ?? []) {
    try { const e = fromUuidSync(u); if (e) await e.delete(); } catch (e) { console.warn("WildCard | couldn't remove a power effect", u, e); }
  }
}

/**
 * GM: apply a power card's statuses, or undo them. Apply first removes the effects of the card this one rerolled (so a reroll
 * never leaves two), then works out each recipient: the card's result, the recipient's resistance, and an earlier casting of
 * the same power and choice (the stronger one stays). The card keeps the effect uuids (powerApplied) and its lines (powerLines).
 */
export async function executePowerApply({ messageId, op = "apply" }) {
  if (!game.user.isGM) return;
  const msg = game.messages.get(messageId);
  const f = msg?.flags?.[ID], st = f?.state, pfx = st?.powerFx;
  if (!pfx) return;
  if (op === "undo") {
    if (!f.powerApplied?.length || f.powerUndone) return;
    await removeEffects(f.powerApplied);
    return msg.update({ [`flags.${ID}.powerApplied`]: [], [`flags.${ID}.powerUndone`]: true, [`flags.${ID}.powerLines`]: [...(f.powerLines ?? []), "Undone by the GM."] });
  }
  if (f.powerApplied !== undefined) return;
  // Turned off since the casting (a later reroll): leave every effect as it is. Undo above still works.
  if (!powerEffectsOn()) return msg.update({ [`flags.${ID}.powerApplied`]: [], [`flags.${ID}.powerLines`]: ["Apply power effects is off: nothing was put on or taken off."] });
  if (pfx.from) {
    const old = game.messages.get(pfx.from);
    if (old?.flags?.[ID]?.powerApplied?.length) {
      await removeEffects(old.flags[ID].powerApplied);
      await old.update({ [`flags.${ID}.powerApplied`]: [], [`flags.${ID}.powerLines`]: ["Rerolled below: these effects were taken off."] });
    }
  }
  let item = null;
  try { item = fromUuidSync(st.itemUuid); } catch { /* gone */ }
  const spec = powerSpec(item);
  const caster = resolve(st.actorUuid).actor;
  // The casting client's own token for the caster; older cards fall back to the caster's token on the first recipient's scene.
  const casterToken = (pfx.casterUuid ? resolve(pfx.casterUuid).token : null) ?? casterTokenFor(caster, pfx.recipients?.[0]?.uuid);
  const total = Number(st.shots?.[0]?.total) || 0;
  const success = !!spec && !st.crit && total >= (st.pp?.tn ?? st.tn);
  const lines = [], applied = [];
  if (!success) lines.push(`No effect: ${item?.name ?? "the power"} failed.`);
  else for (const rcp of pfx.recipients ?? []) {
    const { token, actor } = resolve(rcp.uuid);
    if (!actor) { lines.push(`${rcp.name} is gone: nothing put on.`); continue; }
    let raise = total >= st.tn + 4;
    const kind = resistKind(spec, casterToken, token);
    const res = (pfx.resist ?? []).find(x => x.uuid === rcp.uuid);
    if (kind === "opposed" && res) {
      // The defender wins ties: their Spirit must meet or exceed the caster's total.
      if (total <= res.total) { lines.push(`${rcp.name} resisted (Spirit ${res.total}).`); continue; }
      raise = total >= res.total + 4;
    }
    if (kind === "slumber" && res) {
      const spirit = res.total - (raise ? 2 : 0);
      if (spirit >= 4) { lines.push(`${rcp.name} stayed awake (Spirit ${spirit}${raise ? ", -2 for the raise" : ""}).`); continue; }
    }
    const choice = { ...(pfx.choice ?? {}), ...(spec.resist === "unwilling" && kind === "opposed" ? { unwilling: true } : {}) };
    const data = buildEffect({ item, spec, raise, choice, recipient: actor, recipientUuid: rcp.uuid, caster, messageId });
    if (!data) { lines.push(`${rcp.name}: nothing to put on (the choice doesn't fit them).`); continue; }
    const key = castingKey(data.flags[ID].power);
    const same = actor.effects.filter(e => e.flags?.[ID]?.power && castingKey(e.flags[ID].power) === key);
    if (same.some(e => (e.flags[ID].power.rank ?? 1) > data.flags[ID].power.rank)) { lines.push(`${rcp.name} already has a stronger ${item.name}: kept it.`); continue; }
    if (same.length) await actor.deleteEmbeddedDocuments("ActiveEffect", same.map(e => e.id));
    const [made] = await actor.createEmbeddedDocuments("ActiveEffect", [data]);
    if (!made) continue;
    applied.push(made.uuid);
    lines.push(`${data.name} on ${rcp.name}${durText(data.duration)}.`);
    await afterApply(made, actor, spec, choice, raise);
  }
  await msg.update({ [`flags.${ID}.powerApplied`]: applied, [`flags.${ID}.powerLines`]: lines });
}

/** Every actor in the world, with the unlinked tokens' own actors on every scene. */
function everyActor() {
  const out = [...game.actors];
  for (const s of game.scenes) for (const t of s.tokens) if (!t.actorLink && t.actor) out.push(t.actor);
  return out;
}

/** May this user use the Backlash button on this card? The GM, or whoever may act on the caster's card. */
export function backlashAllowed(data, senderId) {
  return powerRequestAllowed({ ...data, op: "apply" }, senderId);
}

/**
 * Backlash (SWADE): a Critical Failure when activating a power costs the caster a level of Fatigue, and all their active powers end
 * at once. GM client. Ends every power effect WildCard put on for this caster, on anyone, and effects on anyone that came from the
 * caster's own power items (SWADE's dragged effects). A power kept up some other way is ended by hand.
 */
export async function executeBacklash({ messageId }) {
  if (!game.user.isGM) return;
  const msg = game.messages.get(messageId);
  const f = msg?.flags?.[ID], st = f?.state;
  if (!st || st.mode !== "power" || !st.crit || f.backlash || f.superseded) return;
  const caster = resolve(st.actorUuid).actor;
  if (!caster) return ui.notifications.warn("WildCard: the caster is gone.");
  await msg.setFlag(ID, "backlash", true);
  const lines = [];
  const fat = caster.system?.fatigue ?? {};
  const v = Number(fat.value) || 0, max = Number(fat.max) || 2;
  if (v < max) { await caster.update({ "system.fatigue.value": v + 1 }); lines.push(`${caster.name} takes a level of Fatigue (${v + 1} of ${max}).`); }
  else { await SWADE.setStatus(caster, "incapacitated", true); lines.push(`${caster.name} was already at ${max} Fatigue, so is Incapacitated.`); }
  const prefix = `${caster.uuid}.Item.`;
  const fromPower = e => {
    const o = String(e.origin ?? "");
    if (!o.startsWith(prefix)) return false;
    return caster.items.get(o.slice(prefix.length).split(".")[0])?.type === "power";
  };
  const ended = [];
  for (const a of everyActor()) {
    const gone = a.effects.filter(e => e.flags?.[ID]?.power?.casterUuid === caster.uuid || fromPower(e));
    if (!gone.length) continue;
    try { await a.deleteEmbeddedDocuments("ActiveEffect", gone.map(e => e.id)); ended.push(...gone.map(e => `${e.name} on ${a.name}`)); }
    catch (e) { console.warn("WildCard | Backlash couldn't end a power", a.name, e); }
  }
  lines.push(ended.length ? `Powers ended: ${ended.join(", ")}.` : "No active powers to end.");
  await ChatMessage.create({ speaker: { alias: "WildCard" },
    content: `<div class="wc-card wc-note"><strong>Backlash: ${esc(caster.name)}</strong>${lines.map(l => `<span class="wc-sub">${esc(l)}</span>`).join("")}</div>` });
}

/**
 * Extra work after an effect goes on. Warrior's Gift copies its Edge (and on a raise the Improved one) onto the recipient,
 * marked with the effect's id so the Edge goes when the effect does. An Edge the recipient already has isn't copied.
 */
async function afterApply(made, actor, spec, choice, raise) {
  if (spec.swid !== "warriors-gift" || !choice.edge) return;
  const items = [];
  for (const uuid of [choice.edge, ...(raise && choice.improved ? [choice.improved] : [])]) {
    const src = await fromUuid(uuid).catch(() => null);
    if (!src || actor.items.some(i => i.type === "edge" && (i.system.swid === src.system.swid || i.name === src.name))) continue;
    const data = src.toObject();
    delete data._id;
    foundry.utils.setProperty(data, `flags.${ID}.giftOf`, made.id);
    items.push(data);
  }
  if (items.length) await actor.createEmbeddedDocuments("Item", items);
}

/** Damage Field: when its bearer's turn ends, roll its damage at every token next to them, allies included. */
async function damageFieldTurnEnd(combat, prior) {
  const c = combat.combatants.get(prior?.combatantId);
  const tok = c?.token, actor = c?.actor;
  const eff = actor?.effects.find(e => !e.disabled && e.statuses.has("wc-damage-field"));
  if (!tok || !eff) return;
  const targets = tok.parent.tokens.filter(t => t.id !== tok.id && t.actor && SWADE.isAdjacent(tok, t));
  if (!targets.length) return;
  const formula = eff.flags?.[ID]?.power?.dice ?? "2d4";
  const roll = await new Roll(formula.replace(/d(\d+)/g, "d$1x")).evaluate();
  const dice = roll.dice.map(d => ({ number: d.number, sides: d.faces, rolls: d.results.map(x => x.result), total: d.total }));
  await postFixedDamage({ name: `Damage Field (${tok.name})`, rolled: roll.total, formula, targets: targets.map(t => ({ uuid: t.uuid, name: t.name })), dice });
}

/** The card's power lines and the GM's Undo, drawn from the card's flags so they update without rewriting the card. */
export function registerPowerHooks() {
  // A Warrior's Gift effect going (expiry, Undo, a reroll, the GM) takes its gifted Edges with it.
  Hooks.on("deleteActiveEffect", effect => {
    if (!game.users.activeGM?.isSelf || !(effect.parent instanceof Actor)) return;
    const ids = effect.parent.items.filter(i => i.flags?.[ID]?.giftOf === effect.id).map(i => i.id);
    if (ids.length) effect.parent.deleteEmbeddedDocuments("Item", ids).catch(e => console.warn("WildCard | couldn't remove a gifted Edge", e));
  });
  // Only a forward move ends a turn: not Previous Turn, not the order shifting when a combatant is added or removed.
  Hooks.on("combatTurnChange", (combat, prior, current) => {
    const forward = current && prior && prior.round > 0 && prior.combatantId !== current.combatantId
      && (current.round > prior.round || (current.round === prior.round && current.turn > prior.turn));
    if (!game.users.activeGM?.isSelf) return;
    if (forward) damageFieldTurnEnd(combat, prior).catch(e => console.warn("WildCard | Damage Field roll failed", e));
  });
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const f = message.flags?.[ID];
    if (!f?.state?.powerFx || !f.powerLines?.length) return;
    const card = html.querySelector(".wc-card");
    if (!card || card.querySelector(".wc-powerfx")) return;
    const undo = game.user.isGM && f.powerApplied?.length && !f.powerUndone
      ? `<button type="button" class="wc-secondary wc-mini wc-gm" data-wc-power-undo data-tooltip="Undo: take these effects off again (GM only)" aria-label="Undo power effects">${fa("rotate-left")}</button>` : "";
    const block = `<div class="wc-powerfx">${f.powerLines.map(l => `<p class="wc-outcome wc-ok">${esc(l)}</p>`).join("")}${undo}</div>`;
    const actions = card.querySelector(".wc-actions");
    if (actions) actions.insertAdjacentHTML("beforebegin", block); else card.insertAdjacentHTML("beforeend", block);
    card.querySelector("[data-wc-power-undo]")?.addEventListener("click", ev => {
      ev.preventDefault();
      const btn = ev.currentTarget;
      btn.disabled = true;
      executePowerApply({ messageId: message.id, op: "undo" }).catch(e => {
        console.error("WildCard | power Undo failed", e);
        ui.notifications.error("WildCard: couldn't take the power's effects off. See the console (F12).");
        btn.disabled = false;
      });
    });
  });
}

/* ---------- What the statuses do to other rolls ---------- */

/** Arcane Protection on a target hostile to the caster: the casting is at -2 (-4 with a raise). The largest one counts. */
/** The casting's Arcane Protection penalty, counted over the power's real recipients (a Self power ignores whoever is targeted). */
export function castingPenalties(power, caster, casterToken, targets) {
  return arcaneProtectionMods(casterToken, recipientsFor(power, caster, casterToken, targets));
}

export function arcaneProtectionMods(casterToken, targets) {
  let best = null;
  for (const t of targets ?? []) {
    const { token, actor } = resolve(t.uuid);
    if (!actor || !hostile(dispositionOf(casterToken, casterToken?.actor), dispositionOf(token, actor))) continue;
    const p = Math.max(0, ...SWADE.powerFx(actor, "wc-arcane-protection").map(f => Number(f.penalty) || 2));
    if (p && (!best || p > -best.value)) best = { label: `Arcane Protection (${t.name ?? actor.name})`, value: -p };
  }
  return best ? [best] : [];
}

/**
 * Damage from a power is reduced on a target with Arcane Protection against a hostile caster (by its penalty) or with
 * Intangibility's raise (by 4). Returns { value, label } or null.
 */
export function powerDamageReduction(item, casterToken, targetUuid) {
  if (item?.type !== "power") return null;
  const { token, actor } = resolve(targetUuid);
  if (!actor) return null;
  const parts = [];
  if (hostile(dispositionOf(casterToken, casterToken?.actor), dispositionOf(token, actor))) {
    const ap = Math.max(0, ...SWADE.powerFx(actor, "wc-arcane-protection").map(f => Number(f.penalty) || 2));
    if (ap) parts.push(["Arcane Protection", ap]);
  }
  const ghost = Math.max(0, ...SWADE.powerFx(actor, "wc-intangible").map(f => Number(f.reduce) || 0));
  if (ghost) parts.push(["Intangible", ghost]);
  if (!parts.length) return null;
  return { value: parts.reduce((n, [, v]) => n + v, 0), label: parts.map(([l, v]) => `${l} -${v}`).join(", ") };
}

const SOCIAL = new Set(["intimidation", "persuasion", "performance", "taunt"]);
/** Empathy: its caster gets +1 (+2 with a raise) to Intimidation, Persuasion, Performance and Taunt against that one target. */
export function empathyMods(actor, skillName, targets) {
  if (!SOCIAL.has(String(skillName ?? "").toLowerCase()) || (targets ?? []).length !== 1) return [];
  const { actor: t } = resolve(targets[0].uuid);
  const mine = new Set([actor?.uuid, actor?.baseActor?.uuid].filter(Boolean));
  const b = Math.max(0, ...SWADE.powerFx(t, "wc-empathy").filter(f => mine.has(f.casterUuid)).map(f => Number(f.bonus) || 1));
  return b ? [{ label: "Empathy", value: b }] : [];
}
