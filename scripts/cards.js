import { SWADE } from "./swade.js";
import { rollPool, extraCritCheck } from "./roll.js";
import { ID, esc, nameOf, actorFromUuid, modSum, sign, actorOf, fa, CRIT, ICON, supersede, aceNum, BENNY_I, BENNY_GM_I, BENNY_REROLL, KEEP_RESULT, gmIcon } from "./util.js";
import { stunEffect, templateKinds, aimTemplate, areaDamage, stunTargets, executeStun, markStunned, executeDeviate } from "./area.js";
import { applyVehicleCrit, applyInjury, executeTest } from "./tables.js";
import { buildDamageContent, rollDamage, postFixedDamage, rollDamageDirect } from "./damage.js";
import { outOfControl, vehicleOccupants, goOutOfControl } from "./vehicle.js";
import { executeOffer } from "./trade.js";
import { sanitizeStashPayload, executeStash } from "./party-loot.js";
import { sanitizeDropPayload, executeDrop } from "./map-loot.js";
import { sanitizeShopPayload, executeShop } from "./merchant.js";
import { powerSpec, powerEffectsOn, requestPowerApply, executePowerApply, powerRequestAllowed, registerPowerHooks, executeBacklash, backlashAllowed } from "./power-status.js";

const SOCKET = `module.${ID}`;
const soakedBy = total => (total >= 4 ? Math.floor(total / 4) : 0);
// One trait die and its Ace chain ("6 + 6 + 2 = 14"): every roll but the last Aced.
const chainText = d => d.rolls.map((n, i) => aceNum(n, i < d.rolls.length - 1)).join(" + ") + (d.rolls.length > 1 ? ` = ${d.total}` : "");

/** Collapsible "what exactly was rolled" section, so mistakes are easy to spot. */
function detailHTML(st) {
  const det = st.detail;
  if (!det?.dice) return "";
  const lines = det.dice.map(d => {
    const name = d.kind === "wild" ? `Wild d${d.sides}` : `d${d.sides}`;
    const note = d.kind === "wild"
      ? (d.used ? `<em class="wc-used">replaced die ${d.replaces + 1}</em>` : `<em>not used</em>`)
      : (d.used ? `<em class="wc-used">used</em>` : `<em>replaced by Wild Die</em>`);
    return `<div class="wc-dline${d.used ? " wc-on" : ""}"><span class="wc-dname">${name}</span><span>${chainText(d)}</span>${note}</div>`;
  });
  for (const b of det.bonusDice ?? []) lines.push(`<div class="wc-dline wc-on"><span class="wc-dname">${esc(b.label)}</span><span>${b.rolls.map((n, i) => aceNum(n, b.aced?.[i])).join(" + ")}${b.rolls.length > 1 ? ` = ${b.total}` : ""}</span><em class="wc-used">bonus die</em></div>`);
  const mods = st.mods ?? [];
  const msum = modSum(mods);
  const sums = st.shots.map((s, i) => `<div class="wc-dline wc-on"><span class="wc-dname">${st.shots.length > 1 ? `Shot ${i + 1}` : "Total"}</span><span>${s.base ?? "?"} ${msum >= 0 ? "+" : "-"} ${Math.abs(msum)} = <strong>${s.total}</strong></span></div>`);
  const crit = st.mode !== "soak" && det.count ? `<div class="wc-dline wc-on"><span class="wc-dname">Ones</span><span>${det.ones} of ${det.count} dice showed 1${st.crit && !st.pp?.shortCrit ? " (critical failure)" : ""}</span></div>` : "";
  const modList = mods.length ? `<div class="wc-dline wc-on"><span class="wc-dname">Modifiers</span><span>${mods.map(m => `${esc(m.label)} ${sign(m.value)}`).join(", ")}</span></div>` : "";
  return `<details class="wc-detail"><summary>Dice and modifiers</summary>${lines.join("")}${modList}${sums.join("")}${crit}</details>`;
}

/* =========================================================
 * Roll card (skills, attributes, attacks, powers, soak)
 * The whole card is rebuilt from one saved "state" object,
 * so rerolls can simply update the state and redraw.
 * ========================================================= */
export function buildContent(st) {
  const soak = st.mode === "soak";
  const [win, lose] = st.mode === "attack" ? ["Hit", "Miss"] : ["Success", "Failure"];

  const rows = st.shots.map(s => {
    if (soak) {
      const n = st.crit ? 0 : soakedBy(s.total);
      return { total: s.total, hit: false, tone: n ? (n > 1 ? "raise" : "hit") : "miss",
        verdict: st.crit ? CRIT : (n ? `Soaks ${n} wound${n > 1 ? "s" : ""}` : "No soak"), detail: "Vigor roll" };
    }
    if (st.crit) return { total: s.total, hit: false, tone: "crit", verdict: CRIT,
      detail: st.pp?.shortCrit ? "Failed while Shorting" : st.pool && !st.pool.wildCard ? "A 1, then a 1 on the d6 check" : "Most dice came up 1" };
    const hit = succeeds(st, s.total);
    const raises = hit ? Math.floor((s.total - st.tn) / 4) : 0;
    return {
      total: s.total, hit, raises, tone: hit ? (raises ? "raise" : "hit") : "miss", detail: `vs TN ${st.tn}`,
      verdict: hit ? (raises ? (raises > 1 ? `${win} +${raises} raises` : "Raise") : win) : lose
    };
  });
  const tone = rows.some(r => r.tone === "crit") ? "crit" : rows.some(r => r.tone === "raise") ? "raise"
    : rows.some(r => r.tone === "hit") ? "hit" : "miss";

  const canDamage = !soak && st.itemUuid && st.hasDamage && (st.mode === "attack" || st.mode === "power");
  // A weapon or power with a template (burst, cone, stream) rolls its damage at the tokens the template touches, so its button says so.
  const useArea = !!st.area && game.settings.get(ID, "areaDamage");
  const useStun = !!st.stun && !!st.area && !soak && st.mode === "attack" && game.settings.get(ID, "areaDamage");
  const dmgBtn = i => {
    if (useStun) {
      if (!(rows[i].hit || st.deviated)) return "";
      const raise = rows[i].raises;
      return `<button type="button" class="${raise ? "wc-raise" : ""}" data-wc-action="stun" data-wc-shot="${i}" data-tooltip="Draw or pick the template, then choose who it hits. Each target rolls Vigor${raise ? " at a penalty (raise)" : ""}; failures can be marked Stunned." aria-label="${raise ? "Stun targets with a raise" : "Stun targets"}">${fa("bullseye")}${raise ? ICON.burst : ""} ${raise ? "Stun targets + raise" : "Stun targets"}</button>`;
    }
    if (!(canDamage && (rows[i].hit || (useArea && st.deviated)))) return "";
    const raise = rows[i].raises;
    const shotTitle = rows.length > 1 ? ` title="Shot ${i + 1}"` : "";
    if (useArea) return `<button type="button" class="${raise ? "wc-raise" : ""}" data-wc-action="area" data-wc-shot="${i}" data-tooltip="Draw or pick the template, then choose who it hits"${shotTitle} aria-label="${raise ? "Area damage with a raise" : "Area damage"}">${fa("bullseye")}${raise ? ICON.burst : ""} ${raise ? "Area damage + raise" : "Area damage"}</button>`;
    return `<button type="button" class="${raise ? "wc-raise" : ""}" data-wc-action="damage" data-wc-shot="${i}"${rows.length > 1 ? ` title="Shot ${i + 1}" aria-label="${raise ? "Roll damage with a raise" : "Roll damage"}, shot ${i + 1}"` : ""}>${raise ? `${ICON.burst} Roll damage + raise` : `${ICON.drop} Roll damage`}</button>`;
  };

  let body;
  if (rows.length === 1) {
    const r = rows[0];
    body = `<div class="wc-result"><span class="wc-total">${r.total}</span>
      <span class="wc-verdict">${r.verdict}<small>${r.detail}</small></span></div>`;
  } else {
    body = `<div class="wc-shots">${rows.map((r, i) => `
      <div class="wc-shot wc-${r.tone}"><span class="wc-shotn">${i + 1}</span><span class="wc-shottotal">${r.total}</span>
        <span class="wc-shotverdict">${r.verdict}</span>${dmgBtn(i)}</div>`).join("")}</div>`;
  }

  const modChips = st.mods.map(m => `<span class="wc-chip wc-mod">${esc(m.label)} ${sign(m.value)}</span>`).join("");
  const targetChips = (st.targets ?? []).map(t => `<span class="wc-chip">${esc(t.name)}</span>`).join("");
  const notes = (st.notes ?? []).map(n => `<p class="wc-hint">${esc(n)}</p>`).join("");

  const buttons = [];
  const outcome = outcomeHTML(st, rows[0], soak);
  if (rows.length === 1 && dmgBtn(0)) buttons.push(dmgBtn(0));
  const hitShot = useArea && canDamage ? rows.findIndex(r => r.hit || st.deviated) : -1;
  // A missed burst deviates: a button rolls where it lands (the template moves, then Area damage is offered).
  if (useArea && st.tplUuid && !soak && !st.deviated && !rows.some(r => r.hit)) buttons.push(`<button type="button" data-wc-action="deviate" data-tooltip="The attack missed, so the burst lands somewhere else. Rolls the direction and distance and moves the template." aria-label="Roll deviation">${fa("shuffle")} Roll deviation</button>`);
  if (hitShot >= 0) buttons.push(`<button type="button" class="wc-secondary wc-mini" data-wc-action="damage" data-wc-shot="${hitShot}" data-tooltip="Roll damage for a single target, without a template" aria-label="Roll damage for one target">${ICON.drop}</button>`);
  if (soak && st.soak) {
    const t = actorOf(st.soak.targetUuid);
    // Damage already applied without a soak: the result is worked out from how the target was before it, since Apply result replaces it.
    const prior = st.soak.damageMessageId ? priorApply(st.soak.damageMessageId, st.soak.targetUuid) : null;
    const base = prior && !prior.flags[ID].undo.soakFrom ? prior.flags[ID].undo.before : null;
    const r = t ? SWADE.resolveDamage(t, st.soak.damage, st.soak.ap, st.crit ? 0 : soakedBy(st.shots[0].total), st.soak.heavy, base) : null;
    if (r) buttons.push(`<p class="wc-hint" style="width:100%;margin:0">${esc(r.label)}</p>`);
    if (base) buttons.push(`<p class="wc-hint" style="width:100%;margin:0">The damage was already applied: Apply result undoes it and applies this instead.</p>`);
    buttons.push(`<button type="button" data-wc-action="apply-soak" data-wc-target="${esc(st.soak.targetUuid)}">Apply result</button>`);
  }
  const locked = st.crit && SWADE.critRerollLocked();
  const hint = (st.rerollHint ?? []).join(", ");
  const remind = hint && !st.rerolls && !locked ? `<div class="wc-remind"><i class="fa-solid fa-circle-info wc-fa" aria-hidden="true"></i> Reroll with a Benny: <b>${esc(hint)}</b></div>` : "";
  if (st.mode === "power" && st.crit) buttons.push(`<button type="button" class="wc-secondary" data-wc-action="backlash" data-tooltip="Backlash: the caster takes a level of Fatigue, and all their active powers end" aria-label="Apply Backlash">${fa("bolt-lightning")} Backlash</button>`);
  if (!soak && st.mode === "attack") buttons.push(`<button type="button" class="wc-secondary wc-mini wc-gm" data-wc-action="retarget" data-tooltip="Retarget (GM only): point this attack at the tokens you have targeted now" aria-label="Retarget">${ICON.aim}</button>`);
  buttons.push(`<button type="button" class="wc-secondary wc-mini wc-gm" data-wc-action="reroll-free" data-tooltip="Free reroll (GM only, no benny spent)" aria-label="Free reroll">${ICON.arrow}</button>`);
  buttons.push(locked
    ? `<button type="button" class="wc-secondary wc-mini" disabled data-tooltip="Critical failures can't be rerolled" aria-label="No reroll">${ICON.benny}</button>`
    : `<button type="button" class="wc-secondary wc-mini" data-wc-action="reroll" data-tooltip="Reroll, spend a Benny${hint ? ` (${esc(hint)})` : ""}${st.rerolls ? ` (rerolled ${st.rerolls}x)` : ""}" aria-label="Reroll with a Benny">${ICON.benny}</button>`);

  return `
  <div class="wc-card wc-${tone}">
    <div class="wc-head"><strong>${esc(st.actorName)}</strong><span class="wc-sub">${esc(st.subtitle)}</span>${st.skillLabel ? `<span class="wc-skill">${esc(st.skillLabel)}</span>` : ""}<span class="wc-gm wc-gm-corner" role="button" tabindex="0" data-wc-action="gm" data-tooltip="GM only: adjust this roll (fix modifiers or the target number)" aria-label="GM adjust"></span></div>
    ${body}
    ${(st.badges ?? []).length ? `<div class="wc-chips">${st.badges.map(b => `<span class="wc-badge">${esc(b)}</span>`).join("")}</div>` : ""}
    ${modChips ? `<div class="wc-chips">${modChips}</div>` : ""}
    ${targetChips ? `<div class="wc-chips">${targetChips}</div>` : ""}
    ${remind}
    ${outcome.line}
    ${notes}
    ${effectsHTML(st, rows)}
    ${detailHTML(st)}
    <div class="wc-actions">${outcome.button}${buttons.join("")}</div>
  </div>`;
}


