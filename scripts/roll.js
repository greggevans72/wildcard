import { esc } from "./util.js";

/** Shared roll dialog + dice engine. */
export const CHOICES = {
  range: { label: "Range", opts: [["Short", 0], ["Medium", -2], ["Long", -4], ["Extreme", -8]] },
  cover: { label: "Cover", opts: [["None", 0], ["Light", -2], ["Medium", -4], ["Heavy", -6], ["Near total", -8]] },
  multi: { label: "Actions this turn", opts: [["One", 0], ["Two", -2], ["Three", -4], ["Four", -6]] },
  light: { label: "Illumination", opts: [["Normal", 0], ["Dim", -2], ["Dark", -4], ["Pitch black", -6]] }
};
/** Called shots: [label, attack modifier, damage bonus]. */
const CALLED = [["None", 0, 0], ["Head or vitals", -4, 4], ["Limb (arm or leg)", -2, 0], ["Hands", -4, 0], ["Small target", -4, 0], ["Tiny target", -6, 0]];
// Cover (SWADE): melee and ranged attacks both suffer it.
const FIELDS = { ranged: ["range", "cover", "multi", "light"], melee: ["cover", "multi", "light"], trait: ["multi"] };

/** Small "pick one" dialog. Resolves to the chosen index, or null if closed. */
export async function pickIndex(title, labels, label = "Choose") {
  const content = `<div class="wc-dialog"><label class="wc-wide">${esc(label)}
    <select name="pick">${labels.map((l, i) => `<option value="${i}">${esc(l)}</option>`).join("")}</select></label></div>`;
  const r = await foundry.applications.api.DialogV2.wait({
    window: { title }, classes: ["wildcard"], content,
    buttons: [{ action: "ok", label: "Next", default: true, callback: (ev, button) => Number(button.form.elements.pick.value) }],
    rejectClose: false
  });
  return typeof r === "number" ? r : null;
}

/**
 * Ask for modifiers before anything is rolled.
 * kind: "ranged" | "melee" | "trait".  rof > 1 adds Shots and Recoil.
 * skills: names to pick from (when no skill is set).  pp: { cost, value, max } adds a power points field.
 * Resolves to { skill, tn, shots, pp, mods } or null if closed.
 */
