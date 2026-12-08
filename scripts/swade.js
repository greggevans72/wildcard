import { ID, nameOf } from "./util.js";

/**
 * swade.js: the ONLY file that knows where SWADE keeps its data.
 * If a SWADE update moves a field, fix it here and nothing else.
 * Every getter is defensive and falls back to a sane default.
 */
const num = v => { const n = Number(String(v ?? "").replace(/\s/g, "")); return Number.isFinite(n) ? n : 0; };
const setting = (ns, k, d = false) => { try { return game.settings.get(ns, k) ?? d; } catch { return d; } };
const sidesOf = s => { const m = String(s ?? "").match(/d\s*(\d+)/i); return m ? Number(m[1]) : 0; };

/** Accepts a number, "+2", or an array of { label, value, ignore } and returns [{ label, value }]. */
function parseMods(v, label) {
  if (v == null || v === "") return [];
  if (typeof v === "number" || typeof v === "string") { const n = num(v); return n ? [{ label, value: n }] : []; }
  if (Array.isArray(v)) return v.flatMap(e => {
    if (e == null) return [];
    if (typeof e !== "object") return parseMods(e, label);
    if (e.ignore) return [];
    const lbl = e.label || e.name || label;
    if (typeof e.value === "string" && /\d*d\d/i.test(e.value)) return [{ label: lbl, value: e.value.trim() }]; // dice, e.g. "+1d6x"
    const n = num(e.value);
    return n ? [{ label: lbl, value: n }] : [];
  });
  return [];
}

