import { ID, esc, fa } from "./util.js";
import { lootOn, isGiveable, isPerson, money, moneyName, actsFor, answeringUsers, moveItem, moveMoney, queued } from "./loot-core.js";

/**
 * Giving gear and money between actors (setting "giving", off by default).
 *
 * The Give icon on a physical item, the Give button by the money field, or dragging an item from one actor's sheet onto
 * another's opens the Give dialog. When the user acts for both actors (the GM always), it moves at once with a "Given" card.
 * Otherwise a player posts an OFFER card; nothing moves until a player answering for the recipient presses Accept. The move
 * is done by the active GM's client (socket type "offer"), which checks again that the giver still has it. Players give only
 * to characters, never to NPCs; the GM gives to anyone.
 *
 * Offer state is on the message: flags.wildcard.trade {from, to, item, name, img, qty, money, status, by}.
 * status: pending | done | declined | cancelled | failed. Once it isn't pending, the card can't be answered again.
 */
const SOCKET = `module.${ID}`;
const ON = "giving";
const { DialogV2 } = foundry.applications.api;
const what = t => t.money ? `${t.money} ${esc(moneyName())}` : `${t.qty > 1 ? `${t.qty} × ` : ""}${esc(t.name)}`;

const card = (title, line, buttons = "") => `<div class="wc-card wc-note wc-trade"><strong>${esc(title)}</strong><span class="wc-sub">${line}</span>${buttons ? `<div class="wc-actions">${buttons}</div>` : ""}</div>`;
const offerButtons = `<button type="button" data-wc-trade="accept">${fa("check")} Accept</button>
  <button type="button" data-wc-trade="decline" class="wc-secondary">${fa("xmark")} Decline</button>
  <button type="button" data-wc-trade="cancel" class="wc-secondary">${fa("rotate-left")} Withdraw</button>`;

/** Who the user may give to: characters (those with a connected player first); the GM also the NPC tokens on this scene. */
function recipients(from) {
  const live = a => game.users.some(u => u.active && !u.isGM && actsFor(u, a)) ? 0 : 1;
  const chars = game.actors.filter(a => a.type === "character" && a.id !== from.id && !a.name.startsWith("ZZ_"))
    .sort((a, b) => live(a) - live(b) || a.name.localeCompare(b.name));
  const out = chars.map(a => ({ uuid: a.uuid, label: a.name }));
  if (game.user.isGM) {
    const seen = new Set();
    for (const t of canvas?.scene?.tokens ?? []) {
      const a = t.actor;
      if (!a || a.type !== "npc" || a.uuid === from.uuid || seen.has(a.uuid)) continue;
      seen.add(a.uuid);
      out.push({ uuid: a.uuid, label: `${t.name} (NPC on this scene)` });
    }
  }
  return out;
}

/**
 * The Give dialog. `item` null means money. `to` fixes the recipient (a drag onto a sheet).
 */
export async function giveDialog(from, item, { to = null } = {}) {
  if (!lootOn(ON)) return;
  if (!actsFor(game.user, from)) return ui.notifications.warn(`WildCard: you can only give from your own character, not ${from.name}.`);
  if (to && !game.user.isGM && to.type !== "character") return ui.notifications.warn("WildCard: players can't give to NPCs.");
  const isMoney = !item;
  if (!isMoney && !isGiveable(item)) return ui.notifications.warn(`WildCard: ${item.name} can't be given away.`);
  const have = isMoney ? money(from) : Number(item.system.quantity ?? 1);
  if (have < 1) return ui.notifications.warn(isMoney ? `WildCard: ${from.name} has no ${moneyName()}.` : `WildCard: ${from.name} has none left.`);
  const list = to ? [{ uuid: to.uuid, label: to.name }] : recipients(from);
  // Party Loot stashes this user may put things in.
  if (!to && lootOn("partyLoot")) {
    const { visibleStashes } = await import("./party-loot.js");
    for (const st of visibleStashes()) if (st.open || game.user.isGM) list.push({ uuid: `stash:${st.id}`, label: `Stash: ${st.name}` });
  }
  if (!list.length) return ui.notifications.warn("WildCard: there's nobody to give it to.");
  const worn = !isMoney && Number(item.system.equipStatus) > 1;
  const title = isMoney ? moneyName() : item.name;
  const content = `<div class="wc-dialog wc-give" style="display:flex;flex-direction:column;gap:6px;width:100%">
    <p>${isMoney ? fa("coins") : `<img src="${esc(item.img)}" width="32" height="32" style="vertical-align:middle;border:0">`} <strong>${esc(title)}</strong> <span class="wc-hint">(${esc(from.name)} has ${have})</span></p>
    <div class="form-group"><label>To</label><div class="form-fields"><select name="to">${list.map(r => `<option value="${esc(r.uuid)}">${esc(r.label)}</option>`).join("")}</select></div></div>
    ${have > 1 || isMoney ? `<div class="form-group"><label>${isMoney ? "Amount" : "How many"}</label><div class="form-fields"><input type="number" name="qty" value="${isMoney ? "" : have}" min="1" max="${have}" step="1"></div></div>` : ""}
    ${worn ? `<p class="wc-hint">${fa("triangle-exclamation")} It is readied or worn now; it will be unequipped.</p>` : ""}
    <p class="wc-hint">${game.user.isGM ? "The GM's gift moves at once." : "If it's someone else's character, they are asked to accept; nothing moves until they do."}</p></div>`;
  const out = await DialogV2.wait({
    window: { title: `Give: ${title}` }, position: { width: 400 }, content, rejectClose: false,
    buttons: [
      { action: "give", label: "Give", icon: "fa-solid fa-hand-holding-hand", default: true,
        callback: (ev, button) => ({ to: button.form.elements.to.value, qty: Math.round(Number(button.form.elements.qty?.value ?? have) || 0) }) },
      { action: "cancel", label: "Cancel", icon: "fa-solid fa-xmark", callback: () => null }
    ]
  });
  if (!out) return;
  if (out.qty < 1 || out.qty > have) return ui.notifications.warn(`WildCard: give between 1 and ${have}.`);
  if (out.to.startsWith("stash:")) {
    const { stashOp } = await import("./party-loot.js");
    const stash = out.to.slice(6);
    return isMoney ? stashOp("putMoney", { stash, amount: out.qty, by: from.uuid }) : stashOp("put", { stash, item: item.id, qty: out.qty, by: from.uuid });
  }
  const target = await fromUuid(out.to);
  const dest = target?.actor ?? target;
  if (!isPerson(dest)) return;
  const t = { from: from.uuid, to: dest.uuid, item: isMoney ? null : item.id, name: isMoney ? moneyName() : item.name, img: isMoney ? "" : item.img, qty: isMoney ? 0 : out.qty, money: isMoney ? out.qty : 0 };
  if (actsFor(game.user, dest)) return giveNow(from, dest, t);
  return postOffer(from, dest, t);
}