/**
 * A power's Active Effects (Protection's Armor/Toughness, Boost/Lower Trait ...) as draggable links, the same markup SWADE's own power card
 * uses ("Applicable Effects"): drag one onto the target's token or sheet to apply it. WildCard's card replaces SWADE's, so without this list a
 * rolled power had no way to apply its effect. Shown only on a success.
 */
function effectsHTML(st, rows) {
  if (st.mode !== "power" || !st.itemUuid || st.crit || !rows.some(r => r.hit)) return "";
  let item = null;
  try { item = fromUuidSync(st.itemUuid); } catch { /* item gone */ }
  // Powers WildCard puts on by itself don't get the drag list, or a drag would add the bonus a second time.
  if (powerEffectsOn() && powerSpec(item)) return "";
  const fx = (item?.effects?.contents ?? []).filter(e => !e.transfer);
  if (!fx.length) return "";
  const raised = rows.some(r => r.raises);
  const links = fx.map(e => `<a class="content-link wc-fxlink" draggable="true" data-link data-uuid="${esc(e.uuid)}" data-id="${esc(e.id)}" data-type="ActiveEffect" data-tooltip="Drag onto the target's token to apply" aria-label="${esc(e.name)}">${fa("person-rays")} ${esc(e.name)}</a>`).join("");
  return `<div class="wc-effects"><span class="wc-fxhead">Effects: drag onto the target</span><div class="wc-chips">${links}</div>${raised ? `<p class="wc-hint">Raise: check the power's text for what the raise changes (Protection, for example, puts the bonus on Toughness instead of Armor).</p>` : ""}</div>`;
}

/**
 * A Vigor or Spirit roll made against an effect (Stun, Fear) says what the result means right on the card, so it always matches the roll shown
 * (a Benny reroll gets its own line). A failure adds a GM button: Mark Stunned, or Roll Fear Table.
 */
function outcomeHTML(st, row, soak) {
  const o = st.outcome;
  if (!o || soak || !row) return { line: "", button: "" };
  const pass = !!row.hit, who = `<strong>${esc(o.name ?? st.actorName)}</strong>`;
  if (o.type === "stun") return {
    line: `<p class="wc-outcome ${pass ? "wc-ok" : "wc-bad"}">${who} ${pass ? "resisted Stun." : "failed to resist Stun."}</p>`,
    button: pass ? "" : `<button type="button" class="wc-secondary wc-gm" data-wc-stun="1">${fa("bolt")} Mark Stunned</button>`
  };
  if (o.type === "maneuver") {
    // SWADE: a Critical Failure on a maneuvering roll means the vehicle goes Out of Control.
    if (!st.crit) return { line: "", button: "" };
    return {
      line: `<p class="wc-outcome wc-bad">Critical Failure: <strong>${esc(o.name ?? "the vehicle")}</strong> goes Out of Control.</p>`,
      button: `<button type="button" class="wc-secondary" data-wc-action="ooc" data-tooltip="Mark the vehicle Out of Control and roll on the Out of Control table">${fa("car-burst")} Out of Control</button>`
    };
  }
  if (o.type === "fear") {
    // An Extra is typically Panicked; a Wild Card rolls on the Fear Table (+2 after a Critical Failure).
    const extra = o.wild === false;
    const table = `<button type="button" class="wc-secondary wc-gm" data-wc-fear="table">${fa("dice-d20")} Roll Fear Table${st.crit ? " (+2)" : ""}</button>`;
    return {
      line: `<p class="wc-outcome ${pass ? "wc-ok" : "wc-bad"}">${who} ${pass ? "passed the Fear check." : `failed the Fear check${o.mod ? ` (Fear ${sign(o.mod)})` : ""}${extra ? ". Extras are typically Panicked" : ""}.`}</p>`,
      button: pass ? "" : extra ? `<button type="button" class="wc-secondary wc-gm" data-wc-fear="panic">${fa("person-running")} Panicked</button>${table}` : table
    };
  }
  if (o.type === "test") {
    const raise = pass && row.raises > 0;
    return {
      line: `<p class="wc-outcome ${pass ? "wc-ok" : "wc-bad"}">Test against ${who}: ${pass ? (raise ? "success with a raise" : "success") : "fails"} (they resisted with ${esc(o.attrLabel ?? "their attribute")} ${o.defTotal}${!pass && st.tn === o.defTotal && row.total === o.defTotal ? "; a tie goes to the defender" : ""}).${pass ? ` Choose the effect${raise ? `; the raise adds ${creativeFor(st) ? "a Creative Combat roll" : "Shaken"}` : ""}.` : ""}</p>`,
      button: pass ? `<button type="button" class="wc-secondary" data-wc-test="distracted">${fa("eye-slash")} Distracted</button><button type="button" class="wc-secondary" data-wc-test="vulnerable">${fa("shield-halved")} Vulnerable</button>` : ""
    };
  }
  return { line: "", button: "" };
}
const creativeOn = () => { try { return game.settings.get(ID, "creativeCombat"); } catch { return true; } };
/** Is this actor in the combat being fought now (a started encounter on any scene)? */
export function inCombat(actor) {
  if (!actor) return false;
  return game.combats.some(c => c.started && c.combatants.some(x => x.actor && (x.actor.uuid === actor.uuid || x.actor.id === actor.id || x.actor.baseActor?.id === actor.id)));
}
/** Creative Combat replaces a Test raise's Shaken only for a Wild Card in combat (SWADE Adventure Toolkit). */
export function creativeFor(st) {
  if (!creativeOn()) return false;
  let actor = null;
  try { const d = fromUuidSync(st.actorUuid); actor = d?.actor ?? d; } catch { /* gone */ }
  return !!actor && SWADE.isWildCard(actor) && inCombat(actor);
}