export async function askMods({ title, kind = "trait", skills = null, tn = 4, auto = [], targets = [], rof = 1, pp = null, note = "", defaults = {}, defaultLabels = {}, options = [], calledShot = false, header = "", tools = null, baseRof = null, bonusLabel = "", recoil = true, shotsLabel = "Shots (rate of fire)", group = false, aimed = false, rockRoll = false }) {
  const fields = FIELDS[kind];
  const sel = k => {
    const opts = CHOICES[k].opts.map(([l, v]) => [l, v]);
    // A detected value that isn't one of the standard choices (Dodge -2 vs Light cover, shield cover -1...) gets its own entry.
    if (defaults[k] != null && !opts.some(o => o[1] === defaults[k])) opts.push([defaultLabels[k] ?? "Detected", defaults[k]]);
    return `<label>${CHOICES[k].label}
      <select name="${k}">${opts.map(([l, v]) => `<option value="${v}"${defaults[k] === v ? " selected" : ""}>${l}${v ? ` (${v})` : ""}</option>`).join("")}</select></label>`;
  };
  // A toggle chip: a real checkbox (so the form reads it as before) dressed as a button. The hint is a tooltip.
  const cap = t => t ? t[0].toUpperCase() + t.slice(1) : "";
  const val = v => v ? `<b>${v > 0 ? "+" : "\u2212"}${Math.abs(v)}</b>` : "";
  const chip = ({ name, label, value = 0, hint = "", attrs = "" }) =>
    `<label class="wc-check wc-tog"${hint ? ` data-tooltip="${esc(hint)}"` : ""}><input type="checkbox" name="${name}"${attrs}><span>${esc(label)}</span>${val(value)}</label>`;
  const optChip = (o, i) => chip({ name: `opt${i}`, label: o.label, value: o.value,
    hint: cap([o.hint, o.dmg && !/damage/i.test(o.hint ?? "") ? `${o.dmg > 0 ? "+" : ""}${o.dmg} damage` : ""].filter(Boolean).join(". ")),
    attrs: `${o.group ? ` data-group="${esc(o.group)}"` : ""}${o.flag ? ` data-flag="${esc(o.flag)}"` : ""}${o.resetCover ? " data-reset-cover" : ""}${o.on ? " checked" : ""}` });
  // Options in groups: what's going on, the attack itself, the target, then edges and the table's own quick modifiers.
  const GROUPS = [["situation", "Situation"], ["attack", "Attack"], ["target", "Target"], ["edge", "Edges & quick modifiers"]];
  const groupHTML = (title, chips) => chips.length ? `<div class="wc-tgroup wc-wide"><div class="wc-tgh">${esc(title)}</div><div class="wc-tgl">${chips.join("")}</div></div>` : "";
  const extras = [
    group ? chip({ name: "group", label: "Group roll", hint: "This Extra rolls a Wild Die too" }) : "",
    tools?.damage ? chip({ name: "raise", label: "Damage + raise", hint: "Only for Damage only: adds the raise die" }) : ""
  ].filter(Boolean);
  const content = `
    ${header ? `<div class="wc-stats">${header}</div>` : ""}
    <div class="wc-dialog">
      ${skills ? `<label class="wc-wide">No skill is set for this. Roll with
        <select name="skill">${skills.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}<option value="">Unskilled (d4-2)</option></select></label>` : ""}
      ${rof > 1 ? `<label>${esc(shotsLabel)}
        <select name="shots">${Array.from({ length: rof }, (_, i) => `<option value="${i + 1}">${i + 1}${bonusLabel && baseRof != null && i + 1 > baseRof ? ` (${esc(bonusLabel)})` : ""}</option>`).join("")}</select></label>
        ${recoil ? `<div class="wc-tcell">${chip({ name: "recoil", label: "Recoil", value: -2, hint: rockRoll ? "Rock and Roll!: off, since there is no Recoil if the shooter didn't move this turn. Turn it on if they moved" : "On for 2 or more shots; turn it off if the weapon is braced", attrs: " disabled" })}</div>` : ""}` : ""}
      ${calledShot ? `<label>Called shot
        <select name="called">${CALLED.map(([l, a, d], i) => `<option value="${i}">${l}${a ? ` (${a})` : ""}${d ? `, +${d} damage` : ""}</option>`).join("")}</select></label>` : ""}
      ${fields.map(sel).join("")}
      <label>Target number <input type="number" name="tn" value="${tn}" min="2" step="1"></label>
      <label>Other modifier <input type="number" name="mod" value="0" step="1"></label>
      ${pp ? `<label class="wc-wide">Power points to spend (you have ${pp.value} of ${pp.max})
        <input type="number" name="pp" value="${pp.cost}" min="0" step="1"></label>` : ""}
      ${GROUPS.map(([cat, title]) => groupHTML(title, options.map((o, i) => (o.cat ?? "edge") === cat ? optChip(o, i) : "").filter(Boolean))).join("")}
      ${groupHTML("Roll", extras)}
      ${auto.length ? `<p class="wc-hint wc-wide">Applied automatically: ${auto.map(m => `${esc(m.label)} ${m.value > 0 ? "+" : ""}${m.value}`).join(", ")}</p>` : ""}
      ${note ? `<p class="wc-hint wc-wide">${esc(note)}</p>` : ""}
      ${kind !== "trait" && !aimed ? `<p class="wc-hint wc-wide">${targets.length ? `Targeting: ${esc(targets.join(", "))}` : "No target selected. You can still roll damage afterwards."}</p>` : ""}
    </div>`;

  /** Everything the form says: modifiers to hit, damage bonuses, flags. Shared by Roll and Damage only. */
  const read = f => {
    const shots = rof > 1 ? Number(f.shots.value) || 1 : 1;
    const out = { action: "roll", skill: skills ? f.skill.value : null, tn: Number(f.tn.value) || 4, shots, pp: pp ? Number(f.pp.value) || 0 : 0, group: !!f.group?.checked, mods: [] };
    for (const k of fields) {
      const v = Number(f[k].value);
      if (v) out.mods.push({ label: `${CHOICES[k].label}: ${f[k].selectedOptions[0].text.split(" (")[0]}`, value: v });
    }
    out.dmg = [];
    out.flags = [];
    options.forEach((o, i) => {
      if (!f[`opt${i}`]?.checked) return;
      if (o.flag) out.flags.push(o.flag);
      if (o.value || (!o.dmg && !o.flag)) out.mods.push({ label: o.modLabel ?? o.label, value: o.value });
      if (o.dmg) out.dmg.push({ label: o.label, value: o.dmg });
    });
    if (calledShot) {
      const [l, a, d] = CALLED[Number(f.called.value) || 0];
      if (a) out.mods.push({ label: `Called shot: ${l}`, value: a });
      if (d) out.dmg.push({ label: `Called shot: ${l}`, value: d });
    }
    if (shots > 1 && recoil) {
      const rc = f.recoil.checked ? -2 : 0;
      if (rc) out.mods.push({ label: "Recoil", value: rc });
      else if (rockRoll) out.rockRoll = true;
    }
    const other = Number(f.mod.value) || 0;
    if (other) out.mods.push({ label: "Other", value: other });
    return out;
  };

  return foundry.applications.api.DialogV2.wait({
    window: { title },
    classes: ["wildcard"],
    content,
    // Recoil follows the number of shots: off for 1, on (and changeable) for more.
    render: (ev, dialog) => {
      const root = dialog.element ?? ev.target?.element ?? document;
      // Options that share a group are mutually exclusive.
      root.querySelectorAll("input[data-group]").forEach(cb => cb.addEventListener("change", () => {
        if (cb.checked) root.querySelectorAll(`input[data-group="${cb.dataset.group}"]`).forEach(o => { if (o !== cb) o.checked = false; });
      }));
      // Ignore Shield on a ranged attack: the shield's cover no longer counts, so Cover goes to None (and back when unticked).
      const ign = root.querySelector("input[data-reset-cover]"), coverSel = root.querySelector("select[name=cover]");
      if (ign && coverSel) {
        const before = coverSel.value;
        ign.addEventListener("change", () => { coverSel.value = ign.checked ? "0" : before; });
      }
      const shotsSel = root.querySelector("select[name=shots]"), rc = root.querySelector("input[name=recoil]");
      if (shotsSel && rc) {
        const sync = () => { const many = Number(shotsSel.value) > 1; rc.disabled = !many; rc.checked = many && !rockRoll; };
        shotsSel.addEventListener("change", sync); sync();
      }
      // The net modifier to hit, shown on the Roll button and kept up to date.
      const form = root.querySelector("form") ?? root;
      const rollBtn = root.querySelector('button[data-action="roll"]');
      if (rollBtn) {
        const net = document.createElement("span");
        net.className = "wc-net";
        rollBtn.append(net);
        const autoSum = auto.reduce((n, m) => n + (Number(m.value) || 0), 0);
        const update = () => {
          const f = form.elements ?? {};
          let n = autoSum;
          for (const k of fields) n += Number(f[k]?.value) || 0;
          options.forEach((o, i) => { if (f[`opt${i}`]?.checked) n += Number(o.value) || 0; });
          if (calledShot) n += CALLED[Number(f.called?.value) || 0]?.[1] ?? 0;
          if (f.recoil?.checked && !f.recoil.disabled) n -= 2;
          n += Number(f.mod?.value) || 0;
          net.textContent = n ? `${n > 0 ? "+" : "\u2212"}${Math.abs(n)}` : "\u00b10";
          net.classList.toggle("wc-neg", n < 0);
          net.classList.toggle("wc-pos", n > 0);
        };
        form.addEventListener("change", update);
        form.addEventListener("input", update);
        update();
      }
    },
    // Roll on the left, then Reload, then Damage only.
    buttons: sortButtons([...(tools?.damage ? [{
      action: "damage", label: "Damage only", icon: "fa-solid fa-droplet",
      callback: (ev, button) => ({ ...read(button.form.elements), action: "damage", raise: !!button.form.elements.raise?.checked, mod: Number(button.form.elements.mod.value) || 0 })
    }] : []), ...(tools?.reload ? [{
      action: "reload", label: "Reload", icon: "fa-solid fa-rotate-right",
      callback: () => ({ action: "reload" })
    }] : []), {
      action: "roll", label: "Roll", icon: "fa-solid fa-dice-d6", default: true,
      callback: (ev, button) => read(button.form.elements)
    }]),
    rejectClose: false
  });
}

