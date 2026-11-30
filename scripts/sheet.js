import { SWADE } from "./swade.js";
import { rollSkill, rollAttribute, rollAttack, rollPower } from "./flows.js";
import { ID } from "./util.js";
import { crewInfo } from "./vehicle.js";

/**
 * Character/NPC sheets: clicking a skill, attribute, weapon or power NAME (or its roll icon)
 * opens the WildCard dialog instead of posting straight to chat.
 * Hold Shift/Ctrl/Alt while clicking to get SWADE's normal behaviour.
 */
let debug = false;
export const setClickDebug = on => { debug = !!on; return `WildCard click debug ${debug ? "ON" : "OFF"}`; };

const ITEM_TYPES = new Set(["skill", "weapon", "power"]);
// Sheet rows show names like "(x1) Wilk's 227 Pulse Pistol": ignore the quantity prefix.
const norm = s => String(s ?? "").replace(/\s+/g, " ").trim().replace(/^\(x\d+\)\s*/i, "").trim().toLowerCase();
const BAD_ACTION = /edit|delete|remove|toggle|equip|expand|collapse|sort|favorite|configure|effect|charge|reload|open|drag|tweak/i;
const GOOD_ACTION = /roll|show|chat|card|use|trait|attack|skill/i;
const CONTROLS = "input, select, textarea, button, a, i, img";

function describe(el) {
  const path = [];
  for (let n = el; n && n.nodeType === 1 && path.length < 8; n = n.parentElement) {
    const d = Object.entries(n.dataset ?? {}).map(([k, v]) => `${k}=${v}`).join(" ");
    path.push(`${n.tagName.toLowerCase()}${n.className ? "." + String(n.className).trim().split(/\s+/).join(".") : ""}${d ? " [" + d + "]" : ""}`);
  }
  return path;
}

/**
 * Did the click land on the NAME of this row?
 * 1. an element whose text is exactly the name, or
 * 2. a small element that starts with the name plus a short suffix, such as "Shooting (Agility)" or
 *    "Shooting d8". Elements holding buttons or icons (whole rows) never count, so edit/delete are safe.
 */
function isNameClick(t, holder, name) {
  // Real SWADE markup: the name is <a class="skill-name item-name"> or <a class="name item-name"> inside the row.
  const el = t.closest(".skill-name, .item-name, a.name");
  if (el && holder.contains(el) && !t.closest(".item-controls, .controls, button")) return true;
  const n = norm(name);
  if (!n) return false;
  for (let el = t; el; el = el.parentElement) {
    const txt = norm(el.textContent);
    if (txt === n) return true;
    if (el === holder) break;
    if (txt.startsWith(n) && txt.length <= n.length + 24 && !el.querySelector(CONTROLS)) return true;
  }
  return false;
}

function isRollTrigger(t, holder) {
  const c = t.closest("[data-action], .rollable, .item-img, img");
  if (!c || !holder.contains(c)) return false;
  const act = c.dataset?.action ?? "";
  if (act) return !BAD_ACTION.test(act) && GOOD_ACTION.test(act);
  return c.matches(".rollable, .item-img, img");
}

function identify(t, actor) {
  // A power or item row is a <details><summary>: a click on the summary itself (its arrow or the empty space beside the name) just opens or
  // closes the row. The summary's whole text is the item name, so without this the text match below rolled the item instead. Clicks on the name
  // link, the icon button and the control buttons are separate elements and still count.
  if (t.tagName === "SUMMARY" || t.tagName === "DETAILS") return null;
  // The edit, delete and other control buttons on a row are never a roll. Some sheets (the vehicle sheet) have icon-only controls, so the
  // whole row's text is just the item name, and without this check a click on the trash can counted as a click on the name.
  const ctl = t.closest("[data-action], .item-edit, .item-delete, .item-controls a, .controls a, .item-controls button, .controls button");
  if (ctl && !ctl.matches(".name, .item-name, .skill-name")
    && (BAD_ACTION.test(ctl.dataset.action ?? "") || ctl.matches(".item-edit, .item-delete") || (!ctl.dataset.action && ctl.closest(".item-controls, .controls")))) return null;
  const holder = t.closest("[data-item-id], [data-document-id], [data-item-uuid]");
  if (holder) {
    const id = holder.dataset.itemId ?? holder.dataset.documentId ?? holder.dataset.itemUuid?.split(".").pop();
    const item = id ? actor.items.get(id) : null;
    if (item && ITEM_TYPES.has(item.type) && (isNameClick(t, holder, item.name) || isRollTrigger(t, holder))) {
      return { kind: item.type, item };
    }
  }
  // Fallback: no item id on the row, so match the clicked text against this actor's skill, weapon and power names.
  const byName = new Map();
  for (const it of actor.items) if (ITEM_TYPES.has(it.type)) {
    const k = norm(it.name);
    byName.set(k, byName.has(k) ? null : it); // null = ambiguous name, skip
  }
  let el = t;
  for (let i = 0; el && i < 6; i++, el = el.parentElement) {
    const it = byName.get(norm(el.textContent));
    if (it) return { kind: it.type, item: it };
  }

  const holderA = t.closest("[data-attribute]");
  const key = holderA?.dataset.attribute;
  if (key && actor.system?.attributes?.[key]) {
    const cfg = CONFIG.SWADE?.attributes?.[key];
    const label = cfg?.long ? game.i18n.localize(cfg.long) : key;
    if (isNameClick(t, holderA, label) || isNameClick(t, holderA, key) || isRollTrigger(t, holderA)) return { kind: "attribute", key, label };
  }
  return null;
}