const GANG = new Set(["Gang up", "Target gang-up defence"]);
/**
 * A Sweep is one roll shown on one card per target, but Gang Up depends on the target: put this target's own Gang Up modifiers
 * on a roll result or card state in place of whatever Gang Up it carries, and move the totals by the difference.
 */
export function withGang(r, gang) {
  const keep = mods => (mods ?? []).filter(m => !GANG.has(m.label));
  const delta = modSum(gang) - modSum((r.mods ?? []).filter(m => GANG.has(m.label)));
  return {
    ...r, mods: [...keep(r.mods), ...gang],
    shots: (r.shots ?? []).map(s => ({ ...s, total: s.total + delta })),
    ...(r.pool ? { pool: { ...r.pool, mods: [...keep(r.pool.mods), ...gang] } } : {})
  };
}
const gangOf = st => (st?.mods ?? []).filter(m => GANG.has(m.label));

/**
 * Does a total succeed on this card? Usually it must meet the TN. In a Test the defender's total is the TN, and in an opposed roll
 * the defender wins ties (SWADE: the defender must meet or exceed the attacker's total), so there the total must beat it.
 * The raise count is unchanged: it is measured from the defender's total.
 */
export function succeeds(st, total) {
  const o = st?.outcome;
  // A power that didn't activate (below its casting TN) hits nothing, even against a Parry lower than that.
  if (st?.mode === "power" && st.pp?.tn != null && total < st.pp.tn) return false;
  return o?.type === "test" && Number(o.defTotal) === Number(st.tn) ? total > st.tn : total >= st.tn;
}

/**
 * res = result of rollPool(). item = weapon or power (used for the damage button).
 * pp = { poolKey, cost, spent }: a power's point pool, so a later reroll that flips success/failure can
 * correct how many points this casting actually spent.
 */
export async function postRoll({ actor, mode, subtitle, item = null, res, tn = 4, targets = [], notes = [], soak = null, kind = null, dmgMods = [], skillLabel = "", tplUuid = null, bombard = false, object = false, outcome = null, pp = null, sweepGroup = null, powerFx = null }) {
  const st = {
    mode, actorUuid: actor.uuid, actorName: nameOf(actor), subtitle,
    itemUuid: item?.uuid ?? null, hasDamage: !!String(item?.system?.damage ?? "").trim(),
    area: templateKinds(item).length > 0, // a burst, cone or stream weapon or power (ticked boxes, else the description)
    tplUuid, bombard, object, outcome, stun: !!stunEffect(item), tn, kind, detail: res.detail, mods: res.mods, pool: res.pool, shots: res.shots, crit: res.crit, rerolls: 0,
    targets: targets.map(t => ({ uuid: t.uuid, name: t.name })), notes, soak, dmgMods, skillLabel, pp, ...(sweepGroup ? { sweepGroup } : {}),
    badges: mode === "attack" && SWADE.hasEdge(actor, "no-mercy") ? ["No Mercy"] : [], ...(powerFx ? { powerFx } : {}),
    rerollHint: SWADE.bennyRerollMods(actor).map(m => `${m.label} ${m.value > 0 ? "+" : ""}${m.value}`)
  };
  const msg = await ChatMessage.create({
    content: buildContent(st), rolls: [res.roll, ...(res.extra ?? [])],
    speaker: ChatMessage.getSpeaker({ actor }),
    flags: { [ID]: { state: st, applied: [] } }
  });
  // A power WildCard handles: its statuses go on (through the GM's client) as the card posts.
  if (msg && st.powerFx) await requestPowerApply(msg.id);
  return msg;
}

/* ---------- Benny reroll ---------- */
async function reroll(message, { free = false } = {}) {
  const st = foundry.utils.deepClone(message.flags[ID].state);
  const actor = await fromUuid(st.actorUuid);
  if (!actor?.isOwner) return false;
  if (!mayAct(message, actor)) { ui.notifications.warn("WildCard: only the player who rolled, the character's player, or the GM can reroll this."); return false; }
  if (free && !game.user.isGM && !game.settings.get(ID, "playerFreeReroll")) { ui.notifications.warn("WildCard: free rerolls are GM only at this table."); return false; }
  if (st.crit && SWADE.critRerollLocked()) { ui.notifications.warn("WildCard: a critical failure can't be rerolled."); return false; }
  if (!free && !(await SWADE.spendBenny(actor))) return false;

  // Edges that help only on a benny reroll (bennyTrait effects, Elan): on every benny reroll, never on a free one.
  const bonus = SWADE.bennyRerollMods(actor), bonusLabels = new Set(bonus.map(m => m.label));
  const extra = free ? [] : bonus;
  st.pool.mods = [...st.pool.mods.filter(m => !bonusLabels.has(m.label)), ...extra];
  const res = await rollPool(st.pool.wildCard, st.pool.die, st.pool.mods, st.pool.shots, actor);

  const sum = a => a.reduce((n, s) => n + s.total, 0);
  // A reroll that itself comes up a critical failure can't be improved further: it must be accepted, even if
  // its raw total would otherwise lose to the original under "keep the better result".
  const keepOld = !res.crit && game.settings.get(ID, "rerollKeep") === "better" && !st.crit && sum(st.shots) >= sum(res.shots);
  // A power activates on its TN (4, or what the caster chose), even when an attack power's hit is measured against Parry.
  const castOk = s => !s.crit && (s.mode !== "soak") && (s.pp?.tn != null ? (s.shots[0]?.total ?? 0) >= s.pp.tn : succeeds(s, s.shots[0]?.total ?? 0));
  const wasSuccess = castOk(st);
  st.rerolls += 1;
  st.notes = (st.notes ?? []).filter(n => !n.startsWith("Reroll"));
  if (free) st.notes.push("Free reroll");
  if (keepOld) st.notes.push(`Reroll ${st.rerolls} was no better (${sum(res.shots)}), original kept`);
  else {
    // A power: an Extra's 1 gets its d6 check again, and a failed shorted roll is a Critical Failure again.
    if (st.mode === "power") {
      st.notes = st.notes.filter(n => !n.startsWith("The Extra's trait die"));
      const x = await extraCritCheck(res);
      if (x) st.notes.push(x);
      if (st.pp?.short) {
        st.pp.shortCrit = !res.crit && (res.shots[0]?.total ?? 0) < (st.pp.tn ?? st.tn);
        if (st.pp.shortCrit) res.crit = true;
      }
    }
    st.shots = res.shots; st.crit = res.crit; st.mods = res.mods; st.detail = res.detail;
    st.notes.push(res.crit ? `Reroll ${st.rerolls}: critical failure, must be accepted` : `Reroll ${st.rerolls} kept`);
  }
  if (extra.length && !keepOld) st.notes.push(`${extra.map(m => `${m.label} ${m.value > 0 ? "+" : ""}${m.value}`).join(", ")} added for the Benny reroll`);

  // Power points: a success/failure flip on the reroll changes what this casting actually costs (full cost on
  // a success, 1 point on a failure). Adjust the pool for the difference from what was already spent.
  if (!keepOld && st.pp && st.mode === "power") {
    const nowSuccess = castOk(st);
    if (nowSuccess !== wasSuccess) {
      const cost = Number(st.pp.cost) || 0;
      const newSpend = nowSuccess ? cost : Math.min(1, cost ? 1 : 0);
      const delta = newSpend - (Number(st.pp.spent) || 0);
      if (delta && st.pp.poolKey) {
        const path = `system.powerPoints.${st.pp.poolKey}.value`;
        const before = Number(foundry.utils.getProperty(actor, path)) || 0;
        const after = Math.max(0, before - delta);
        await actor.update({ [path]: after });
        st.pp.spent = newSpend;
        st.notes.push(delta > 0
          ? `Power points ${before} to ${after} (now a success: the rest of the cost is spent)`
          : `Power points ${before} to ${after} (now a failure: the extra points are refunded)`);
      }
    }
  }

  // Post the result as a NEW card (editing the old one in place wasn't showing up for some setups).
  // The new card carries the full state, so it can be rerolled again and still gets damage/soak buttons.
  // A Sweep is one roll shown on one card per foe: the reroll replaces every card of that roll, each keeping its own foe and Parry.
  const fresh = { shots: st.shots, crit: st.crit, mods: st.mods, detail: st.detail, notes: st.notes, rerolls: st.rerolls, pool: st.pool };
  const sibs = st.sweepGroup ? game.messages.filter(m => m.id !== message.id && m.flags?.[ID]?.state?.sweepGroup === st.sweepGroup && !m.flags[ID].superseded) : [];
  const all = [[message, st], ...sibs.map(m => [m, { ...foundry.utils.deepClone(m.flags[ID].state), ...foundry.utils.deepClone(fresh) }])];
  // Each Sweep card keeps its own target's Gang Up (the roll carries the clicked card's).
  if (st.sweepGroup) for (const pair of all) pair[1] = withGang(pair[1], gangOf(pair[0].flags[ID].state));
  for (const [m, s] of all) {
    // A power card's statuses follow the reroll: the new card takes the old card's effects off, then puts on its own result.
    if (s.powerFx) s.powerFx = { ...s.powerFx, from: m.id };
    const made = await ChatMessage.create({
      content: buildContent(s), rolls: [res.roll, ...(res.extra ?? [])],
      speaker: ChatMessage.getSpeaker({ actor }),
      flags: { [ID]: { state: s, applied: [] } }
    });
    await supersede(m);
    if (made && s.powerFx) await requestPowerApply(made.id);
  }
  return true;
}