const BUTTON_ORDER = { roll: 0, reload: 1, damage: 2 };
function sortButtons(list) { return list.sort((a, b) => (BUTTON_ORDER[a.action] ?? 9) - (BUTTON_ORDER[b.action] ?? 9)); }

/**
 * Roll `shots` trait dice plus a Wild Die (Wild Cards only). The Wild Die replaces the lowest trait
 * die if it is higher. Each remaining die is one attack. Critical failure (Wild Cards): more than half
 * of ALL dice rolled show a 1 on their first roll.
 *
 * Every die is its own roll term, so aces (exploding dice) stay with the die that exploded.
 * die = { sides, mod, wild, label }
 */
/**
 * The Wild Die look (Dice So Nice) of the player who owns this character, so it looks the same whoever rolls: when the GM rolls for a
 * player's character, the Wild Die would otherwise use the GM's own SWADE dice settings. Only used when exactly one player owns the
 * character and has chosen a Wild Die look. Returns null to leave SWADE's normal behaviour alone.
 */
function ownerWildLook(actor) {
  try {
    if (!actor || !game.dice3d?.DiceFactory) return null;
    const owners = game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER"));
    if (owners.length !== 1) return null;
    const u = owners[0];
    const system = u.getFlag("swade", "dsnWildDiePreset") || "none";
    if (system === "none") return null;
    return { system, colorset: u.getFlag("swade", "dsnWildDie"), colors: u.getFlag("swade", "dsnCustomWildDieColors"), opts: u.getFlag("swade", "dsnCustomWildDieOptions") };
  } catch { return null; }
}