/** The GM, or someone acting for both sides: move it at once and post a card. */
async function giveNow(from, to, t) {
  const r = t.money ? await moveMoney(from, t.money, to) : await moveItem(from, t.item, t.qty, to);
  if (!r) return ui.notifications.warn(`WildCard: ${from.name} no longer has that.`);
  return ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: from }), content: card("Given", `${esc(from.name)} gives <b>${what(t)}</b> to ${esc(to.name)}.`) });
}

/** A player's offer: whispered to the giver's side, the recipient's players and the GM. */
async function postOffer(from, to, t) {
  const whisper = [...new Set([game.user.id, ...answeringUsers(to).map(u => u.id), ...game.users.filter(u => u.isGM).map(u => u.id)])];
  await ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: from }), whisper,
    content: card("Offer", `${esc(from.name)} offers <b>${what(t)}</b> to ${esc(to.name)}.`, offerButtons),
    flags: { [ID]: { trade: { ...t, status: "pending", by: game.user.id } } }
  });
  ui.notifications.info(`WildCard: offered ${t.money ? `${t.money} ${moneyName()}` : t.name} to ${to.name}. It moves when they accept.`);
}

const busy = new Set();
/** The GM's client carries out an answer. `answer`: accept | decline | cancel. Socket type "offer". */
export function executeOffer({ messageId, answer, userId }) {
  return queued(async () => {
    if (busy.has(messageId)) return;
    busy.add(messageId);
    try {
      const msg = game.messages.get(messageId);
      const t = msg?.getFlag(ID, "trade");
      const user = game.users.get(userId);
      if (!t || t.status !== "pending" || !user) return;
      const from = await actorAt(t.from), to = await actorAt(t.to);
      if (!isPerson(from) || !isPerson(to)) return finish(msg, "failed", "Offer failed", "One of the characters is gone.");
      // The offer's details are only trusted if its poster could have made it: a player can post a message with any
      // flags, or edit their own, so without this a home-made "offer" from someone else's character (or a merchant) to their own
      // would be handed over on Accept. The poster must be the GM, or the player who acts for the giver giving to a character.
      const author = msg.author;
      const legit = !!author && (author.isGM || (t.by === author.id && actsFor(author, from) && to.type === "character"));
      if (!legit) return finish(msg, "failed", "Offer refused", `This offer of ${what(t)} didn't come from someone who can give from ${esc(from.name)}.`);
      const recipientSide = user.isGM || answeringUsers(to).some(u => u.id === user.id);
      const giverSide = user.isGM || user.id === t.by || actsFor(user, from);
      if (answer === "cancel") {
        if (!giverSide) return;
        return finish(msg, "cancelled", "Offer withdrawn", `${esc(from.name)} withdraws the offer of ${what(t)} to ${esc(to.name)}.`);
      }
      if (!recipientSide) return;
      if (answer === "decline") return finish(msg, "declined", "Offer declined", `${esc(to.name)} declines ${what(t)} from ${esc(from.name)}.`);
      const r = t.money ? await moveMoney(from, t.money, to) : await moveItem(from, t.item, t.qty, to);
      if (!r) return finish(msg, "failed", "Offer failed", `${esc(from.name)} no longer has ${what(t)}.`);
      return finish(msg, "done", "Given", `${esc(to.name)} accepts <b>${what(t)}</b> from ${esc(from.name)}.`);
    } finally { busy.delete(messageId); }
  });
}