/* ---------- Icons (inline SVG, so they never depend on a font) ---------- */
// Icons are Font Awesome, which Foundry already loads (inline <svg> gets stripped from chat messages).


/** The damage this target takes: its own roll when the card rolled separately for each token, else the card's one roll. */
const dmgFor = (f, uuid) => { const t = f.dmg?.targets?.find(x => x.uuid === uuid); const base = t?.rolled != null ? t.rolled + modSum(f.dmg.adj) : f.total; return Math.max(0, base - (Number(t?.cover) || 0) - (Number(t?.reduce) || 0) - (t?.prone ? 4 : 0)); };

/** GM: apply this damage to every target that has not been applied or soaked yet. One at a time, so nothing races. */
async function applyAll(message) {
  if (!game.user.isGM) return;
  const f = message.flags[ID];
  for (const t of f.dmg.targets) {
    const m = game.messages.get(message.id);
    const done = m?.getFlag(ID, "applied") ?? [], soaking = m?.getFlag(ID, "soaking") ?? [];
    if (done.includes(t.uuid) || soaking.includes(t.uuid)) continue;
    const actor = actorOf(t.uuid);
    if (!actor) continue;
    const r = SWADE.resolveDamage(actor, dmgFor(f, t.uuid), f.ap, 0, !!f.dmg?.heavy);
    if (r.kind === "none" && !r.ooc && !r.clearShaken) continue;
    await executeApply({ messageId: message.id, targetUuid: t.uuid, damage: dmgFor(f, t.uuid), ap: f.ap, heavy: !!f.dmg?.heavy });
  }
  await offerClearTemplate(message.id);
}

/**
 * After area damage has been applied, offer to remove the template it was aimed with. Asked once per card, on the GM's screen.
 */
export async function offerClearTemplate(messageId) {
  try {
    if (!game.user.isGM || !game.settings.get(ID, "areaClear")) return;
    const msg = game.messages.get(messageId);
    const f = msg?.flags?.[ID];
    if (!f?.tplUuid || f.tplAsked) return;
    const done = f.applied ?? [], soaking = f.soaking ?? [];
    const targets = f.dmg?.targets ?? [];
    // Still waiting on: targets not applied yet that are soaking, or that the damage would actually affect. Targets it does nothing to don't count.
    const waiting = targets.filter(t => {
      if (done.includes(t.uuid)) return false;
      if (soaking.includes(t.uuid)) return true;
      const actor = actorOf(t.uuid);
      if (!actor) return false;
      const r = SWADE.resolveDamage(actor, dmgFor(f, t.uuid), f.ap, 0, !!f.dmg?.heavy);
      return !(r.kind === "none" && !r.ooc && !r.clearShaken);
    });
    if (waiting.length) return;
    await msg.setFlag(ID, "tplAsked", true);
    const tpl = await fromUuid(f.tplUuid);
    if (!tpl) return;
    const yes = await foundry.applications.api.DialogV2.confirm({
      window: { title: "Clear the template?" }, classes: ["wildcard"], rejectClose: false,
      content: `<div class="wc-dialog"><p class="wc-hint wc-wide">The area damage is resolved. Remove the template from the map?</p></div>`,
      yes: { label: "Remove template", default: true }, no: { label: "Keep it" }
    });
    if (yes) await tpl.delete();
  } catch (e) { console.warn("WildCard | clearing the template failed", e); }
}

/* ---------- GM adjustments ---------- */
const adjustField = (label, name, value, extra = "") => `<label>${label}<input type="number" name="${name}" value="${value}" step="1" ${extra}></label>`;

async function gmAdjust(message) {
  if (!game.user.isGM) return;
  const f = message.flags[ID];
  if (f.kind === "damage") {
    const d = foundry.utils.deepClone(f.dmg);
    const content = `<div class="wc-dialog">
      <p class="wc-hint wc-wide">Rolled ${d.rolled}. Add or subtract damage with a short reason.</p>
      <label class="wc-wide">Reason <input type="text" name="label" value="GM adjustment"></label>
      ${adjustField("Damage change (+/-)", "value", 0)}</div>`;
    const r = await foundry.applications.api.DialogV2.wait({
      window: { title: "Adjust damage" }, classes: ["wildcard"], content, rejectClose: false,
      buttons: [{ action: "ok", label: "Apply", default: true, callback: (ev, b) => ({ label: b.form.elements.label.value || "GM adjustment", value: Number(b.form.elements.value.value) || 0 }) }]
    });
    if (!r || !r.value) return;
    d.adj = [...(d.adj ?? []), r];
    const total = d.rolled + modSum(d.adj);
    return message.update({ content: buildDamageContent(d), [`flags.${ID}.dmg`]: d, [`flags.${ID}.total`]: total });
  }

  const st = foundry.utils.deepClone(f.state);
  const soak = st.mode === "soak";
  const list = st.mods.map((m, i) => `<label class="wc-check"><input type="checkbox" name="keep${i}" checked> ${esc(m.label)} <b>${sign(m.value)}</b></label>`).join("");
  const content = `<div class="wc-dialog">
    ${soak ? "" : adjustField("Target number", "tn", st.tn, 'min="2"')}
    <div class="wc-wide"><strong>Modifiers</strong> (untick to remove)${list || '<p class="wc-hint">None.</p>'}</div>
    <label class="wc-wide">Add: reason <input type="text" name="nlabel" value="GM adjustment"></label>
    ${adjustField("Add: value (+/-)", "nvalue", 0)}</div>`;
  const r = await foundry.applications.api.DialogV2.wait({
    window: { title: `Adjust roll: ${st.subtitle}` }, classes: ["wildcard"], content, rejectClose: false,
    buttons: [{
      action: "ok", label: "Apply", default: true,
      callback: (ev, b) => {
        const e = b.form.elements;
        return { tn: soak ? st.tn : (Number(e.tn.value) || st.tn), keep: st.mods.map((m, i) => e[`keep${i}`].checked), nlabel: e.nlabel.value || "GM adjustment", nvalue: Number(e.nvalue.value) || 0 };
      }
    }]
  });
  if (!r) return;

  const kept = st.mods.filter((m, i) => r.keep[i]);
  if (r.nvalue) kept.push({ label: r.nlabel, value: r.nvalue });
  st.mods = kept;
  // Keep the saved pool in step so a later benny reroll uses the corrected modifiers (dice modifiers roll again).
  st.pool.mods = kept.map(m => ({ label: m.label, value: m.dice ?? m.value }));
  st.tn = r.tn;
  const msum = modSum(kept);
  st.shots = st.shots.map(s => ({ ...s, total: (s.base ?? s.total) + msum }));
  st.notes = [...(st.notes ?? []).filter(n => !n.startsWith("GM adjusted")), "GM adjusted this roll"];
  return message.update({ content: buildContent(st), [`flags.${ID}.state`]: st });
}

/* ---------- Soak ---------- */
async function soakRoll(message, targetUuid) {
  const f = message.flags[ID];
  const actor = await actorFromUuid(targetUuid);
  if (!actor) return false;
  if (!actor.isOwner) { ui.notifications.warn("WildCard: only the owner of that character, or the GM, can roll a soak."); return false; }
  if (!SWADE.isWildCard(actor)) { ui.notifications.warn(`${nameOf(actor)} is an Extra and can't soak.`); return false; }
  if (!(await SWADE.spendBenny(actor))) return false;

  const mods = [...SWADE.traitMods(actor, { attr: "vigor" }), ...SWADE.soakMods(actor)];
  const res = await rollPool(true, SWADE.attributeDie(actor, "vigor"), mods, 1, actor);
  await postRoll({
    actor, mode: "soak", subtitle: `Soak vs ${dmgFor(f, targetUuid)} damage`, res, tn: 4,
    soak: { damage: dmgFor(f, targetUuid), ap: f.ap, targetUuid, heavy: !!f.dmg?.heavy, damageMessageId: message.id }
  });
  requestMark({ messageId: message.id, targetUuid, list: "soaking" });
  return true;
}

/* ---------- GM-authoritative actions (players ask, the GM client does it) ---------- */
export function toGM(payload, run) {
  if (game.user.isGM) return run(payload);
  if (!game.users.activeGM) return ui.notifications.warn("WildCard: a GM must be online for that.");
  game.socket.emit(SOCKET, payload);
}
/**
 * Used buttons on an attack card: Roll damage, Area damage and Stun targets grey out once used, so a hit isn't
 * damaged twice by a second click (or a click after a reload). The card keeps `flags.wildcard.used`, keyed "damage:0",
 * "area:1", "stun:0" (action and shot): the damage card it made, or true for Stun targets (its Vigor rolls are several cards).
 * Deleting that damage card brings the button back (a misclick, or a card rolled for the wrong targets); a GM Retarget
 * clears them all. A user who can't edit the card (a player on a GM-posted card) asks the GM: socket type "used".
 */