function useWildLook(roll, look) {
  const term = roll.terms.find(t => t.options?.flavor === game.i18n.localize("SWADE.WildDie") || t.constructor?.DENOMINATION === "w");
  if (!term) return;
  if (look.colorset === "customWildDie") {
    foundry.utils.setProperty(term, "options.colorset", "customWildDie");
    foundry.utils.setProperty(term, "options.appearance", {
      colorset: "custom", foreground: look.colors?.labelColor, background: look.colors?.diceColor, edge: look.colors?.edgeColor,
      outline: look.colors?.outlineColor, font: look.opts?.font, material: look.opts?.material, texture: look.opts?.texture, system: look.system
    });
  } else {
    foundry.utils.setProperty(term, "options.colorset", look.colorset);
    foundry.utils.setProperty(term, "options.appearance", { colorset: look.colorset, system: look.system });
  }
  const preset = game.dice3d.DiceFactory.systems.get(look.system)?.dice.get(`d${term.faces}`);
  if (preset) {
    if (preset.modelFile && !preset.modelLoaded) preset.loadModel(game.dice3d.DiceFactory.loaderGLTF);
    preset.loadTextures();
  }
}

/**
 * Dice So Nice shows a roll saved in chat from a copy that SWADE rebuilds on this computer, and the rebuilt Wild Die takes the local user's
 * dice settings again. So just before the dice are thrown, put the owning player's Wild Die look back on it.
 */
export function registerWildLook() {
  Hooks.on("diceSoNiceRollStart", (messageId, context) => {
    try {
      const msg = game.messages.get(messageId);
      if (!msg) return;
      const uuid = msg.flags?.wildcard?.state?.actorUuid ?? msg.flags?.wildcard?.dmg?.src?.actorUuid;
      const actor = (uuid ? fromUuidSync(uuid) : null) ?? game.actors.get(msg.speaker?.actor);
      const look = ownerWildLook(actor?.actor ?? actor);
      if (look && context?.roll) useWildLook(context.roll, look);
    } catch (e) { console.warn("WildCard | could not set the Wild Die look", e); }
  });
}

