import { SWADE } from "./swade.js";
import { rollPool } from "./roll.js";
import { ID, esc, actorFromUuid, actorOf } from "./util.js";
import { buildDamageContent, damageSetup, rollDamage, diceOf } from "./damage.js";
import { postRoll, buildContent, offerClearTemplate, toGM } from "./cards.js";

/**
 * Area damage helpers: find a template on the map and work out which tokens it touches.
 * Foundry v14 draws templates as Regions (Regions toolbar, Circle / Cone / Line ...), flagged core.MeasuredTemplate.
 * Old-style Measured Templates are still supported. A token is hit when any of a 3 x 3 grid of points
 * across its square falls inside the shape, which matches the Savage Worlds rule that anyone the template touches is affected.
 */
const mineOf = d => d.author?.id === game.user.id || d.user?.id === game.user.id;
const made = (d, i) => d._stats?.createdTime ?? i;

function hasSize(t) {
  if (t.document.documentName === "Region") {
    const b = t.document.bounds ?? t.bounds;
    // A zero-radius circle still has a 2 px bounding box, so ask for a real size.
    return !b || (b.width > 10 && b.height > 10);
  }
  return (t.document.distance ?? 0) > 0;
}

/** Returns a MeasuredTemplate or Region placeable, or null. */
export function findTemplate() {
  const selT = canvas.templates?.controlled ?? [];
  const selR = (canvas.regions?.controlled ?? []).filter(r => hasSize(r));
  const sel = [...selT, ...selR];
  if (sel.length === 1) return sel[0];
  if (sel.length > 1) return null;
  // Template Mode regions, and plain drawn regions with no behaviours (anyone drawing a circle without Template Mode switched on).
  const regions = (canvas.regions?.placeables ?? []).filter(r => r.document.flags?.core?.MeasuredTemplate || r.document.flags?.swade?.preset || !r.document.behaviors?.size);
  const all = [...(canvas.templates?.placeables ?? []), ...regions]
    .map((t, i) => ({ t, at: made(t.document, i) }))
    .filter(x => hasSize(x.t))
    .sort((a, b) => b.at - a.at)
    .map(x => x.t);
  return all.find(t => mineOf(t.document)) ?? all[0] ?? null;
}

/** Dead, incapacitated or defeated: not a target for area damage. */
function isDown(t) {
  if (["defeated", "dead", "incapacitated"].some(s => t.document?.hasStatusEffect?.(s) || t.actor?.statuses?.has?.(s))) return true;
  if (t.combatant?.defeated || t.combatant?.isDefeated) return true;
  return !!t.actor?.system?.status?.isIncapacitated;
}

export function tokensIn(template) {
  const doc = template.document;
  const grid = canvas.grid.size, out = [];
  let inside;
  if (doc.documentName === "Region") {
    inside = (x, y, el) => doc.testPoint({ x, y, elevation: el });
  } else {
    // The placeable's shape is only built once it has been drawn, so compute it if it is not there yet.
    let shape = template.shape;
    if (!shape?.contains) { try { shape = template._computeShape?.(); } catch { shape = null; } }
    if (!shape?.contains) return [];
    inside = (x, y) => shape.contains(x - doc.x, y - doc.y);
  }
  out.skipped = 0;
  for (const t of canvas.tokens.placeables) {
    if (!t.actor) continue;
    // Loot drops and chests on the map aren't creatures.
    if (["drop", "chest"].includes(t.document.getFlag?.(ID, "loot")?.kind)) continue;
    const w = t.document.width * grid, h = t.document.height * grid;
    const el = t.document.elevation ?? 0;
    let hit = false;
    for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.1, 0.5, 0.9]) {
      if (inside(t.document.x + fx * w, t.document.y + fy * h, el)) hit = true;
    }
    // Dead, incapacitated and defeated tokens are not targets.
    if (hit && isDown(t)) { out.skipped++; continue; }
    if (hit) out.push(t);
  }
  return out;
}