const usedKey = (action, shot) => `${action}:${Number(shot) || 0}`;
const isUsed = (f, key) => { const v = f?.used?.[key]; return v === true || (typeof v === "string" && game.messages.has(v)); };
async function markUsed(message, key, value) {
  try {
    if (message.isOwner) return await message.update({ [`flags.${ID}.used.${key}`]: value });
    if (game.users.activeGM) game.socket.emit(SOCKET, { type: "used", messageId: message.id, key, value });
  } catch (e) { console.warn("WildCard | couldn't mark the button as used", e); }
}
function executeUsed({ messageId, key, value }) {
  const msg = game.messages.get(messageId);
  if (msg?.flags?.[ID]?.state) return msg.update({ [`flags.${ID}.used.${key}`]: value });
}
const USED_TEXT = { damage: ["Damage rolled", "Damage rolled: see the damage card below. Delete that card to roll again."],
  area: ["Area damage rolled", "Area damage rolled: see the damage card below. Delete that card to roll again."],
  stun: ["Vigor rolled", "The targets have rolled Vigor already."] };
function usedButton(btn, action) {
  const [text, tip] = USED_TEXT[action];
  btn.disabled = true;
  btn.dataset.tooltip = tip;
  btn.setAttribute("aria-label", text);
  if (!btn.classList.contains("wc-mini")) btn.textContent = text;
}

export const requestApply = payload => toGM({ type: "apply", ...payload }, executeApply);
export const requestMark = payload => toGM({ type: "mark", ...payload }, executeMark);

async function executeMark({ messageId, targetUuid, list }) {
  const msg = game.messages.get(messageId);
  if (!msg) return;
  const cur = msg.getFlag(ID, list) ?? [];
  if (!cur.includes(targetUuid)) await msg.setFlag(ID, list, [...cur, targetUuid]);
}

/**
 * Incapacitation, the way SWADE does it. Extras are simply out of the fight. A Wild Card rolls Vigor:
 * critical failure = dies, failure = permanent injury and Bleeding Out, success = temporary injury, raise = short-term injury.
 * Returns a line for the chat note.
 */
async function incapacitate(actor) {
  if (!SWADE.isWildCard(actor)) {
    for (const t of actor.getActiveTokens()) { try { if (t.combatant) await t.combatant.update({ defeated: true }); } catch { /* not in combat */ } }
    return "Extra: out of the fight.";
  }
  const ignore = game.settings.get("swade", "heroesNeverDie") || actor.getFlag("swade", "ignoreBleedOut");
  const rollOnce = async () => {
    const res = await rollPool(true, SWADE.attributeDie(actor, "vigor"), SWADE.traitMods(actor, { attr: "vigor" }), 1, actor);
    const t = res.shots[0].total;
    const level = res.crit ? -1 : (t < 4 ? 0 : 1 + Math.floor((t - 4) / 4));
    await postRoll({ actor, mode: "trait", subtitle: "Incapacitation: Vigor roll", res, tn: 4, notes: ["Roll to resist the injury of being Incapacitated"] });
    return level;
  };
  let level = await rollOnce();
  while (level >= 0 && level < 2 && SWADE.benniesAvailable(actor) > 0) {
    const again = await foundry.applications.api.DialogV2.confirm({
      window: { title: `${nameOf(actor)}: Incapacitation` }, classes: ["wildcard"],
      content: `<p>${esc(nameOf(actor))} rolled ${level ? "a success" : "a failure"} on the incapacitation roll. Spend a Benny to reroll?</p>`,
      yes: { ...BENNY_REROLL }, no: { ...KEEP_RESULT }, rejectClose: false
    });
    if (!again || !(await SWADE.spendBenny(actor))) break;
    level = await rollOnce();
  }
  if (level < 0 && !ignore) {
    await SWADE.setStatus(actor, SWADE.deadId(), true);
    for (const t of actor.getActiveTokens()) { try { if (t.combatant) await t.combatant.update({ defeated: true }); } catch { /* not in combat */ } }
    return "Critical failure: dies.";
  }
  if (level < 0) level = 0;
  try {
    const table = await fromUuid(game.settings.get("swade", "injuryTable"));
    if (table) { const drawn = await table.draw(); await applyInjury(actor, drawn?.results ?? [], level === 0 ? "permanent" : level === 1 ? "temporary" : "short"); }
    else ui.notifications.warn("WildCard: no Injury Table is set in the SWADE settings.");
  } catch (e) { console.warn("WildCard | injury table failed", e); }
  if (level === 0 && !ignore) {
    await SWADE.setStatus(actor, "bleeding-out", true);
    return "Failure: permanent injury and Bleeding Out.";
  }
  if (level === 0) return "Failure: permanent injury.";
  return level === 1 ? "Success: temporary injury." : "Raise: short-term injury.";
}

// Applies in progress on the GM's client, by "messageId|targetUuid": two clicks arriving together can't both pass the "applied" check.
const applying = new Set();
async function executeApply(data) {
  const keys = [`${data.messageId}|${data.targetUuid}`, data.soakFrom ? `${data.soakFrom}|${data.targetUuid}` : null].filter(Boolean);
  if (keys.some(k => applying.has(k))) return;
  keys.forEach(k => applying.add(k));
  try { await applyNow(data); } finally { keys.forEach(k => applying.delete(k)); }
}

async function applyNow({ messageId, targetUuid, damage, ap, soaked = 0, heavy = false, soakFrom = null }) {
  const msg = game.messages.get(messageId);
  const done = msg?.getFlag(ID, "applied") ?? [];
  if (done.includes(targetUuid)) return;
  if (msg?.getFlag(ID, "superseded") && msg.flags[ID].state?.mode === "soak") return;
  // A soak result is applied once per damage card: a rerolled soak card (or a second click) can't wound the target again.
  // If the damage card was applied WITHOUT a soak first (Apply clicked before the soak was rolled), the soak replaces it:
  // that application is undone (wounds, statuses, its Injury) and the soaked result goes on instead.
  if (soakFrom && (game.messages.get(soakFrom)?.getFlag(ID, "applied") ?? []).includes(targetUuid)) {
    const prior = priorApply(soakFrom, targetUuid);
    if (!prior || prior.flags[ID].undo.soakFrom) return;
    if (!(await restoreApplied(prior))) return;
    await ChatMessage.create({
      content: `<div class="wc-card wc-note"><strong>${esc(prior.flags[ID].undo.name ?? "Target")}</strong><span class="wc-sub">The damage was applied before the soak roll. That damage is undone and the soaked result is applied instead.</span></div>`,
      speaker: { alias: "WildCard" }
    });
  }
  const actor = await actorFromUuid(targetUuid);
  if (!actor) return;
  if (msg) await msg.setFlag(ID, "applied", [...done, targetUuid]);
  // Remember how the target looked, so the GM can undo this with one click.
  const before = { wounds: actor.system?.wounds?.value ?? 0, statuses: [...(actor.statuses ?? [])], effects: actor.effects.map(e => e.id), vehicle: SWADE.isVehicle(actor) ? foundry.utils.deepClone(actor.system?.status ?? {}) : null };
  const r = await SWADE.applyDamage(actor, damage, ap, soaked, heavy);
  let extra = "";
  if (SWADE.isVehicle(actor) && r.wounds > 0) {
    try {
      const id = game.settings.get(ID, "critTable");
      if (id) {
        const table = await fromUuid(id);
        if (table) { const drawn = await table.draw(); await applyVehicleCrit(actor, drawn?.results ?? [], { damage, ap, heavy, name: msg?.flags?.[ID]?.dmg?.name }); }
      }
    } catch (e) { console.warn("WildCard | Critical Hits table failed", e); }
  }
  // Statuses the Out of Control table puts on the people aboard: kept with the undo record, so Undo takes them off too.
  const crew = [];
  if (r.ooc && SWADE.isVehicle(actor)) { try { extra = await outOfControl(actor, crew); } catch (e) { console.error("WildCard | Out of Control failed", e); } }
  // Gritty Damage (SWADE setting): a Wild Card that takes wounds rolls on the Injury Table.
  if (r.kind === "wounds" && r.wounds > 0 && !r.doubleShaken && !SWADE.isVehicle(actor) && SWADE.isWildCard(actor)
    && game.settings.get("swade", "grittyDamage")) {
    try {
      const table = await fromUuid(game.settings.get("swade", "injuryTable"));
      if (table) { const drawn = await table.draw(); await applyInjury(actor, drawn?.results ?? [], "gritty"); }
      else ui.notifications.warn("WildCard: Gritty Damage is on, but no Injury Table is set in the SWADE settings.");
    } catch (e) { console.warn("WildCard | Gritty Damage injury roll failed", e); }
  }
  if (r.kind === "incap" && !SWADE.isVehicle(actor)) { try { extra = await incapacitate(actor); } catch (e) { console.error("WildCard | incapacitation failed", e); } }
  await ChatMessage.create({
    content: `<div class="wc-card wc-note"><strong>${esc(nameOf(actor))}</strong><span class="wc-sub">${esc(r.label)}${extra ? ` ${esc(extra)}` : ""}</span>
      <div class="wc-actions"><button type="button" class="wc-secondary wc-gm" data-wc-action="undo" data-tooltip="Undo this damage (GM only): wounds, conditions and any Injury it caused. Vehicle Critical Hits already drawn are not undone." aria-label="Undo damage">${fa("rotate-left")} Undo</button></div></div>`,
    speaker: { alias: "WildCard" },
    flags: { [ID]: { undo: { actorUuid: actor.uuid, name: nameOf(actor), messageId, soakFrom, targetUuid, before, after: [...(actor.statuses ?? [])], crew } } }
  });
  // A soaked target is finished on the soak card. Mark it on the damage card too, so the template check sees it as done.
  if (soakFrom) {
    try {
      const dm = game.messages.get(soakFrom);
      const was = dm?.getFlag(ID, "applied") ?? [];
      if (dm && !was.includes(targetUuid)) await dm.setFlag(ID, "applied", [...was, targetUuid]);
    } catch (e) { console.warn("WildCard | could not mark the damage card", e); }
    await offerClearTemplate(soakFrom);
  }
  await offerClearTemplate(messageId);
}

