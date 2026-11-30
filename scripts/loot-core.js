import { ID } from "./util.js";

/**
 * Shared pieces for giving gear (trade.js) and, in later releases, Party Loot, map loot drops and merchants.
 * Only SWADE's physical items move (weapons, armor, shields, gear, consumables); money is `system.details.currency`.
 */

/** The one actor every loot drop and chest token is made from (flag dropBase). */
export const isDropBase = actor => !!actor?.getFlag?.(ID, "dropBase");

/** A loot-and-trading switch (the "Loot and trading" settings window). Off if the setting can't be read. */
export const lootOn = key => { try { return !!game.settings.get(ID, key); } catch { return false; } };

const PHYSICAL = ["weapon", "armor", "shield", "gear", "consumable"];
/**
 * A creature's own body, not gear: natural armor (SWADE's "Natural Armor" box), and natural attacks. SWADE has no flag
 * for a natural weapon (Bite, Claws, Horns, Slam ... are plain weapon items), so a weapon counts as natural when it has no price
 * and no weight and its name says it's a body part or an innate attack. Anything with a price or a weight is always gear, so an
 * unpriced Rifts laser rifle on an NPC still loots. Checked against the SWADE core bestiary and the Savage Rifts packs.
 */
const NATURAL_ATTACK = /\b(natural|unarmed|bites?|claws?|jaws|teeth|fangs?|horns?|horned|tusks?|antlers?|gore|kicks?|stomp|hoof|hooves|slam|bash|punch|fists?|tail|tentacles?|stings?|stinger|talons?|beak|pincers?|swipe|webbing|swallow|spit|breathe?|touch|pounce|trample|crush|eye beams?|flaming hands|hand to hand|flame strike|wind blast|frost blasts?|waterspout|discharge lightning|psi[- ]?(blade|sword|weapon)|melee attack|massive attack)\b/i;
export const isNatural = item => item?.type === "armor" ? !!item.system?.isNaturalArmor
  : item?.type === "weapon" && !Number(item.system?.price) && !Number(item.system?.weight) && NATURAL_ATTACK.test(item.name ?? "");
export const isGiveable = item => !!item && (item.isPhysicalItem ?? PHYSICAL.includes(item.type)) && PHYSICAL.includes(item.type) && !isNatural(item);
export const isPerson = actor => !!actor && ["character", "npc"].includes(actor.type);
/** How many of an item there are (1 when the item has no quantity). */
export const qtyOf = item => Number(item?.system?.quantity ?? 1) || 0;

export const money = actor => Math.max(0, Number(actor?.system?.details?.currency) || 0);
/** The world's name for money: SWADE's Currency Name setting (e.g. "Credits"), else SWADE's "Currency" label. */
export const moneyName = () => {
  try { const n = String(game.settings.get("swade", "currencyName") ?? "").trim(); if (n) return n; } catch { /* setting missing */ }
  try { return game.i18n.localize("SWADE.Currency"); } catch { return "Currency"; }
};

/** The non-GM users who own an actor. */
const playerOwners = actor => game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER"));

/**
 * Does this user act for this actor? The GM always; a player for their assigned character, or for an actor they are the only
 * player owning. Owning alone isn't enough: a character shared with every player (Boomstick in Rifts) belongs to the player it is
 * assigned to. Same idea as cards.js `mayAct`.
 */
export function actsFor(user, actor) {
  if (!user || !actor) return false;
  if (user.isGM) return true;
  const base = actor.baseActor ?? actor;
  if (user.character && (user.character.id === actor.id || user.character.id === base.id)) return true;
  const owners = playerOwners(base);
  return owners.length === 1 && owners[0].id === user.id;
}

/** The players who answer for an actor: those who act for it, else (nobody assigned) every player owner. */
export function answeringUsers(actor) {
  const acting = game.users.filter(u => !u.isGM && actsFor(u, actor));
  return acting.length ? acting : playerOwners(actor.baseActor ?? actor);
}

export const STACKABLE = ["gear", "consumable"];
/**
 * Is `a` the same kind of item as creation data `d` (to stack onto it, or to find it again for an Undo)? Same type and name, and
 * the same SWADE id when both have a real one. SWADE marks an item with no id as "none", and gives a copy created from it an id
 * made from its name, so a hand-made item and its moved copy differ only there; "none" or empty counts as no id.
 */
const swidOf = x => { const s = String(x?.system?.swid ?? "").trim(); return s === "none" ? "" : s; };
export const same = (a, d) => a.type === d.type && a.name === d.name && (!swidOf(a) || !swidOf(d) || swidOf(a) === swidOf(d));

/** Creation data for `qty` of an item changing hands: carried, not readied or worn, not a favourite; everything else kept. */
export function transferData(item, qty) {
  const d = item.toObject();
  delete d._id;
  delete d.folder;
  d.system.quantity = qty;
  if ("equipStatus" in d.system) d.system.equipStatus = 1;
  if ("favorite" in d.system) d.system.favorite = false;
  return d;
}

/**
 * Put `qty` of creation data onto an actor. Gear and consumables (ammo, grenades, rations) stack onto a matching item
 * (same name, type and SWADE id); weapons and armor always arrive as their own item, so nothing about them is merged away.
 */
export async function receive(actor, data, qty) {
  if (STACKABLE.includes(data.type)) {
    const have = actor.items.find(i => same(i, data));
    if (have) return have.update({ "system.quantity": (Number(have.system.quantity) || 0) + qty });
  }
  const [made] = await actor.createEmbeddedDocuments("Item", [{ ...data, system: { ...data.system, quantity: qty } }]);
  return made;
}

/** Take `qty` of an item off its actor (the whole item when that is all of it). */
export async function takeFrom(item, qty) {
  const have = Number(item.system.quantity ?? 1);
  if (qty >= have) return item.delete();
  return item.update({ "system.quantity": have - qty });
}

/** Move `qty` of an actor's item to another actor. Returns {name, qty} or null if it no longer has them. */
export async function moveItem(from, itemId, qty, to) {
  const item = from.items.get(itemId);
  if (!item || !isGiveable(item)) return null;
  const have = Number(item.system.quantity ?? 1);
  const n = Math.round(Number(qty) || 0);
  if (n < 1 || n > have) return null;
  await receive(to, transferData(item, n), n);
  await takeFrom(item, n);
  return { name: item.name, qty: n };
}

/** Move money between actors. Returns the amount moved, or null if the giver no longer has it. */
export async function moveMoney(from, amount, to) {
  const n = Math.round(Number(amount) || 0);
  if (n < 1 || money(from) < n) return null;
  await from.update({ "system.details.currency": money(from) - n });
  await to.update({ "system.details.currency": money(to) + n });
  return n;
}

/** Changes run on the GM's client one at a time, so two requests for the same item can't both succeed. */
let queue = Promise.resolve();
export function queued(fn) {
  const run = queue.then(() => fn());
  queue = run.catch(e => console.error("WildCard | loot action failed", e));
  return run;
}