/** The point an area attack is aimed at: the centre of a burst, or the origin of a cone or stream. Returns {x, y} or null. */
export function pointOf(template) {
  try {
    const doc = template.document;
    if (doc.documentName === "Region") {
      const sh = doc.shapes?.[0];
      if (sh && ["cone", "line"].includes(sh.type) && Number.isFinite(sh.x) && Number.isFinite(sh.y)) return { x: sh.x, y: sh.y };
      const b = doc.bounds ?? template.bounds;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }
    return { x: doc.x, y: doc.y };
  } catch { return null; }
}

/* ---------- Area damage ---------- */
/**
 * Area damage from a template, on either card. From the attack card nothing has been rolled yet, so the damage is rolled straight
 * for the chosen tokens (one roll for all, or one roll each, on a single new card). From a damage card the card is pointed at the
 * chosen tokens: it keeps its roll for the first token and, with separate rolls, rolls fresh for the rest on the same card.
 */
const PRESET = { scone: "swscone", cone: "swcone", stream: "stream", small: "sbt", medium: "mbt", large: "lbt" };
const PRESET_NAME = { scone: "Small cone", cone: "Cone", stream: "Stream", small: "Small burst", medium: "Medium burst", large: "Large burst" };
/**
 * An area item with no damage whose text says "Vigor roll ... Stunned" (the Stun Grenade): its targets roll Vigor or are Stunned.
 * Returns { penalty } (the Vigor modifier when the attack got a raise, read from "at -2 with a raise"), or null for any other item.
 */
export function stunEffect(item) {
  if (!item || String(item.system?.damage ?? "").trim()) return null;
  const t = String(item.system?.description ?? "").replace(/<[^>]+>/g, " ");
  if (!/vigor/i.test(t) || !/stunned/i.test(t)) return null;
  const m = t.match(/at\s*[\u2013\u2212-]\s*(\d+)\s*with a raise/i);
  return { penalty: m ? -Number(m[1]) : -2 };
}