export const SWADE = {
  isWildCard(a) { return a.isWildcard ?? a.system?.wildcard ?? true; },
  isVehicle(a) { return a?.type === "vehicle"; },

  toughness(a) {
    const t = (this.isVehicle(a) ? a.system?.toughness : a.system?.stats?.toughness) ?? {};
    return { total: Number(t.value ?? t.total) || 0, armor: Number(t.armor) || 0 }; // creatures use .value, vehicles .total
  },
  parry(a) { return Number(a.system?.stats?.parry?.value) || 4; },

  /* ----- Vehicle operator and Out of Control ----- */
  operator(v) { try { return v.system?.operator ?? null; } catch { return null; } },
  operatorSkill(v, op) {
    const names = [v.system?.driver?.skill, v.system?.driver?.skillAlternative].filter(Boolean);
    for (const n of names) { const s = op.itemTypes?.skill?.find(i => i.name === n); if (s) return s; }
    return null;
  },
  /** Handling plus the vehicle's wound penalty, capped the way SWADE caps it. */
  handlingMod(v) {
    const h = Number(v.system?.handling) || 0;
    let w = 0; try { w = Number(v.calcWoundPenalties?.()) || 0; } catch { w = 0; }
    const cap = Number(CONFIG.SWADE?.vehicles?.maxHandlingPenalty ?? -4);
    return Math.max(h + w, cap);
  },
  wounds(a) {
    const w = a.system?.wounds ?? {};
    return { value: Number(w.value) || 0, max: Number(w.max) || 0 };
  },
  hasStatus(a, id) { return a.statuses?.has(id) ?? false; },

  /** The status that means dead: SWADE's "dead" if the world has it, else Foundry's defeated status. */
  deadId() {
    if (CONFIG.statusEffects?.some(s => s.id === "dead")) return "dead";
    return CONFIG.specialStatusEffects?.DEFEATED ?? "dead";
  },

  async setStatus(a, id, active = true) {
    if (!CONFIG.statusEffects?.some(s => s.id === id)) { console.warn(`WildCard | no "${id}" status in this world, so ${a?.name} was not marked`); return; }
    if (a.statuses?.has(id) === active) return;
    // Incapacitated and dead show as the big overlay across the token, not a small corner icon.
    await a.toggleStatusEffect(id, { active, overlay: active && (id === "incapacitated" || id === "dead" || id === this.deadId()) });
  },

  /* ----- Weapons and powers ----- */
  /** SWADE 6 renamed actions.skill to actions.trait; prefer the new name. */
  weaponTrait(w) { const a = w?.system?.actions; return a?.trait || a?.skill || ""; },
  weaponAttackMod(w) { const a = w?.system?.actions; return num(a?.traitMod ?? a?.skillMod); },
  weaponDamageMod(w) { const a = w?.system?.actions; return num(a?.dmgMod ?? a?.damageMod); },
  rof(w) { return Math.min(6, Math.max(1, Math.floor(Number(w?.system?.rof)) || 1)); },

  /** Best guess at a power's arcane skill when the power doesn't name one. */
  arcaneSkill(a) {
    const names = ["spellcasting", "faith", "focus", "psionics", "weird science", "performance", "battle", "magic", "miracles", "chi"];
    const skills = a.itemTypes?.skill ?? [];
    return skills.find(s => names.includes(s.name.trim().toLowerCase())) ?? null;
  },
  findSkill(a, name) {
    if (!name) return null;
    const n = String(name).trim().toLowerCase();
    return a.itemTypes?.skill?.find(s => s.name.trim().toLowerCase() === n) ?? null;
  },
  skillDie(skill) {
    return {
      sides: Number(skill?.system?.die?.sides) || 4,
      mod: skill ? Number(skill.system?.die?.modifier) || 0 : -2, // unskilled = d4-2
      wild: Number(skill?.system?.["wild-die"]?.sides) || 6,
      label: skill ? skill.name.trim() : "Unskilled"
    };
  },
  attributeDie(a, key) {
    const at = a.system?.attributes?.[key];
    const loc = game.i18n?.localize(CONFIG.SWADE?.attributes?.[key]?.long ?? "") ?? "";
    const name = loc && !loc.includes(".") ? loc : key.charAt(0).toUpperCase() + key.slice(1);
    return { sides: Number(at?.die?.sides) || 4, mod: Number(at?.die?.modifier) || 0, wild: Number(at?.["wild-die"]?.sides) || 6, label: name };
  },

  /** Values for @str, @agi etc. in damage formulas, with a fallback if the system doesn't supply them. */
  damageData(a) {
    const data = { ...(a.getRollData?.() ?? {}) };
    const map = { str: "strength", agi: "agility", sma: "smarts", spi: "spirit", vig: "vigor" };
    for (const [k, key] of Object.entries(map)) {
      if (typeof data[k] === "string" && /d\d/i.test(data[k])) continue;
      const d = a.system?.attributes?.[key]?.die;
      if (!d) continue;
      const mod = Number(d.modifier) || 0;
      data[k] = `d${Number(d.sides) || 4}${mod ? (mod > 0 ? `+${mod}` : `${mod}`) : ""}`;
    }
    return data;
  },

  /**
   * Ignore Shield: the target's readied shield doesn't count. In melee its Parry bonus is cancelled (shown as a bonus to the attack,
   * the same as lowering the target number); at range its cover is dropped (the Cover choice goes to None). Offered only when the
   * target has a readied shield that does something.
   */
  ignoreShieldOption(srcTok, tgtTok, kind) {
    try {
      const shields = (tgtTok?.actor?.itemTypes?.shield ?? []).filter(i => i.isReadied);
      if (!shields.length) return [];
      if (kind === "melee") {
        const p = shields.reduce((m, s) => Math.max(Number(s.system?.parry) || 0, m), 0);
        return p ? [{ cat: "target", label: "Ignore Shield", value: p, flag: "ignoreShield", hint: `the target's shield Parry +${p} doesn't count (e.g. attacked from the unshielded side)` }] : [];
      }
      const c = shields.reduce((m, s) => Math.max(Number(s.system?.cover) || 0, m), 0);
      return c ? [{ cat: "target", label: "Ignore Shield", value: 0, flag: "ignoreShield", hint: `the shield's cover (-${c}) doesn't count; Cover goes to None` }] : [];
    } catch { return []; }
  },

  /** Rock and Roll! (by SWADE id, or by name for edges made by hand). */
  hasRockAndRoll(a) {
    if (this.hasEdge(a, "rock-and-roll")) return true;
    try { return (a?.itemTypes?.edge ?? []).some(e => /^rock\s*(?:and|&|'?n'?)\s*roll/i.test(e.name)); } catch { return false; }
  },

  /** Does this actor hold a Joker this round (from the combat tracker)? */
  hasJoker(a) {
    try { return !!game.combat?.combatants?.some(c => c.actor?.id === a.id && c.hasJoker); } catch { return false; }
  },
  /** Does the actor have this edge (by SWADE id)? */
  hasEdge(a, swid) { try { return !!a?.getSingleItemBySwid?.(swid, "edge"); } catch { return false; } },
  /**
   * Extra dice from edges: Rapid Fire (+1 RoF for firearms), Frenzy (+1 Fighting die), Improved Frenzy (+2).
   * Returns { n, label }.
   */
  rofBonus(a, w, kind, fighting) {
    if (kind === "ranged" && (this.hasEdge(a, "rapid-fire") || this.hasEdge(a, "improved-rapid-fire")))
      return { n: 1, label: "Rapid Fire" };
    if (kind === "melee" && fighting) {
      if (this.hasEdge(a, "improved-frenzy")) return { n: 2, label: "Improved Frenzy" };
      if (this.hasEdge(a, "frenzy")) return { n: 1, label: "Frenzy" };
    }
    return { n: 0, label: "" };
  },

  /* ----- Modifiers ----- */
  /** Fallback only: wounds, fatigue and Distracted worked out by hand. */
  autoPenalties(a) {
    const out = [];
    const w = a.system?.wounds ?? {}, f = a.system?.fatigue ?? {};
    const wp = Math.min(3, Math.max(0, (Number(w.value) || 0) - (Number(w.ignored) || 0)));
    const fp = Math.min(3, Math.max(0, (Number(f.value) || 0) - (Number(f.ignored) || 0)));
    if (wp) out.push({ label: "Wounds", value: -wp });
    if (fp) out.push({ label: "Fatigue", value: -fp });
    if (this.hasStatus(a, "distracted")) out.push({ label: "Distracted", value: -2 });
    return out;
  },

  /**
   * Everything SWADE itself adds to a trait roll: wounds, fatigue, numbness, Distracted, Joker, Conviction.
   * Asks SWADE (so its rules stay in sync) and only works it out by hand if that call fails.
   * Dice modifiers such as Conviction come back as strings like "+1d6x".
   */
  baseMods(a) {
    try {
      const mods = a.getTraitRollModifiers({ sides: 4, modifier: 0 }, {});
      return mods.filter(m => m.value).map(m => ({ label: String(m.label), value: m.value }));
    } catch (e) {
      console.warn("WildCard | getTraitRollModifiers failed, using built-in penalties", e);
      return this.autoPenalties(a);
    }
  },

  /** All automatic modifiers for a skill/attribute roll. `skill` may be null (attribute roll or unskilled). */
  traitMods(a, { skill = null, attr = "" } = {}) {
    const out = [...this.baseMods(a)];
    if (skill) out.push(...this.effectMods(a, [], skill.system?.effects, `${skill.name} effect`));
    out.push(...this.effectMods(a, ["trait", attr]));
    if (attr === "agility" && a.system?.encumbered) out.push({ label: "Encumbered", value: -2 });
    return out;
  },

  /** Active-effect modifiers from system.stats.globalMods (keys like "trait", "agility", "attack", "damage"). */
  effectMods(a, keys, extra = null, label = "Effect") {
    if (!setting(ID, "useEffects", true)) return [];
    const g = a.system?.stats?.globalMods ?? {};
    const out = keys.filter(Boolean).flatMap(k => parseMods(g[k], `${label} (${k})`));
    if (extra) out.push(...parseMods(extra, label));
    return out;
  },

  /** Attack modifiers from the weapon itself (off-hand, Trademark Weapon, global attack effects) and the attacker's effects. */
  attackMods(a, w, kind) {
    const out = [];
    const wm = this.weaponAttackMod(w);
    if (wm) out.push({ label: "Weapon", value: wm });
    if (setting(ID, "useEffects", true)) {
      let tm = null;
      try { tm = w?.system?.traitModifiers; } catch { /* ignore */ }
      if (Array.isArray(tm)) out.push(...parseMods(tm, "Weapon"));
      else out.push(...this.effectMods(a, ["attack"]));
      out.push(...this.effectMods(a, [kind === "melee" ? "attackMelee" : "attackRanged"]));
    }
    return out;
  },

  /** Minimum Strength: -1 per die step the actor's Strength is below the weapon's requirement. */
  /** A weapon thrown with Athletics (or a throwing skill). */
  isThrown(w) { return /athletic|throw/i.test(this.weaponTrait(w)); },

  /**
   * Minimum Strength for a ranged weapon (SWADE): -1 to the attack for each die step the user's Strength is below it. Melee and
   * thrown weapons get no attack penalty; their damage die is limited instead (strDamageCap). Strength counts one die type higher
   * per encumbrance step (Brawny and the like).
   */
  minStrPenalty(a, w, kind = "ranged") {
    if (!setting(ID, "minStr", true) || kind !== "ranged" || this.isThrown(w)) return null;
    const need = sidesOf(w?.system?.minStr);
    if (!need) return null;
    const str = a.system?.attributes?.strength ?? {};
    const have = Math.min(12, (Number(str.die?.sides) || 4) + 2 * (Number(str.encumbranceSteps) || 0));
    const steps = (need - have) / 2;
    return steps > 0 ? { label: `Min Str ${w.system.minStr}`, value: -steps } : null;
  },

  /**
   * Melee and thrown weapons (SWADE): the weapon's damage die is limited by the user's Strength die (Str d4 with a Str+d8 sword
   * rolls d4+d4). Returns the Strength die's sides when that limits this weapon, else 0.
   */
  strDamageCap(a, w, kind) {
    if (!setting(ID, "minStr", true) || w?.type !== "weapon" || !(kind === "melee" || this.isThrown(w))) return 0;
    if (!/@str/i.test(String(w.system?.damage ?? ""))) return 0;
    return Number(a.system?.attributes?.strength?.die?.sides) || 4;
  },

  /**
   * Gang-up bonus (and the target's Block-type defence), worked out the way SWADE does it.
   * Only for melee attacks between opposing tokens. Returns [{label, value}].
   */
  gangUp(a, srcTok, tgtTok) {
    try {
      if (!srcTok || !tgtTok || srcTok.disposition * tgtTok.disposition !== -1) return [];
      const scene = tgtTok.parent;
      const f = scene.grid.distance / scene.grid.size;
      const edge = (A, B) => scene.grid.measurePath([A.getCenterPoint(), B.getCenterPoint()], {}).distance
        - ((A.object?.externalRadius ?? 0) + (B.object?.externalRadius ?? 0)) * f;
      const ignored = t => {
        if (!t.actor) return true;
        if (["defeated", "dead", "incapacitated", "stunned"].some(s => t.hasStatusEffect?.(s))) return true;
        if (t.combatant?.defeated || t.combatant?.isDefeated) return true;
        return !!t.actor.system?.status?.isIncapacitated;
      };
      const gm = actor => actor?.system?.stats?.globalMods ?? {};
      const sum = arr => (Array.isArray(arr) ? arr : []).reduce((n, m) => n + (m.ignore ? 0 : num(m.value)), 0);

      const allies = scene.tokens.filter(t => t !== srcTok && t.disposition === srcTok.disposition && !ignored(t) && edge(tgtTok, t) < 1);
      if (!allies.length) return [];
      const allyBonus = allies.reduce((n, t) => n + 1 + sum(gm(t.actor).gangUpAttack), 0);
      const defenders = scene.tokens.filter(t => t !== tgtTok && t.disposition === tgtTok.disposition && !ignored(t) && edge(tgtTok, t) < 1);
      const blocked = defenders.filter(t => edge(srcTok, t) < 1).length;
      let bonus = allyBonus - blocked + sum(gm(a).gangUpAttack);
      if (bonus <= 0) return [];
      bonus = Math.min(4, bonus);
      const out = [{ label: "Gang up", value: bonus }];
      const defend = Math.min(bonus, sum(gm(tgtTok.actor).gangUpDefend));
      if (defend > 0) out.push({ label: "Target gang-up defence", value: -defend });
      return out;
    } catch (e) { console.warn("WildCard | gang-up calculation failed", e); return []; }
  },

  /**
   * What the TARGET's situation does to an attack: cover (best of region, shield, prone, Dodge; region cover and the Cover status
   * in melee too), illumination from the map's
   * regions, Combat Acrobat and Vulnerable. Follows SWADE's own rules. Cover and illumination don't stack, so the best one wins.
   * Returns { cover: {label, value} | null, illum: {label, value} | null, extras: [{label, value}] }.
   */
  defense(a, w, srcTok, tgtTok, kind) {
    const out = { cover: null, illum: null, extras: [] };
    try {
      if (!tgtTok) return out;
      const cfg = CONFIG.SWADE?.rollModifiers ?? {};
      const coverMods = cfg.cover?.modifiers ?? {}, illMods = cfg.illumination?.modifiers ?? {};
      const loc = t => { try { return game.i18n.localize(t); } catch { return t; } };
      const worse = (cur, n) => (!cur || n.value < cur.value ? n : cur);
      const tActor = tgtTok.actor;
      const dist = srcTok ? this.distance(srcTok, tgtTok) : null;
      let cover = null, illum = null;

      if (kind === "ranged" && tgtTok.hasStatusEffect?.("prone") && dist != null && dist >= 3) cover = worse(cover, { label: "Prone", value: -4 });
      for (const r of tgtTok.regions ?? []) for (const b of r.behaviors ?? []) {
        if (b.disabled || b.type !== "attackModifiers") continue;
        const { cover: c, illumination: i } = b.system ?? {};
        if (i && illMods[i]) illum = worse(illum, { label: loc(illMods[i].label), value: Number(illMods[i].value) });
        // Cover counts against melee and ranged attacks alike (SWADE).
        if (c && coverMods[c]) cover = worse(cover, { label: loc(coverMods[c].label), value: Number(coverMods[c].value) });
      }
      // A shield is cover against ranged attacks only; in melee it adds Parry instead.
      const shields = (tActor?.itemTypes?.shield ?? []).filter(i => i.isReadied);
      const sc = -shields.reduce((m, s) => Math.max(Number(s.system?.cover) || 0, m), 0);
      if (sc && kind === "ranged") cover = worse(cover, { label: "Shield cover", value: sc });
      // A token marked with SWADE's Cover status counts as light cover (the GM can change it in the dialog).
      if (tgtTok.hasStatusEffect?.("cover")) cover = worse(cover, { label: "Cover status", value: -2 });
      if (kind === "ranged") {
        // Dodge is a penalty to the shooter, not cover. It doesn't stack with cover, so it only shows when it is the better of the two.
        const dodge = tActor?.getSingleItemBySwid?.("dodge", "edge");
        if (dodge && (!cover || cover.value > -2)) { cover = null; out.extras.push({ label: dodge.name, value: -2 }); }
      }
      const acro = tActor?.getSingleItemBySwid?.("combat-acrobat", "edge");
      if (acro && !tActor.system?.encumbered) out.extras.push({ label: acro.name, value: -1 });
      if (tgtTok.hasStatusEffect?.("vulnerable")) out.extras.push({ label: "Target Vulnerable", value: 2 });
      // Deflection on the target: -2 to the kinds of attack it covers, and always to a ranged attack made from next to it.
      const near = srcTok ? this.isAdjacent(srcTok, tgtTok) : false;
      if (this.powerFx(tActor, "wc-deflection").some(p => (p.kinds ?? []).includes(kind) || (kind === "ranged" && near))) out.extras.push({ label: "Deflection", value: -2 });
      // Invisibility on the target: -4 (-6 with a raise); the attacker's Detect Arcana ignores 4 of it (all with a raise).
      const inv = Math.max(0, ...this.powerFx(tActor, "wc-invisibility").map(p => Number(p.penalty) || 4));
      if (inv) {
        const see = Math.max(0, ...this.powerFx(a, "wc-detect-arcana").map(p => Number(p.ignore) || 4));
        const left = Math.max(0, inv - see);
        if (left) out.extras.push({ label: see ? "Invisible (Detect Arcana)" : "Invisible", value: -left });
      }
      out.cover = cover; out.illum = this.adjustIllum(a, illum);
    } catch (e) { console.warn("WildCard | defence calculation failed", e); }
    return out;
  },

  /** What WildCard's power statuses say about an actor: the flags of each active effect with that status. */
  powerFx(actor, statusId) {
    return (actor?.effects?.contents ?? []).filter(e => !e.disabled && e.statuses?.has(statusId)).map(e => e.flags?.[ID]?.power ?? {});
  },

  /** Darksight on the attacker ignores up to 4 points of lighting penalty (6 with a raise). Returns the lighting left, or null. */
  adjustIllum(a, illum) {
    if (!illum) return illum;
    const ignore = Math.max(0, ...this.powerFx(a, "wc-darksight").map(p => Number(p.ignore) || 4));
    if (!ignore) return illum;
    const value = Math.min(0, Number(illum.value) + ignore);
    return value ? { label: `${illum.label} (Darksight)`, value } : null;
  },

  /** Farsight with a raise on the attacker halves range penalties. */
  adjustRange(a, rangeMod) {
    return rangeMod && this.powerFx(a, "wc-farsight").some(p => p.raise) ? Math.trunc(rangeMod / 2) : rangeMod;
  },

  /* ----- Range and size ----- */
  /** The token that makes the attack. A vehicle weapon is fired from the vehicle's token. */
  attackerToken(a, w) {
    const src = w?.actor?.type === "vehicle" ? w.actor : a;
    return src?.getActiveTokens?.(false, true)?.[0] ?? null;
  },
  /** { short, medium, long } range increments for a weapon, from SWADE if it offers them, else parsed from "12/24/48". */
  rangeOf(w) {
    try {
      const r = w?.range;
      if (r && Number.isFinite(Number(r.short))) return { short: Number(r.short), medium: Number(r.medium), long: Number(r.long) };
    } catch { /* fall through */ }
    const p = String(w?.system?.range ?? "").split("/").map(n => parseFloat(n));
    return p.length >= 3 && p.every(Number.isFinite) ? { short: p[0], medium: p[1], long: p[2] } : null;
  },
  distance(srcTok, tgtTok) {
    try {
      const scene = tgtTok.parent;
      return scene.grid.measurePath([srcTok.getCenterPoint(), tgtTok.getCenterPoint()], {})?.distance ?? null;
    } catch (e) { console.warn("WildCard | distance measure failed", e); return null; }
  },
  /** Are two tokens touching? Centre distance up to one grid step plus half of each token's extra size (diagonals count). */
  isAdjacent(srcTok, tgtTok) {
    try {
      const scene = tgtTok.parent, gd = scene.grid.distance;
      const d = this.distance(srcTok, tgtTok);
      if (d == null) return false;
      const w = t => Math.max(Number(t.width) || 1, Number(t.height) || 1);
      return d <= gd * (0.5 * (w(srcTok) + w(tgtTok)) + 0.5) + 0.01;
    } catch { return false; }
  },
  /** Scale (size) of an actor: SWADE keeps it at system.stats.scale for creatures and system.scale for vehicles. */
  scaleOf(a) { return Number(a?.system?.stats?.scale ?? a?.system?.scale) || 0; },

  /** Range band and size difference for an attack. Returns { distance, band, bandLabel, rangeMod, scale }. */
  attackGeometry(a, w, targetTokenDoc, kind, aim = null) {
    const out = { distance: null, band: null, bandLabel: "", rangeMod: 0, scale: null };
    if (!targetTokenDoc?.actor && !aim) return out;
    const src = this.attackerToken(a, w);
    if (src) {
      // An area attack is aimed at a point (the template), not at a token.
      if (targetTokenDoc?.actor) out.distance = this.distance(src, targetTokenDoc);
      else { try { out.distance = src.parent.grid.measurePath([src.getCenterPoint(), aim], {})?.distance ?? null; } catch { out.distance = null; } }
      const r = kind === "ranged" ? this.rangeOf(w) : null;
      if (r && out.distance != null) {
        const d = out.distance;
        out.band = d > r.long ? 3 : d > r.medium ? 2 : d > r.short ? 1 : 0;
        out.bandLabel = ["Short", "Medium", "Long", "Extreme"][out.band];
        out.rangeMod = this.adjustRange(a, [0, -2, -4, -8][out.band]);
        if (out.rangeMod !== [0, -2, -4, -8][out.band]) out.bandLabel += " (Farsight)";
      }
    }
    if (!targetTokenDoc?.actor) return out;
    const sizeActor = w?.actor?.type === "vehicle" ? w.actor : a;
    const diff = this.scaleOf(targetTokenDoc.actor) - this.scaleOf(sizeActor);
    if (diff) out.scale = { label: "Size difference", value: diff };
    return out;
  },

  /** Modifiers the TARGET imposes on attackers through its own active effects. */
  targetAttackMods(t, kind) {
    const g = t.system?.stats?.globalMods ?? {};
    return [...parseMods(g.targetAttack, "Target effect"), ...parseMods(kind === "melee" ? g.targetAttackMelee : g.targetAttackRanged, "Target effect")];
  },

  /* ----- Bennies ----- */
  /** Spend one benny through SWADE (so its chat message, GM benny and hooks all happen). Resolves true if one was spent. */
  async spendBenny(a) {
    // The GM spending for an NPC can use the NPC's own bennies or the GM's pool (SWADE keeps that on the GM user).
    // Both available: ask which. Only one: use it.
    if (this.gmPays(a)) {
      const own = Number(a.system?.bennies?.value ?? 0), gm = Number(game.user.bennies ?? 0);
      if (own < 1 && gm < 1) { ui.notifications.warn(`${nameOf(a)} has no bennies left, and neither does the GM.`); return false; }
      let pick = own > 0 ? "own" : "gm";
      if (own > 0 && gm > 0) {
        pick = await foundry.applications.api.DialogV2.wait({
          window: { title: `${nameOf(a)}: spend a Benny` }, classes: ["wildcard"], rejectClose: false,
          content: `<p>Whose Benny? ${foundry.utils.escapeHTML(a.name)} has ${own}; the GM has ${gm}.</p>`,
          buttons: [
            { action: "own", label: `${nameOf(a)}'s`, icon: "wc-benny-i", default: true },
            { action: "gm", label: "GM's", icon: "wc-benny-i wc-benny-gm" }
          ]
        });
        if (!pick) return false;
      }
      if (pick === "gm") return (await game.user.spendBenny()) !== false;
    }
    if (typeof a.spendBenny === "function") {
      try {
        const ok = await a.spendBenny();
        if (ok === false) { ui.notifications.warn(`${nameOf(a)} has no bennies left.`); return false; }
        return true;
      } catch (e) { console.warn("WildCard | spendBenny failed, trying direct update", e); }
    }
    const b = a.system?.bennies;
    if (b && Number(b.value) > 0) { await a.update({ "system.bennies.value": Number(b.value) - 1 }); return true; }
    ui.notifications.warn(`${nameOf(a)} has no bennies left.`);
    return false;
  },
  /** True when the GM is spending for a character no player owns (an NPC), so the GM's own bennies can be used. */
  gmPays(a) {
    return !!(game.user.isGM && a && !a.hasPlayerOwner && typeof game.user.spendBenny === "function");
  },
  /** Bennies this actor can spend right now: its own, plus the GM's pool for an NPC when the GM is the one asking. */
  benniesAvailable(a) {
    return Number(a?.system?.bennies?.value ?? 0) + (this.gmPays(a) ? Number(game.user.bennies ?? 0) : 0);
  },
  /** Edge/effect bonuses that apply only to benny rerolls. */
  bennyRerollMods(a) {
    const out = this.effectMods(a, ["bennyTrait"]);
    // Elan: +2 on a benny reroll. The free SWADE compendium's Elan has no effect on it, so add it ourselves (never twice).
    if (this.hasEdge(a, "elan") && !out.some(m => /elan/i.test(m.label))) out.push({ label: "Elan", value: 2 });
    return out;
  },
  /** Critical failures can't be rerolled unless the Dumb Luck setting is on. */
  critRerollLocked() { return !setting("swade", "dumbLuck", false); },

  /* ----- Ammunition ----- */
  /** Bullets used for a burst of `shots` dice (SWADE: RoF 1/2/3/4/5/6 = 1/5/10/20/40/50). */
  ammoFor(shots) { return [1, 1, 5, 10, 20, 40, 50][Math.min(6, Math.max(1, shots))] ?? 1; },
  usesAmmo(w) { try { return !!w?.system?.hasAmmoManagement; } catch { return false; } },
  canFire(w, n) { try { return w.canExpendResources(n); } catch { return true; } },
  async consume(w, n) { try { await w.consume(n); return true; } catch (e) { console.warn("WildCard | ammo consume failed", e); return false; } },

  /* ----- Power points ----- */
  ppCost(p) {
    try { const c = Number(p?.system?.ppModifiers?.cost); if (Number.isFinite(c)) return Math.max(0, c); } catch { /* fall through */ }
    return parseInt(p?.system?.pp) || 0;
  },
  isInnate(p) { return !!p?.system?.innate; },
  noPP(a) { return setting("swade", "noPowerPoints", false) || !!a.system?.powerPoints?.disabled; },
  ppPool(a, p) {
    const pp = a.system?.powerPoints ?? {};
    const arc = p?.system?.arcane;
    const key = arc && pp[arc] ? arc : "general";
    const pool = pp[key];
    return pool ? { key, value: Number(pool.value) || 0, max: Number(pool.max) || 0 } : null;
  },
  async spendPP(a, p, cost) {
    const pool = this.ppPool(a, p);
    if (!pool) { ui.notifications.warn("WildCard: couldn't find a power point pool for this power."); return null; }
    const after = Math.max(0, pool.value - cost);
    await a.update({ [`system.powerPoints.${pool.key}.value`]: after });
    return { before: pool.value, after };
  },

  /* ----- Damage ----- */
  /** Soak roll modifiers: soakBonus (edges like Brawny/Hard to Kill), Unarmored Hero. */
  soakMods(a) {
    const out = [];
    const bonus = Number(a.system?.attributes?.vigor?.soakBonus) || 0;
    if (bonus) out.push({ label: "Soak bonus", value: bonus });
    if (setting("swade", "unarmoredHero", false) && a.isUnarmored) out.push({ label: "Unarmored Hero", value: 2 });
    return out;
  },

  /** Work out what a damage total does to an actor. Pure function: no updates. */
  resolveDamage(a, damage, ap = 0, soaked = 0, heavy = false, from = null) {
    const t = this.toughness(a);
    // Heavy Armor: only Heavy Weapons can hurt it.
    if (!heavy && a.hasHeavyArmor) return { kind: "none", wounds: 0, eff: t.total, label: "Heavy Armor: only Heavy Weapons can hurt it" };
    if (this.isVehicle(a)) {
      // Vehicles: no Shaken, no soaking. Each raise over Toughness (less AP, up to its Armor) is a wound; too many wrecks it.
      const eff = Math.max(0, t.total - Math.min(ap, t.armor));
      const excess = damage - eff;
      if (excess < 0) return { kind: "none", wounds: 0, eff, label: `Toughness ${eff}: no effect` };
      let wounds = Math.floor(excess / 4);
      if (setting("swade", "woundCap", false)) wounds = Math.min(wounds, 4);
      if (wounds === 0) return { kind: "none", wounds: 0, eff, ooc: true, label: `Toughness ${eff}: no wounds. The operator rolls to avoid Out of Control.` };
      const w = this.wounds(a);
      const word = `${wounds} wound${wounds > 1 ? "s" : ""}`;
      if (w.value + wounds > w.max) return { kind: "wrecked", wounds, eff, ooc: true, label: `Toughness ${eff}: ${word}, Wrecked. Roll on the Critical Hits table. The operator rolls to avoid Out of Control.` };
      return { kind: "wounds", wounds, eff, vehicle: true, ooc: true, label: `Toughness ${eff}: ${word}. Roll on the Critical Hits table. The operator rolls to avoid Out of Control.` };
    }
    const eff = Math.max(0, t.total - Math.min(ap, t.armor));
    const base = `Toughness ${eff}`;
    const excess = damage - eff;
    if (excess < 0) return { kind: "none", wounds: 0, eff, label: `${base}: no effect` };

    let wounds = Math.floor(excess / 4);
    if (setting("swade", "woundCap", false)) wounds = Math.min(wounds, 4);
    // from: { wounds, statuses } to judge against instead of the actor's current state (a soak replacing an earlier application).
    const wasShaken = from ? (from.statuses ?? []).includes("shaken") : this.hasStatus(a, "shaken");
    let doubleShaken = false;
    if (wounds === 0 && wasShaken && !a.getFlag?.("swade", "hardy")) { wounds = 1; doubleShaken = true; }

    if (wounds === 0) return { kind: "shaken", wounds: 0, eff, label: `${base}: Shaken` };

    const taken = Math.max(0, wounds - soaked);
    const why = doubleShaken ? " (Shaken again)" : "";
    if (taken === 0) return { kind: "none", wounds: 0, eff, clearShaken: true, label: `${base}: ${wounds} wound${wounds > 1 ? "s" : ""}${why}, all soaked` };
    const w = this.wounds(a);
    if (from) w.value = Number(from.wounds) || 0;
    const note = soaked ? ` (${soaked} soaked)` : "";
    const word = `${taken} wound${taken > 1 ? "s" : ""}${why}${note}`;
    if (w.value + taken > w.max) {
      return { kind: "incap", wounds: taken, eff, doubleShaken, label: `${base}: ${word}, Incapacitated` };
    }
    return { kind: "wounds", wounds: taken, eff, doubleShaken, label: `${base}: ${word}` };
  },

  async applyDamage(a, damage, ap = 0, soaked = 0, heavy = false) {
    const r = this.resolveDamage(a, damage, ap, soaked, heavy);
    if (this.isVehicle(a)) {
      const w = this.wounds(a);
      if (r.wounds > 0) await a.update({ "system.wounds.value": Math.min(w.value + r.wounds, w.max) });
      if (r.kind === "wrecked") await a.update({ "system.status.isWrecked": true });
      return r;
    }
    if (r.kind === "none") { if (r.clearShaken) await this.setStatus(a, "shaken", false); return r; }
    if (r.wounds > 0) {
      const w = this.wounds(a);
      await a.update({ "system.wounds.value": Math.min(w.value + r.wounds, w.max) });
    }
    if (r.kind === "incap") await this.setStatus(a, "incapacitated");
    else await this.setStatus(a, "shaken");
    return r;
  }
};