export async function rollPool(wildCard, die, mods, shots = 1, actor = null) {
  const all = [...mods];
  if (die.mod) all.push({ label: die.label ?? "Die modifier", value: die.mod });

  // Dice modifiers (Conviction "+1d6x", bonus dice from edges) are rolled as their own terms.
  const flat = [], extra = [];
  for (const m of all) {
    if (typeof m.value === "string" && /d\d/i.test(m.value)) {
      const expr = m.value.trim().replace(/^\+/, "");
      try {
        const rr = await new Roll(expr).evaluate();
        extra.push(rr);
        flat.push({ label: m.label, value: rr.total, dice: m.value });
      } catch { /* unreadable dice modifier, skip */ }
    } else flat.push({ label: m.label, value: Number(m.value) || 0 });
  }
  const bonus = flat.reduce((n, m) => n + m.value, 0);

  const terms = Array.from({ length: shots }, () => `1d${die.sides}x`);
  // SWADE's own Wild Die term, so Dice So Nice shows it in the color/dice set the player chose for the Wild Die.
  if (wildCard) terms.push(CONFIG.Dice?.terms?.w ? `1dw${die.wild}` : `1d${die.wild}x`);
  const roll = new Roll(terms.join(" + "));
  const look = wildCard && actor ? ownerWildLook(actor) : null;
  if (look) { try { useWildLook(roll, look); } catch (e) { console.warn("WildCard | could not copy the owner's Wild Die look", e); } }
  await roll.evaluate();

  // Every die, with its full chain of explosions, so the card can show exactly what happened.
  const dice = roll.dice.map((t, i) => {
    const rs = t.results.map(r => r.result);
    return { kind: i < shots ? "trait" : "wild", sides: t.faces, rolls: rs, total: rs.reduce((x, y) => x + y, 0), first: rs[0], used: i < shots };
  });
  const vals = dice.slice(0, shots).map(d => d.total);
  if (wildCard && dice[shots]) {
    let lo = 0;
    vals.forEach((v, i) => { if (v < vals[lo]) lo = i; });
    if (dice[shots].total > vals[lo]) {
      vals[lo] = dice[shots].total;
      dice[lo].used = false;      // the Wild Die replaced this trait die
      dice[shots].used = true;
      dice[shots].replaces = lo;
    } else dice[shots].used = false;
  }
  const ones = dice.filter(d => d.first === 1).length;
  // Critical failure (Wild Cards): more than half of ALL dice rolled show a 1 on their first roll, AND the
  // Wild Die itself is one of them. With a single shot this is automatic (both dice must be 1 either way), but
  // with Rate of Fire 2+ or bonus Fighting dice (Frenzy), a majority of 1s among the trait dice alone, with the
  // Wild Die rolling anything else, is not a critical failure.
  const wildDieWasOne = !wildCard || dice[shots]?.first === 1;
  const crit = !!wildCard && ones > dice.length / 2 && wildDieWasOne;
  const bonusDice = extra.map((rr, i) => ({ label: flat.filter(m => m.dice)[i]?.label ?? "Bonus die", rolls: rr.dice.flatMap(t => t.results.map(x => x.result)), aced: rr.dice.flatMap(t => t.results.map(x => !!x.exploded)), total: rr.total }));

  return {
    roll, extra, crit, mods: flat,
    detail: { dice, bonusDice, ones, count: dice.length },
    shots: vals.map(v => ({ base: v, total: v + bonus })),
    // The original (unrolled) modifiers are kept so a reroll rolls any dice modifiers again.
    pool: { wildCard: !!wildCard, die: { sides: die.sides, wild: die.wild, mod: 0 }, mods: all.map(m => ({ label: m.label, value: m.value })), shots }
  };
}

/**
 * Extras and Critical Failures (SWADE): when it matters, as when casting a power, an Extra whose trait die shows a 1 rolls a d6,
 * and a 1 on that is a Critical Failure. Marks `res.crit` and returns a note for the card, or null when there was nothing to check.
 */
export async function extraCritCheck(res) {
  if (res.pool?.wildCard || res.crit || res.detail?.dice?.[0]?.first !== 1) return null;
  const d6 = await new Roll("1d6").evaluate();
  res.extra = [...(res.extra ?? []), d6];
  if (d6.total === 1) res.crit = true;
  return `The Extra's trait die came up 1: d6 check ${d6.total}${d6.total === 1 ? ", a Critical Failure" : ", just a failure"}`;
}