/** The "applied" note (with an undo record) for a target from one damage card, if it hasn't been undone. */
function priorApply(damageMessageId, targetUuid) {
  return game.messages.contents.findLast(m => {
    const u = m.flags?.[ID]?.undo;
    return u && !m.flags[ID].undone && u.targetUuid === targetUuid && (u.messageId === damageMessageId || u.soakFrom === damageMessageId);
  }) ?? null;
}

/**
 * Put the target back the way it was before an application (GM client only): wounds, vehicle status, statuses, and Active Effects
 * the application added (an Injury from the incapacitation roll). Clears the "applied" marks and marks the note undone.
 * Returns true when done.
 */
async function restoreApplied(message) {
  const u = message.flags?.[ID]?.undo;
  if (!u || message.flags[ID].undone) return false;
  const actor = await actorFromUuid(u.actorUuid);
  if (!actor) { ui.notifications.warn("WildCard: that character is gone."); return false; }
  const upd = { "system.wounds.value": u.before.wounds };
  if (u.before.vehicle) for (const [k, v] of Object.entries(u.before.vehicle)) upd[`system.status.${k}`] = v;
  await actor.update(upd);
  const now = new Set(actor.statuses ?? []), was = new Set(u.before.statuses);
  for (const id of now) if (!was.has(id)) { try { await actor.toggleStatusEffect(id, { active: false }); } catch { /* not a status we can toggle */ } }
  for (const id of was) if (!now.has(id)) { try { await actor.toggleStatusEffect(id, { active: true }); } catch { /* skip */ } }
  // A vehicle: the statuses its Out of Control result put on the people aboard.
  for (const m of u.crew ?? []) {
    try { const a = await actorFromUuid(m.uuid); if (a?.statuses?.has(m.status)) await a.toggleStatusEffect(m.status, { active: false }); }
    catch (e) { console.warn("WildCard | couldn't clear a crew status", m, e); }
  }
  // Injuries added by this application. Notes from earlier versions didn't record effects, so they leave effects alone.
  if (Array.isArray(u.before.effects)) {
    const had = new Set(u.before.effects);
    const added = actor.effects.filter(e => !had.has(e.id) && /^Injury:/.test(e.name ?? "")).map(e => e.id);
    if (added.length) { try { await actor.deleteEmbeddedDocuments("ActiveEffect", added); } catch (e) { console.warn("WildCard | couldn't remove the injury", e); } }
  }
  const src = u.messageId ? game.messages.get(u.messageId) : null;
  if (src) { try { await src.setFlag(ID, "applied", (src.getFlag(ID, "applied") ?? []).filter(x => x !== u.targetUuid)); } catch { /* harmless */ } }
  const dmg = u.soakFrom ? game.messages.get(u.soakFrom) : null;
  if (dmg) { try { await dmg.setFlag(ID, "applied", (dmg.getFlag(ID, "applied") ?? []).filter(x => x !== u.targetUuid)); } catch { /* harmless */ } }
  await message.setFlag(ID, "undone", true);
  return true;
}

/** GM: put the target back the way it was before the damage was applied. */
async function undoApply(message) {
  if (!game.user.isGM) return;
  if (!(await restoreApplied(message))) return;
  const actor = await actorFromUuid(message.flags[ID].undo.actorUuid);
  await ChatMessage.create({
    content: `<div class="wc-card wc-note"><strong>${esc(actor?.name ?? "Target")}</strong><span class="wc-sub">Damage undone: wounds and conditions restored.</span></div>`,
    speaker: { alias: "WildCard" }
  });
}

/** GM client: a Maneuver Check came up a Critical Failure, so its vehicle goes Out of Control (marked, and the table drawn). */
async function executeManeuverOoc({ messageId }) {
  if (!game.user.isGM) return;
  const msg = game.messages.get(messageId);
  const f = msg?.flags?.[ID], st = f?.state, o = st?.outcome;
  if (o?.type !== "maneuver" || !st.crit || f.oocDone || f.superseded) return;
  const vehicle = await actorFromUuid(o.vehicleUuid);
  if (!vehicle || !SWADE.isVehicle(vehicle)) return ui.notifications.warn("WildCard: that vehicle is gone.");
  await msg.setFlag(ID, "oocDone", true);
  const line = await goOutOfControl(vehicle);
  await ChatMessage.create({ speaker: { alias: "WildCard" }, content: `<div class="wc-card wc-note"><strong>${esc(nameOf(vehicle))}</strong><span class="wc-sub">${esc(line)}</span></div>` });
}

/** Point an attack card at whatever the user has targeted now (melee uses the new target's Parry). */
async function retarget(message) {
  const st = foundry.utils.deepClone(message.flags[ID].state);
  const ts = [...game.user.targets];
  if (!ts.length) { ui.notifications.warn("WildCard: target a token first (T key or the target button on the token)."); return false; }
  st.targets = ts.map(t => ({ uuid: t.document.uuid, name: t.name }));
  const melee = st.kind === "melee" && ts[0].actor;
  if (melee) st.tn = SWADE.parry(ts[0].actor);
  st.notes = [...(st.notes ?? []).filter(n => !n.startsWith("Retargeted")), `Retargeted to ${ts.map(t => t.name).join(", ")}${melee ? `, TN ${st.tn}` : ". Range and cover were not recalculated"}`];
  // New targets: Roll damage, Area damage and Stun targets can be used again.
  const reopen = Object.fromEntries(Object.keys(message.flags[ID].used ?? {}).map(k => [`flags.${ID}.used.${k}`, null]));
  await message.update({ content: buildContent(st), [`flags.${ID}.state`]: st, ...reopen });
  return true;
}

/** A reroll button on a card that has been rerolled already: keep the small icon, grey it out, explain in the tooltip. */
function spent(btn) {
  btn.disabled = true;
  btn.dataset.tooltip = "Already rerolled: use the newer card below";
  btn.setAttribute("aria-label", "Already rerolled");
}

/**
 * Who may use a roll card's buttons (damage, area, stun, Test effects): the GM, the player who posted the card, or the player
 * whose assigned character it is. Owning the character is not enough, because a character can be shared (default ownership
 * Owner), which would let every player click.
 */
export function mayAct(message, actor) {
  if (game.user.isGM) return true;
  if (!actor?.isOwner) return false;
  const mine = game.user.character;
  return message.isAuthor || (!!mine && (mine.id === actor.id || mine.id === actor.baseActor?.id));
}

/** The GM's check on a socket request about a roll card: the same rule as mayAct, for the user who sent it. */
function cardActAllowed(messageId, senderId) {
  const user = game.users.get(senderId);
  if (!user) return false;
  if (user.isGM) return true;
  const msg = game.messages.get(messageId);
  const actor = msg?.flags?.[ID]?.state ? actorOf(msg.flags[ID].state.actorUuid) : null;
  if (!actor?.testUserPermission(user, "OWNER")) return false;
  const mine = user.character;
  return msg.author?.id === user.id || (!!mine && (mine.id === actor.id || mine.id === actor.baseActor?.id));
}

/** A table draw's dice as WildCard detail lines: "2d6  6 + 5 = 11" (the same "+" as every other card; Aces carry their own mark). */
function tableDiceHTML(roll) {
  const lines = roll.dice.map(d => {
    const vals = (d.results ?? []).filter(r => r.active !== false).map(r => aceNum(r.result, r.exploded));
    const name = d.expression ?? `${d.number}d${d.faces}`;
    return `<div class="wc-dline wc-on"><span class="wc-dname">${esc(name)}</span><span>${vals.join(" + ")}${vals.length > 1 ? ` = ${d.total}` : ""}</span></div>`;
  });
  if (roll.terms.length > 1) lines.push(`<div class="wc-dline wc-on"><span class="wc-dname">Total</span><span>${esc(roll.formula)} = <strong>${roll.total}</strong></span></div>`);
  return lines.length ? `<details class="wc-detail"><summary>Dice</summary>${lines.join("")}</details>` : "";
}