/** Template shapes named in an item's description ("Medium Blast Template", "MBT", "Cone Template" ...), in PRESET keys. */
function templatesFromText(item) {
  const t = String(item?.system?.description ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");
  const out = [];
  if (/\bsmall\s+cone\b/i.test(t)) out.push("scone");
  if (/\bcone\s+template\b/i.test(t.replace(/\bsmall\s+cone\b/gi, ""))) out.push("cone");
  if (/\bstream\s+template\b/i.test(t)) out.push("stream");
  if (/\bsmall\s+(?:blast|burst)\s+template\b|\bSBT\b/i.test(t)) out.push("small");
  if (/\bmedium\s+(?:blast|burst)\s+template\b|\bMBT\b/i.test(t)) out.push("medium");
  if (/\blarge\s+(?:blast|burst)\s+template\b|\bLBT\b/i.test(t)) out.push("large");
  return out;
}
/** The template shapes a weapon or power uses: the boxes ticked on the item, or, with none ticked, the ones its description names. */
export function templateKinds(item) {
  const ticked = Object.entries(item?.system?.templates ?? {}).filter(([k, v]) => v && PRESET[k]).map(([k]) => k);
  return ticked.length ? ticked : templatesFromText(item);
}

/** Put one of SWADE's own template shapes under the mouse for the player to place. Resolves to the placed region, or null if cancelled. */
async function placeTemplate(item, kinds) {
  const make = game.swade?.util?.createRegionFromPreset;
  if (!make) return null;
  let kind = kinds[0];
  if (kinds.length > 1) {
    kind = await foundry.applications.api.DialogV2.wait({
      window: { title: "Which template?" }, classes: ["wildcard"], rejectClose: false,
      content: `<div class="wc-dialog"><p class="wc-hint wc-wide">${esc(item.name)} can use more than one template.</p></div>`,
      buttons: kinds.map(k => ({ action: k, label: PRESET_NAME[k], callback: () => k }))
    });
    if (!kind) return null;
  }
  const before = new Set(canvas.scene.regions.map(r => r.id));
  ui.notifications.info(`WildCard: click the map to place the ${PRESET_NAME[kind].toLowerCase()}. Right-click to cancel.`);
  const doc = await make(PRESET[kind], item);
  const made = doc?.id ? doc : canvas.scene.regions.find(r => !before.has(r.id));
  return made ? (canvas.regions.get(made.id) ?? null) : null;
}

/**
 * Before an area weapon's attack: put its template on the map so the attack is aimed. Resolves to
 * undefined (not an area weapon, or area damage is off), null (cancelled), or { tpl, point, placed }.
 * A template the player already has selected is used as it is.
 */
export async function aimTemplate(item) {
  if (!game.settings.get(ID, "areaDamage")) return undefined;
  const kinds = templateKinds(item);
  if (!kinds.length) return undefined;
  const chosen = (canvas.regions?.controlled?.length ?? 0) + (canvas.templates?.controlled?.length ?? 0) === 1;
  const sel = chosen ? findTemplate() : null;
  if (sel) return { tpl: sel, point: pointOf(sel), placed: false };
  const tpl = await placeTemplate(item, kinds);
  return tpl ? { tpl, point: pointOf(tpl), placed: true } : null;
}

/**
 * The template an attack card should hit. From an attack card with a burst, cone or stream weapon: the one the attack was aimed with,
 * else one placed since this attack or selected, else start placing a new one. Returns { tpl, cancelled }.
 */
async function templateForAttack(message, f, current) {
  let tpl = current, aimed = null;
  if (f.state.tplUuid) { try { const d = await fromUuid(f.state.tplUuid); aimed = d ? (canvas.regions?.get(d.id) ?? canvas.templates?.get(d.id) ?? null) : null; } catch { aimed = null; } }
  const item = await fromUuid(f.state.itemUuid);
  const kinds = templateKinds(item);
  if (aimed) tpl = aimed;
  const chosen = (canvas.regions?.controlled?.length ?? 0) + (canvas.templates?.controlled?.length ?? 0) === 1;
  const fresh = aimed || tpl && (chosen || (tpl.document._stats?.createdTime ?? 0) >= (message.timestamp ?? 0));
  if (kinds.length && !fresh) { tpl = await placeTemplate(item, kinds); if (!tpl) return { tpl: null, cancelled: true }; }
  return { tpl, cancelled: false };
}

export async function areaDamage(message, shotIdx = 0) {
  const f = message.flags[ID];
  const onDamage = f?.kind === "damage";
  if (!onDamage && !(f?.state?.hasDamage && f.state.itemUuid)) return;
  let tpl = findTemplate();
  if (!onDamage) {
    const r = await templateForAttack(message, f, tpl);
    if (r.cancelled) return;
    tpl = r.tpl;
  }
  if (!tpl) return ui.notifications.warn("WildCard: draw a template first. Open the Regions tools on the left, turn on Template Mode, pick Circle, Cone or Line and drag on the map. Then click this again. With several templates, select the one you mean.");
  const found = tokensIn(tpl);
  if (!found.length) return ui.notifications.warn(found.skipped ? `WildCard: the template only touches ${found.skipped} dead or incapacitated token${found.skipped > 1 ? "s" : ""}, which are ignored.` : "WildCard: that template isn't touching any tokens.");
  const COVER = [[0, "No cover"], [2, "+2: drywall, thick leather, wooden shield"], [4, "+4: sheet metal, steel car door"], [6, "+6: oak door, cinder block"], [8, "+8: brick wall"], [10, "+10: stone wall, tree, bulletproof glass"]];
  // A prone token takes 4 less damage from an area effect (SWADE); ticked for tokens marked Prone.
  const rows = found.map((t, i) => `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:4px 0"><label class="wc-check" style="flex:1 1 140px"><input type="checkbox" name="t${i}" checked> ${esc(t.name)}</label>
      <select name="c${i}" style="flex:1 1 190px" aria-label="Cover for ${esc(t.name)}">${COVER.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
      <label class="wc-check" style="flex:0 0 auto" data-tooltip="Prone: 4 less damage from an area effect"><input type="checkbox" name="p${i}"${t.actor?.statuses?.has("prone") ? " checked" : ""}> Prone -4</label></div>`).join("");
  const picked = await foundry.applications.api.DialogV2.wait({
    window: { title: "Area damage" }, classes: ["wildcard"], rejectClose: false,
    content: `<div class="wc-dialog"><p class="wc-hint wc-wide">Tokens the template touches. Untick any that should not take the damage. If a solid obstacle stands between a token and the blast, pick its cover: the damage is reduced by that amount. A prone token takes 4 less.</p>${rows}
      <div class="wc-wide" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--wc-t-line, rgba(128,128,128,.5))">
        <label class="wc-check" style="font-size:.9em;font-weight:500"><input type="checkbox" name="separate"${game.settings.get(ID, "areaSeparate") ? " checked" : ""}> Roll damage separately for each token</label>
        <span class="wc-sub" style="display:block;margin-top:2px">Each token gets its own damage roll, all on one card with its own Apply button.</span></div></div>`,
    buttons: [{ action: "ok", label: "Use these targets", default: true, callback: (ev, b) => ({ tokens: found.map((t, i) => ({ t, cover: Number(b.form.elements[`c${i}`]?.value) || 0, prone: !!b.form.elements[`p${i}`]?.checked })).filter((x, i) => b.form.elements[`t${i}`]?.checked), separate: !!b.form.elements.separate?.checked }) }]
  });
  if (!picked?.tokens?.length) return;
  const list = picked.tokens.map(({ t, cover, prone }) => ({ uuid: t.document.uuid, name: t.name, ...(cover ? { cover } : {}), ...(prone ? { prone: true } : {}) }));
  const separate = !!picked.separate && list.length > 1;

  // From the attack card: roll the damage now, for exactly these tokens.
  if (!onDamage) {
    const created = await rollDamage(message, shotIdx, { area: { targets: list, each: separate } });
    if (created && tpl?.document?.uuid) await created.setFlag(ID, "tplUuid", tpl.document.uuid);
    // If the damage can't hurt anyone (nothing to apply), the area is resolved already: offer to clear the template now.
    if (created) askClear(created.id);
    return created;
  }
  if (tpl?.document?.uuid) await message.setFlag(ID, "tplUuid", tpl.document.uuid);
  await message.unsetFlag(ID, "tplAsked").catch(() => {});

  // From a damage card: re-aim it.
  const d = foundry.utils.deepClone(f.dmg);
  d.targets = list;
  d.each = false;
  if (d.src) d.src.targets = list;
  const rolls = [];
  if (separate && d.src) {
    const setup = await damageSetup(d.src, d.src.shotIdx ?? 0);
    if (setup) {
      d.each = true;
      for (const [i, t] of d.targets.entries()) {
        if (i === 0) { t.rolled = f.dmg.rolled; t.dice = f.dmg.dice; continue; }
        const r = await setup.rollOne();
        if (!r) { d.each = false; d.targets.forEach(x => { delete x.rolled; delete x.dice; }); break; }
        t.rolled = r.total; t.dice = diceOf(r.roll); rolls.push(r.roll);
      }
    }
  }
  await message.update({
    content: buildDamageContent(d),
    [`flags.${ID}.dmg`]: d, [`flags.${ID}.applied`]: [], [`flags.${ID}.soaking`]: []
  });
  askClear(message.id);
}

/* ---------- Stun (an area item with no damage: targets roll Vigor or are Stunned) ---------- */
export async function stunTargets(message, shotIdx = 0) {
  const f = message.flags[ID], st = f?.state;
  if (!st?.stun || !st.itemUuid) return;
  const r = await templateForAttack(message, f, findTemplate());
  if (r.cancelled) return;
  const tpl = r.tpl;
  if (!tpl) return ui.notifications.warn("WildCard: draw a template first. Open the Regions tools on the left, turn on Template Mode, pick Circle, Cone or Line and drag on the map. Then click this again. With several templates, select the one you mean.");
  const found = tokensIn(tpl);
  if (!found.length) return ui.notifications.warn(found.skipped ? `WildCard: the template only touches ${found.skipped} dead or incapacitated token${found.skipped > 1 ? "s" : ""}, which are ignored.` : "WildCard: that template isn't touching any tokens.");
  const item = await fromUuid(st.itemUuid), eff = stunEffect(item);
  if (!eff) return;
  const shot = st.shots?.[shotIdx];
  const raises = !st.deviated && !st.crit && shot && shot.total >= st.tn ? Math.floor((shot.total - st.tn) / 4) : 0;
  const penalty = raises ? eff.penalty : 0;
  const rows = found.map((t, i) => `<label class="wc-check"><input type="checkbox" name="t${i}" checked> ${esc(t.name)}</label>`).join("");
  const picked = await foundry.applications.api.DialogV2.wait({
    window: { title: item?.name ?? "Stun" }, classes: ["wildcard"], rejectClose: false,
    content: `<div class="wc-dialog"><p class="wc-hint wc-wide">Tokens the template touches. Untick any that should not roll. Each rolls Vigor${penalty ? ` at ${penalty} (the attack got a raise)` : ""}; a failure can then be marked Stunned. Cover does not help against a blast like this.</p>${rows}</div>`,
    buttons: [{ action: "ok", label: "Roll Vigor", icon: "fa-solid fa-dice-d20", default: true, callback: (ev, b) => found.filter((t, i) => b.form.elements[`t${i}`]?.checked).map(t => ({ uuid: t.document.uuid, name: t.name })) }]
  });
  if (!picked?.length) return;
  toGM({ type: "stun", messageId: message.id, targets: picked, penalty, itemName: item?.name ?? "Stun", tplUuid: tpl.document?.uuid ?? null }, executeStun);
  // True when the Vigor rolls are on their way, so the card can grey its Stun targets button.
  return game.user.isGM || !!game.users.activeGM;
}

/** GM client: every token rolls Vigor with a normal WildCard card; a failure posts a note with a button to mark the token Stunned. */
export async function executeStun({ messageId, targets, penalty = 0, itemName = "Stun", tplUuid = null }) {
  for (const t of targets ?? []) {
    const actor = actorOf(t.uuid);
    if (!actor) continue;
    const mods = [...SWADE.traitMods(actor, { attr: "vigor" })];
    if (penalty) mods.push({ label: "Raise on the attack", value: penalty });
    const res = await rollPool(SWADE.isWildCard(actor), SWADE.attributeDie(actor, "vigor"), mods, 1, actor);
    await postRoll({ actor, mode: "trait", subtitle: `${itemName}: Vigor`, res, tn: 4, outcome: { type: "stun", name: t.name, actorUuid: t.uuid } });
  }
  // Everyone has rolled. The GM decides about the template after the Stunned marks (it is a normal Clear-the-template question).
  if (tplUuid && game.settings.get(ID, "areaClear")) {
    const tpl = await fromUuid(tplUuid).catch(() => null);
    if (tpl) {
      const yes = await foundry.applications.api.DialogV2.confirm({
        window: { title: "Clear the template?" }, classes: ["wildcard"], rejectClose: false,
        content: `<div class="wc-dialog"><p class="wc-hint wc-wide">The Vigor rolls are done. Remove the template from the map?</p></div>`,
        yes: { label: "Remove template", default: true }, no: { label: "Keep it" }
      });
      if (yes) await tpl.delete();
    }
  }
}

export async function markStunned(message) {
  const n = message.flags?.[ID]?.stunNote ?? message.flags?.[ID]?.state?.outcome;
  if (!n?.actorUuid || !game.user.isGM) return;
  const actor = await actorFromUuid(n.actorUuid);
  if (!actor) return ui.notifications.warn("WildCard: that token is gone.");
  await SWADE.setStatus(actor, "stunned", true);
  await message.setFlag(ID, "stunApplied", true);
}

/** Ask the GM about clearing the template (from any client). Does nothing while some target still has damage to apply. */
const askClear = messageId => { try { toGM({ type: "clearcheck", messageId }, p => offerClearTemplate(p.messageId)); } catch (e) { console.warn("WildCard | clear check failed", e); } };

/* ---------- Deviation (a missed burst lands somewhere else) ---------- */
/**
 * SWADE: a missed burst deviates. Distance is 1d6 inches for a thrown weapon and 2d6 for a fired one, multiplied by the range band
 * (Short x1, Medium x2, Long x3, Extreme x4) and never more than half the distance to the attacker. Direction is a d12 read as a clock
 * facing along the line of fire, 12 straight past the target. Powers are treated like thrown weapons. Cones and streams do not deviate.
 */
export async function executeDeviate({ messageId }) {
  const msg = game.messages.get(messageId);
  const st0 = msg?.flags?.[ID]?.state;
  if (!st0?.tplUuid || st0.deviated) return;
  const doc = await fromUuid(st0.tplUuid);
  if (!doc) return ui.notifications.warn("WildCard: the template for this attack is gone, so there is nothing to move.");
  const sh = doc.shapes?.[0];
  if (doc.documentName !== "Region" || !["circle", "ellipse"].includes(sh?.type)) return ui.notifications.warn("WildCard: only bursts deviate. A cone or stream that misses has no effect.");
  const actor = await fromUuid(st0.actorUuid), item = await fromUuid(st0.itemUuid);
  const src = SWADE.attackerToken(actor?.actor ?? actor, item);
  if (!src) return ui.notifications.warn("WildCard: the attacker needs a token on this scene to work out the deviation.");
  const grid = doc.parent.grid, from = src.getCenterPoint(), at = { x: sh.x, y: sh.y };
  const dist = grid.measurePath([from, at], {})?.distance ?? 0;
  const thrown = item?.type === "power" || /athletic|throw/i.test(String(SWADE.weaponTrait(item) ?? ""));
  const r = item ? SWADE.rangeOf(item) : null;
  const band = r && dist > 0 ? (dist > r.long ? 3 : dist > r.medium ? 2 : dist > r.short ? 1 : 0) : 0;
  const mult = band + 1;
  const dice = thrown ? "1d6" : "2d6";
  const rd = await new Roll(dice).evaluate(), rc = await new Roll("1d12").evaluate();
  const cap = dist / 2;
  const bomb = st0.bombard ? 2 : 1;
  let inches = rd.total * mult * bomb;
  const capped = inches > cap;
  if (capped) inches = cap;
  const hour = rc.total;
  const ang = (hour % 12) * Math.PI / 6;
  // The clock faces along the line of fire: 12 is straight past the target (away from the attacker), 6 is back toward the attacker,
  // 3 is to the attacker's right and 9 to the left as they look at the target.
  let ux = at.x - from.x, uy = at.y - from.y;
  const len = Math.hypot(ux, uy) || 1;
  ux /= len; uy /= len;
  const px = inches * grid.size / grid.distance;
  const dx = (ux * Math.cos(ang) - uy * Math.sin(ang)) * px, dy = (ux * Math.sin(ang) + uy * Math.cos(ang)) * px;
  await doc.update({ shapes: doc.shapes.map(s => { const o = s.toObject(); o.x += dx; o.y += dy; return o; }) });
  const round = n => Math.round(n * 10) / 10;
  const text = `${dice} = ${rd.total}${mult > 1 ? ` x ${mult} (${["Short", "Medium", "Long", "Extreme"][band]} range)` : ""}${bomb > 1 ? " x 2 (Bombard doubles deviation)" : ""}, so ${round(rd.total * mult * bomb)} in${capped ? `, limited to ${round(cap)} in (half the distance to the attacker)` : ""}. Direction: ${hour} o'clock, where 12 is straight past the target and 6 is back toward the attacker.`;
  await ChatMessage.create({
    content: `<div class="wc-card wc-note"><strong>${esc(st0.actorName)}: deviation</strong><span class="wc-sub">The burst lands ${round(inches)} in from where it was aimed. ${esc(text)}</span></div>`,
    rolls: [rd, rc], speaker: { alias: "WildCard" }
  });
  const st = foundry.utils.deepClone(st0);
  st.deviated = true;
  st.notes = [...(st.notes ?? []), `Deviated ${round(inches)} in (${hour} o'clock). Anyone under the template now is hit`];
  await msg.update({ content: buildContent(st), [`flags.${ID}.state`]: st });
}