/** The actor behind a UUID (a token's actor for a token). */
async function actorAt(uuid) { try { const d = await fromUuid(uuid); return d?.actor ?? d ?? null; } catch { return null; } }

const finish = (msg, status, title, line) => msg.update({ content: card(title, line), [`flags.${ID}.trade.status`]: status });

/** Offer card buttons: Accept/Decline for the recipient's side, Withdraw for the giver's side, everything for the GM. */
function onRenderCard(message, html) {
  const t = message.getFlag?.(ID, "trade");
  const buttons = html.querySelectorAll?.("[data-wc-trade]");
  if (!t || !buttons?.length) return;
  if (t.status !== "pending") return html.querySelector(".wc-trade .wc-actions")?.remove();
  let from = null, to = null;
  try { from = fromUuidSync(t.from); to = fromUuidSync(t.to); } catch { /* gone */ }
  const gm = game.user.isGM;
  const mineTo = gm || (!!to && answeringUsers(to).some(u => u.id === game.user.id));
  const mineFrom = gm || game.user.id === t.by || (!!from && actsFor(game.user, from));
  for (const b of buttons) {
    const a = b.dataset.wcTrade;
    if (a === "cancel" ? !mineFrom : !mineTo) { b.remove(); continue; }
    b.addEventListener("click", ev => {
      ev.preventDefault();
      for (const x of html.querySelectorAll("[data-wc-trade]")) x.disabled = true;
      const payload = { type: "offer", messageId: message.id, answer: a, userId: game.user.id };
      if (gm) return executeOffer(payload);
      if (!game.users.activeGM) { for (const x of html.querySelectorAll("[data-wc-trade]")) x.disabled = false; return ui.notifications.warn("WildCard: a GM must be online to hand it over."); }
      game.socket.emit(SOCKET, payload);
    });
  }
  if (!html.querySelector("[data-wc-trade]")) html.querySelector(".wc-trade .wc-actions")?.remove();
}

/* ---------- Sheets ---------- */

/** Give icons on physical item rows, and a Give button by the money field. */
function onRenderSheet(app, el) {
  if (!lootOn(ON)) return;
  const actor = app.document ?? app.actor;
  const root = el instanceof HTMLElement ? el : el?.[0];
  if (!root || !isPerson(actor) || actor.documentName !== "Actor") return;
  if (!actsFor(game.user, actor)) return;
  for (const row of root.querySelectorAll("[data-item-id]")) {
    const item = actor.items.get(row.dataset.itemId);
    const controls = row.querySelector(".item-controls");
    if (!item || !isGiveable(item) || !controls || controls.querySelector(".wc-give")) continue;
    controls.insertAdjacentHTML("afterbegin", `<button type="button" class="wc-give" data-tooltip="Give to another character" aria-label="Give ${esc(item.name)}">${fa("hand-holding-hand")}</button>`);
    controls.querySelector(".wc-give").addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); giveDialog(actor, item); });
  }
  const cur = root.querySelector('[name="system.details.currency"]');
  if (cur && !root.querySelector(".wc-give-money")) {
    cur.insertAdjacentHTML("afterend", `<button type="button" class="wc-give-money" data-tooltip="Give ${esc(moneyName())} to another character" aria-label="Give ${esc(moneyName())}">${fa("hand-holding-dollar")}</button>`);
    root.querySelector(".wc-give-money").addEventListener("click", ev => { ev.preventDefault(); ev.stopPropagation(); giveDialog(actor, null); });
  }
}

/** Dragging an item from one actor's sheet onto another's gives it (a Give dialog), instead of SWADE's copy. */
function onDropActorSheet(actor, sheet, data) {
  if (!lootOn(ON) || data?.type !== "Item" || !data.uuid || !isPerson(actor)) return;
  let item = null;
  try { item = fromUuidSync(data.uuid); } catch { return; }
  const from = item?.parent;
  if (!from || from.documentName !== "Actor" || from.uuid === actor.uuid || !isPerson(from) || !isGiveable(item)) return;
  giveDialog(from, item, { to: actor });
  return false;
}

export function registerTrade() {
  Hooks.on("renderChatMessageHTML", (message, html) => { try { onRenderCard(message, html); } catch (e) { console.error("WildCard | offer card", e); } });
  Hooks.on("renderApplicationV2", (app, el) => { try { onRenderSheet(app, el); } catch (e) { console.error("WildCard | give buttons", e); } });
  Hooks.on("dropActorSheetData", onDropActorSheet);
}