/* ---------- Hooks ---------- */
export function registerCardHooks() {
  registerPowerHooks();
  // Roll-table draws (Fear, Injury, Critical Hits, any table) and plain dice rolls (the Dice Tray, /roll, SWADE's own roll
  // messages) wear the WildCard card frame, so they match the active theme. Done at render time, so old messages get it too.
  Hooks.on("renderChatMessageHTML", (message, html) => {
    for (const el of html.querySelectorAll(".table-draw")) {
      el.classList.add("wc-card", "wc-note", "wc-tablecard");
      // The dice behind Roll Result, as a "Dice" section like the other WildCard cards. Foundry's own breakdown (and the
      // formula row above Roll Result) is hidden in CSS: it's base-system art, and SWADE's template couldn't open it anyway.
      const roll = message.rolls?.[0], anchor = el.querySelector(".swade-roll") ?? el.querySelector(".dice-roll");
      if (roll && anchor && !el.querySelector(".wc-detail")) anchor.insertAdjacentHTML("afterend", tableDiceHTML(roll));
    }
    // Item Piles (pick-up, drop and trade notices).
    for (const el of html.querySelectorAll(".item-piles-chat-card")) el.classList.add("wc-card", "wc-note", "wc-ipcard");
    for (const el of html.querySelectorAll(".message-content > .swade-roll-message, .message-content > .dice-roll")) {
      if (!el.closest(".wc-card")) el.classList.add("wc-card", "wc-note", "wc-rollcard");
    }
    // SWADE's reroll buttons (GM Benny, Benny, Free) as small icon buttons like WildCard's own: the table's Benny art,
    // with a GM badge for the GM's Benny, and the rotate arrow for Free. Only what's inside each button changes, so SWADE's
    // classes, data and click handling stay as they are. The words move to the tooltip and the screen-reader label.
    for (const b of html.querySelectorAll(".wc-rollcard footer.roll-interaction button:is(.benny-reroll, .free-reroll)")) {
      const free = b.classList.contains("free-reroll"), gm = !free && b.dataset.gmBenny === "true";
      const label = free ? "Free reroll (no Benny spent)" : gm ? "GM Benny: reroll, spending one of the GM's Bennies" : "Benny: reroll, spending one of your Bennies";
      b.innerHTML = free ? ICON.arrow : gm ? BENNY_GM_I : BENNY_I;
      b.dataset.tooltip = label;
      b.setAttribute("aria-label", label);
      b.classList.add("wc-iconbtn");
    }
  });
  Hooks.on("renderChatMessageHTML", (message, html) => {
    if (!message.flags?.[ID]?.stunNote && message.flags?.[ID]?.state?.outcome?.type !== "stun") return;
    for (const btn of html.querySelectorAll("[data-wc-stun]")) {
      if (!game.user.isGM) { btn.remove(); continue; }
      if (message.flags[ID].superseded && !message.flags[ID].stunApplied) { btn.disabled = true; btn.textContent = "Rerolled below"; continue; }
      if (message.flags[ID].stunApplied) { btn.disabled = true; btn.textContent = "Stunned"; continue; }
      btn.addEventListener("click", async ev => {
        ev.preventDefault(); btn.disabled = true;
        try { await markStunned(message); } catch (e) { console.error("WildCard | marking Stunned failed", e); btn.disabled = false; }
      });
    }
  });
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const f = message.flags?.[ID];
    if (!f) return;
    const st = f.state;
    const attacker = st ? actorOf(st.actorUuid) : (f.dmg?.src ? actorOf(f.dmg.src.actorUuid) : null);
    const canAct = mayAct(message, attacker);

    // Cards posted by earlier versions have the Benny as an <img> with the art of the day: swap in the shared Benny icon,
    // which always shows the table's current art.
    for (const img of html.querySelectorAll("img.wc-benny")) img.outerHTML = BENNY_I;

    for (const btn of html.querySelectorAll("[data-wc-action]")) {
      const action = btn.dataset.wcAction;
      let target = btn.dataset.wcTarget;
      const pickSelected = target === "selected";

      if (action === "undo") {
        if (!game.user.isGM || !game.settings.get(ID, "damageUndo")) { btn.remove(); continue; }
        if (f.undone) { btn.disabled = true; btn.textContent = "Undone"; continue; }
        btn.addEventListener("click", ev => { ev.preventDefault(); btn.disabled = true; undoApply(message).catch(e => { console.error("WildCard | undo failed", e); btn.disabled = false; }); });
        continue;
      }
      if (action === "apply-all") {
        if (!game.user.isGM || f.superseded) { btn.remove(); continue; }
        btn.addEventListener("click", ev => { ev.preventDefault(); applyAll(message).catch(e => console.error("WildCard | apply all failed", e)); });
        continue;
      }
      if (action === "area") {
        if (!canAct || f.superseded || !game.settings.get(ID, "areaDamage")) { btn.remove(); continue; }
        // On an attack card it's used once; on a damage card it re-aims that card, which can be done again.
        const key = f.kind === "damage" ? null : usedKey("area", btn.dataset.wcShot);
        if (key && isUsed(f, key)) { usedButton(btn, "area"); continue; }
        btn.addEventListener("click", ev => {
          ev.preventDefault();
          areaDamage(message, Number(btn.dataset.wcShot) || 0)
            .then(created => { if (key && created?.id) return markUsed(message, key, created.id); })
            .catch(e => console.error("WildCard | area damage failed", e));
        });
        continue;
      }
      if (action === "stun") {
        if (!canAct || f.superseded || !game.settings.get(ID, "areaDamage")) { btn.remove(); continue; }
        const key = usedKey("stun", btn.dataset.wcShot);
        if (isUsed(f, key)) { usedButton(btn, "stun"); continue; }
        btn.addEventListener("click", ev => {
          ev.preventDefault();
          stunTargets(message, Number(btn.dataset.wcShot) || 0)
            .then(sent => { if (sent) return markUsed(message, key, true); })
            .catch(e => console.error("WildCard | stun failed", e));
        });
        continue;
      }
      if (action === "deviate") {
        if (!canAct || f.superseded) { btn.remove(); continue; }
        btn.addEventListener("click", ev => { ev.preventDefault(); btn.disabled = true; Promise.resolve(toGM({ type: "deviate", messageId: message.id }, executeDeviate)).catch(e => { console.error("WildCard | deviation failed", e); btn.disabled = false; }); });
        continue;
      }
      if (action === "ooc") {
        if (!canAct || (f.superseded && !f.oocDone)) { btn.remove(); continue; }
        if (f.oocDone) { btn.disabled = true; btn.lastChild.textContent = " Out of Control rolled"; continue; }
        btn.addEventListener("click", ev => { ev.preventDefault(); btn.disabled = true; Promise.resolve(toGM({ type: "ooc", messageId: message.id }, executeManeuverOoc)).catch(e => { console.error("WildCard | Out of Control failed", e); btn.disabled = false; }); });
        continue;
      }
      if (action === "backlash") {
        if (!canAct || (f.superseded && !f.backlash)) { btn.remove(); continue; }
        if (f.backlash) { btn.disabled = true; btn.lastChild.textContent = " Backlash applied"; continue; }
        btn.addEventListener("click", ev => { ev.preventDefault(); btn.disabled = true; Promise.resolve(toGM({ type: "backlash", messageId: message.id }, executeBacklash)).catch(e => { console.error("WildCard | Backlash failed", e); btn.disabled = false; }); });
        continue;
      }
      if (action === "gm") {
        if (!game.user.isGM) { btn.remove(); continue; }
        if (btn.classList.contains("wc-gm-corner")) btn.innerHTML = gmIcon(message.id);
        btn.addEventListener("click", ev => { ev.preventDefault(); gmAdjust(message); });
        btn.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); gmAdjust(message); } });
        continue;
      }
      if (action === "reroll" && f.superseded) { spent(btn); continue; }
      if (action === "reroll" && !canAct) { btn.remove(); continue; }
      if (action === "reroll-free") {
        // GM always; players only on their own cards, and only when the GM turned that on in the settings.
        const mine = canAct && game.settings.get(ID, "playerFreeReroll");
        if (f.superseded || !(game.user.isGM || mine)) { btn.remove(); continue; }
        btn.dataset.tooltip = game.settings.get(ID, "playerFreeReroll") ? "Free reroll (no Benny spent)" : "Free reroll (GM only, no Benny spent)";
      }
      if (action === "retarget" && !game.user.isGM) { btn.remove(); continue; }
      if (action === "reroll-dmg-free") {
        const open = game.settings.get(ID, "playerFreeReroll");
        if (f.superseded || !(game.user.isGM || (canAct && open))) { btn.remove(); continue; }
        btn.dataset.tooltip = open ? "Free reroll (no Benny spent)" : "Free reroll (GM only, no Benny spent)";
      }
      if (action === "reroll-dmg" && f.superseded) { spent(btn); continue; }
      if ((action === "damage" || action === "retarget") && f.superseded) { if (action === "retarget") { btn.remove(); } else { btn.disabled = true; btn.textContent = "Rerolled below"; } continue; }
      if (action === "reroll-dmg" && !canAct) { btn.remove(); continue; }
      if (action === "damage" && !canAct) { btn.remove(); continue; }
      if (action === "damage" && isUsed(f, usedKey("damage", btn.dataset.wcShot))) { usedButton(btn, "damage"); continue; }
      if (action === "soak" && !pickSelected) {
        const t = actorOf(target);
        if (!(game.user.isGM || t?.isOwner)) { btn.remove(); continue; }
        if (f.soaking?.includes(target)) { btn.disabled = true; btn.textContent = "Soak rolled"; continue; }
      }
      if (action === "apply-soak" && f.superseded && !f.applied?.includes(target)) { btn.disabled = true; btn.textContent = "Rerolled below"; continue; }
      // A damage card that was rerolled: Apply and Soak switch off for targets it was not applied to, so the old roll can't be used.
      if ((action === "apply" || action === "soak") && f.kind === "damage" && f.superseded && !pickSelected && !f.applied?.includes(target)) { btn.disabled = true; btn.textContent = "Rerolled below"; continue; }
      if ((action === "apply" || action === "apply-soak") && f.applied?.includes(target)) {
        btn.disabled = true; btn.textContent = "Applied"; continue;
      }
      // Players do not apply damage to enemies: the button stays visible but switched off. A player can still apply to their own character.
      if (action === "apply" && !game.user.isGM && (pickSelected || !actorOf(target)?.isOwner)) {
        btn.disabled = true; btn.dataset.tooltip = "The GM applies damage"; btn.setAttribute("aria-label", "Apply (GM only)"); continue;
      }
      if (action === "apply" && f.soaking?.includes(target)) {
        btn.disabled = true; btn.textContent = "See soak roll"; continue;
      }

      btn.addEventListener("click", async ev => {
        ev.preventDefault();
        if (pickSelected) {
          const tok = canvas.tokens?.controlled?.[0];
          if (!tok) return ui.notifications.warn("WildCard: select a token on the map first.");
          target = tok.document.uuid;
        }
        btn.disabled = !pickSelected;
        try {
          // A button comes back when its action was cancelled or refused (a closed Benny dialog, no Bennies, no target), so it can be tried again.
          const area = f.dmg?.each ? { targets: f.dmg.targets, each: true } : null;
          if (action === "reroll") { if (!(await reroll(message))) btn.disabled = false; }
          else if (action === "reroll-free") { if (!(await reroll(message, { free: true }))) btn.disabled = false; }
          else if (action === "retarget") { if (!(await retarget(message))) btn.disabled = false; }
          else if (action === "reroll-dmg-free") { if (!(await rollDamage(message, 0, { free: true, area }))) btn.disabled = false; }
          else if (action === "reroll-dmg") { if (!(await rollDamage(message, 0, { benny: true, area }))) btn.disabled = false; }
          else if (action === "damage") {
            const created = await rollDamage(message, Number(btn.dataset.wcShot) || 0);
            if (created?.id) await markUsed(message, usedKey("damage", btn.dataset.wcShot), created.id);
            else btn.disabled = false;
          }
          else if (action === "soak") { if (!(await soakRoll(message, target))) btn.disabled = false; }
          else if (action === "apply") requestApply({ messageId: message.id, targetUuid: target, damage: dmgFor(f, target), ap: f.ap, heavy: !!f.dmg?.heavy });
          else if (action === "apply-soak") {
            const n = st.crit ? 0 : soakedBy(st.shots[0].total);
            requestApply({ messageId: message.id, targetUuid: target, damage: st.soak.damage, ap: st.soak.ap, soaked: n, heavy: !!st.soak.heavy, soakFrom: st.soak.damageMessageId ?? game.messages.contents.findLast(m => m.flags?.[ID]?.kind === "damage" && m.flags[ID].soaking?.includes(target) && !m.flags[ID].applied?.includes(target))?.id ?? null });
          }
        } catch (e) { console.error("WildCard | card action failed", e); btn.disabled = false; }
      });
    }
  });

  game.socket.on(SOCKET, (raw, sender) => {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
    // Party Loot requests carry no chat message, so they have their own checks (only the player operations get through).
    if (raw?.type === "stash") {
      const d = sanitizeStashPayload(raw);
      if (!d) return console.warn("WildCard | ignored a malformed stash request", raw);
      if (typeof sender === "string" && game.users.get(sender)) d.userId = sender;
      return executeStash(d);
    }
    if (raw?.type === "drop") {
      const d = sanitizeDropPayload(raw);
      if (!d) return console.warn("WildCard | ignored a malformed loot request", raw);
      if (typeof sender === "string" && game.users.get(sender)) d.userId = sender;
      return executeDrop(d);
    }
    if (raw?.type === "shop") {
      const d = sanitizeShopPayload(raw);
      if (!d) return console.warn("WildCard | ignored a malformed shop request", raw);
      if (typeof sender === "string" && game.users.get(sender)) d.userId = sender;
      return executeShop(d);
    }
    const data = sanitizeSocketPayload(raw);
    if (!data) return console.warn("WildCard | ignored a malformed socket message", raw);
    // Foundry passes the sending user's id after the payload; when it does, it beats the id in the payload.
    if (data.type === "offer") { if (typeof sender === "string" && game.users.get(sender)) data.userId = sender; return executeOffer(data); }
    if (data.type === "apply") executeApply(data);
    else if (data.type === "mark") executeMark(data);
    else if (data.type === "deviate") executeDeviate(data);
    else if (data.type === "stun") executeStun(data);
    else if (data.type === "clearcheck") offerClearTemplate(data.messageId);
    else if (data.type === "test") { if (cardActAllowed(data.messageId, sender)) executeTest(data); else console.warn("WildCard | refused a Test choice from a user who can't act on that card", data); }
    else if (data.type === "ooc") { if (cardActAllowed(data.messageId, sender)) executeManeuverOoc(data); else console.warn("WildCard | refused an Out of Control request from a user who can't act on that card", data); }
    else if (data.type === "backlash") { if (backlashAllowed(data, sender)) executeBacklash(data); else console.warn("WildCard | refused a Backlash request from a user who can't act on that card", data); }
    else if (data.type === "supersede") game.messages.get(data.messageId)?.setFlag(ID, "superseded", true);
    else if (data.type === "used") executeUsed(data);
    else if (data.type === "power") { if (powerRequestAllowed(data, sender)) executePowerApply(data); else console.warn("WildCard | refused a power request from a user who can't act on that card", data); }
  });

  // Deleting a damage card brings back the attack card's button that made it. The active GM clears the mark, which
  // re-renders the card for everyone; without a GM the button comes back at the next render, since it checks the card exists.
  Hooks.on("deleteChatMessage", doc => {
    if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
    for (const m of game.messages) {
      const used = m.flags?.[ID]?.used;
      if (!used) continue;
      const clear = Object.entries(used).filter(([, v]) => v === doc.id).map(([k]) => [`flags.${ID}.used.${k}`, null]);
      if (clear.length) m.update(Object.fromEntries(clear)).catch(e => console.warn("WildCard | couldn't clear a used button", e));
    }
  });
}