/**
 * Vehicle sheet: clicking a weapon fires it as the crew member it is assigned to on the Crew tab,
 * with the WildCard dialog and card. Other clicks on a vehicle sheet are left to SWADE.
 */
async function vehicleClick(ev, vehicle, hit) {
  if (hit?.kind !== "weapon") return;
  const weapon = hit.item;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  const crew = [];
  for (const m of vehicle.system?.crew?.members ?? []) {
    let a = null;
    try { a = fromUuidSync(m.uuid); } catch { /* unknown */ }
    a = a?.actor ?? a;
    if (!a || SWADE.isVehicle(a)) continue;
    const info = crewInfo(vehicle, a);
    if (!info) continue;
    if (info.hasList ? info.assigned.has(weapon.id) : true) crew.push({ actor: a, info });
  }
  if (!crew.length) return ui.notifications.warn(`WildCard: nobody is assigned to ${weapon.name}. Assign a crew member to it in the vehicle's Crew tab (Shift-click the weapon for SWADE's own roll).`);
  const usable = crew.filter(c => game.user.isGM || c.actor.isOwner);
  if (!usable.length) return ui.notifications.warn(`WildCard: you don't control the crew member assigned to ${weapon.name}.`);
  let pick = usable[0];
  if (usable.length > 1) {
    const { pickIndex } = await import("./roll.js");
    const i = await pickIndex(`${weapon.name}: who fires?`, usable.map(c => `${c.actor.name} (${c.info.role})`), "Crew member");
    if (i == null) return;
    pick = usable[i];
  }
  await rollAttack(pick.actor, weapon, { subtitle: `${weapon.name} on ${vehicle.name}` });
}

/* ---------- Wiring ---------- */
async function onClick(ev, app) {
  try {
    if (ev.button !== 0 || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (!game.settings.get(ID, "sheetClicks")) return;
    const actor = app.document ?? app.actor ?? app.object;
    if (!actor || actor.documentName !== "Actor") return;
    const vehicle = SWADE.isVehicle(actor);
    if (!vehicle && !actor.isOwner) return;
    const t = ev.target;
    if (!(t instanceof Element) || t.closest("input, select, textarea, [contenteditable], .wc-shoot, .wc-crewbar")) return;

    const hit = identify(t, actor);
    if (vehicle) return vehicleClick(ev, actor, hit);
    if (debug) console.log("WildCard click:", hit ? `${hit.kind} ${hit.item?.name ?? hit.key}` : "(not recognised)", describe(t));
    if (!hit) return;

    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (hit.kind === "skill") await rollSkill(actor, hit.item);
    else if (hit.kind === "weapon") await rollAttack(actor, hit.item);
    else if (hit.kind === "power") await rollPower(actor, hit.item);
    else await rollAttribute(actor, hit.key, hit.label);
  } catch (e) { console.error("WildCard | sheet click failed", e); }
}

function bind(app, el) {
  const root = el instanceof HTMLElement ? el : el?.[0];
  if (!root || root._wcBound) return;
  root._wcBound = true;
  root.addEventListener("click", ev => onClick(ev, app), true); // capture: runs before SWADE's own handler
}

export function registerSheetClicks() {
  Hooks.on("renderApplicationV2", bind);
  Hooks.on("renderActorSheet", bind);
}