/**
 * The GM's client acts on whatever any connected client emits on this socket, so a stale card from an older
 * module version, a race with a deleted message, or a malformed payload should never reach applyDamage/etc. with
 * the wrong shape. Validates and coerces each known message type; anything else (or missing required fields)
 * returns null and is dropped with a console warning instead of being acted on.
 */
function sanitizeSocketPayload(data) {
  if (!data || typeof data !== "object") return null;
  const str = v => (typeof v === "string" && v ? v : null);
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const messageId = str(data.messageId);
  if (!messageId) return null;
  switch (data.type) {
    case "apply": {
      const targetUuid = str(data.targetUuid);
      if (!targetUuid) return null;
      return { type: "apply", messageId, targetUuid, damage: num(data.damage), ap: num(data.ap), soaked: num(data.soaked), heavy: !!data.heavy, soakFrom: str(data.soakFrom) };
    }
    case "mark": {
      const targetUuid = str(data.targetUuid);
      if (!targetUuid || !["applied", "soaking"].includes(data.list)) return null;
      return { type: "mark", messageId, targetUuid, list: data.list };
    }
    case "deviate":
      return { type: "deviate", messageId };
    case "stun": {
      if (!Array.isArray(data.targets)) return null;
      const targets = data.targets.filter(t => t && str(t.uuid)).map(t => ({ uuid: t.uuid, name: str(t.name) ?? "" }));
      return { type: "stun", messageId, targets, penalty: num(data.penalty), itemName: str(data.itemName) ?? "Stun", tplUuid: str(data.tplUuid) };
    }
    case "clearcheck":
      return { type: "clearcheck", messageId };
    case "supersede":
      return { type: "supersede", messageId };
    case "used": {
      // "damage:0" etc. → the damage card's id (it must exist) or true.
      const key = str(data.key);
      if (!key || !/^(damage|area|stun):\d{1,2}$/.test(key)) return null;
      const value = data.value === true ? true : str(data.value);
      if (value === null || (value !== true && !game.messages.has(value))) return null;
      return { type: "used", messageId, key, value };
    }
    case "offer": {
      const userId = str(data.userId);
      if (!userId || !["accept", "decline", "cancel"].includes(data.answer)) return null;
      return { type: "offer", messageId, answer: data.answer, userId };
    }
    case "power":
      return { type: "power", messageId, op: data.op === "undo" ? "undo" : "apply" };
    case "test": {
      if (!["distracted", "vulnerable"].includes(data.choice)) return null;
      return { type: "test", messageId, choice: data.choice };
    }
    case "backlash":
      return { type: "backlash", messageId };
    case "ooc":
      return { type: "ooc", messageId };
    default:
      return null;
  }
}

/* ---------- Re-exports for other modules that import these from cards.js ---------- */
export { rollDamageDirect, postFixedDamage, aimTemplate, vehicleOccupants };
