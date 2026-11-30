import { ID, esc, fa } from "./util.js";
import { lootOn, isGiveable, isPerson, money, moneyName, actsFor, transferData, receive, takeFrom, same, queued, qtyOf } from "./loot-core.js";
import { lootInfo, near, tokensOf, docOf, actorOf, setLootable } from "./map-loot.js";

/**
 * Merchants (switch "merchants", off by default).
 *
 * A merchant is an NPC token the GM marks with the store button on the token HUD (map-loot `setLootable(tok, true, "merchant")`,
 * which also gives players Limited so they can double-click it). Token flag `loot` {kind: "merchant", state: "open"|"closed",
 * markup, sell, unlimited, shownTo}. It sells the physical items its token carries at price × markup %, and buys players' gear
 * at price × sell %. The merchant's own money isn't tracked: it always has enough to buy. "Unlimited stock" means sold items
 * aren't taken out of its stock. Players need a token within range, or the GM can show the shop to them (it pops up).
 * Buying and selling run on the active GM's client (socket type "shop"); every sale posts a card with a GM Undo.
 */
const ON = "merchants";
const SOCKET = `module.${ID}`;
const { DialogV2 } = foundry.applications.api;
const PLAYER_OPS = ["buy", "sell"];
const label = (name, qty) => `${qty > 1 ? `${qty} × ` : ""}${esc(name)}`;
const cash = n => `${n} ${esc(moneyName())}`;
const price = item => Math.max(0, Number(item?.system?.price ?? item?.price) || 0);
export const buyPrice = (info, item) => Math.ceil(price(item) * (Number(info.markup ?? 100) || 0) / 100);
export const sellPrice = (info, item) => Math.floor(price(item) * (Number(info.sell ?? 50) || 0) / 100);
const shownTo = (info, user) => (info.shownTo ?? []).includes(user.id);
/** May this user shop here with this character right now? */
function canShop(tok, info, actor, user) {
  if (user.isGM) return true;
  if (info.state !== "open") return false;
  return shownTo(info, user) || near(tok.parent, actor, tok, user);
}

/* ---------- Requests ---------- */
export function shopOp(op, data = {}) {
  const payload = { type: "shop", op, ...data, userId: game.user.id };
  if (game.user.isGM) return executeShop(payload);
  if (!PLAYER_OPS.includes(op)) return;
  if (!game.users.activeGM) return ui.notifications.warn("WildCard: a GM must be online for that.");
  game.socket.emit(SOCKET, payload);
}

export function sanitizeShopPayload(d) {
  if (!d || d.type !== "shop" || !PLAYER_OPS.includes(d.op)) return null;
  const str = v => (typeof v === "string" && v ? v : null);
  const int = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : 0; };
  return { type: "shop", op: d.op, token: str(d.token), entry: str(d.entry), item: str(d.item), by: str(d.by), userId: str(d.userId), qty: int(d.qty) };
}

const post = (tok, title, line, undo) => ChatMessage.create({ speaker: { alias: tok?.name ?? "Merchant" },
  content: `<div class="wc-card wc-note wc-stash"><strong>${esc(title)}</strong><span class="wc-sub">${line}</span>${undo ? `<div class="wc-actions"><button type="button" class="wc-secondary" data-wc-shop-undo>${fa("rotate-left")} Undo (GM)</button></div>` : ""}</div>`,
  flags: undo ? { [ID]: { shopUndo: undo } } : {} });

export function executeShop(d) {
  return queued(async () => {
    const user = game.users.get(d.userId);
    if (!user || (!user.isGM && !lootOn(ON))) return;
    if (user.isGM && GM_OPS[d.op]) return GM_OPS[d.op](d);
    const tok = await docOf(d.token), info = lootInfo(tok), shop = tok?.actor;
    const actor = await actorOf(d.by);
    if (info?.kind !== "merchant" || !shop || !isPerson(actor) || !actsFor(user, actor)) return;
    if (!canShop(tok, info, actor, user)) return;
    if (d.op === "buy") {
      const item = shop.items.get(d.entry);
      if (!item || !isGiveable(item)) return;
      const n = Math.max(1, d.qty);
      if (!info.unlimited && n > Number(item.system.quantity ?? 1)) return;
      const cost = buyPrice(info, item) * n;
      if (money(actor) < cost) return post(tok, "Can't afford it", `${esc(actor.name)} can't pay ${cash(cost)} for ${label(item.name, n)} (has ${cash(money(actor))}).`);
      const data = transferData(item, n);
      await receive(actor, data, n);
      if (!info.unlimited) await takeFrom(item, n);
      if (cost) await actor.update({ "system.details.currency": money(actor) - cost });
      return post(tok, "Bought", `${esc(actor.name)} buys <b>${label(item.name, n)}</b> from ${esc(tok.name)} for ${cash(cost)}.`,
        { kind: "buy", token: tok.uuid, actor: actor.uuid, data, qty: n, amount: cost, unlimited: !!info.unlimited });
    }
    if (d.op === "sell") {
      const item = actor.items.get(d.item);
      if (!item || !isGiveable(item)) return;
      // A used-up item (quantity 0) can't be sold.
      const n = Math.min(Math.max(1, d.qty), qtyOf(item));
      if (n < 1) return;
      const gain = sellPrice(info, item) * n;
      const data = transferData(item, n);
      await receive(shop, data, n);
      await takeFrom(item, n);
      if (gain) await actor.update({ "system.details.currency": money(actor) + gain });
      return post(tok, "Sold", `${esc(actor.name)} sells <b>${label(item.name, n)}</b> to ${esc(tok.name)} for ${cash(gain)}.`,
        { kind: "sell", token: tok.uuid, actor: actor.uuid, data, qty: n, amount: gain });
    }
  });
}

const GM_OPS = {
  async config(d) { const tok = await docOf(d.token), info = lootInfo(tok); if (info?.kind === "merchant") await tok.update({ [`flags.${ID}.loot`]: { ...info, ...d.set } }); },
  async show(d) {
    const tok = await docOf(d.token), info = lootInfo(tok);
    if (info?.kind !== "merchant") return;
    // Clear, then set: a player who was already in the list gets the window again.
    await tok.update({ [`flags.${ID}.loot.shownTo`]: [] });
    if (d.users?.length) await tok.update({ [`flags.${ID}.loot.shownTo`]: d.users });
  }
};

/** The GM takes back a sale. */
async function undoShop(message) {
  const rec = message.getFlag(ID, "shopUndo");
  if (!rec || rec.done || !game.user.isGM) return;
  return queued(async () => {
    const tok = await docOf(rec.token), shop = tok?.actor, actor = await actorOf(rec.actor);
    if (!shop || !actor) return ui.notifications.warn("WildCard: the merchant or the character is gone.");
    if (rec.kind === "buy") {
      const mine = actor.items.find(i => same(i, rec.data) && Number(i.system.quantity ?? 1) >= rec.qty);
      if (!mine) return ui.notifications.warn(`WildCard: ${actor.name} no longer has ${rec.data.name} to give back.`);
      await takeFrom(mine, rec.qty);
      if (!rec.unlimited) await receive(shop, rec.data, rec.qty);
      if (rec.amount) await actor.update({ "system.details.currency": money(actor) + rec.amount });
    } else {
      const theirs = shop.items.find(i => same(i, rec.data) && Number(i.system.quantity ?? 1) >= rec.qty);
      if (!theirs) return ui.notifications.warn(`WildCard: ${tok.name} no longer has ${rec.data.name}.`);
      if (money(actor) < rec.amount) return ui.notifications.warn(`WildCard: ${actor.name} no longer has ${rec.amount} ${moneyName()} to pay back.`);
      await takeFrom(theirs, rec.qty);
      await receive(actor, rec.data, rec.qty);
      if (rec.amount) await actor.update({ "system.details.currency": money(actor) - rec.amount });
    }
    const content = message.content.replace(/<div class="wc-actions">[\s\S]*?<\/div>/, `<p class="wc-hint">Undone by the GM.</p>`);
    await message.update({ content, [`flags.${ID}.shopUndo.done`]: true });
  });
}

/* ---------- The shop window ---------- */
const ApplicationV2 = foundry.applications.api.ApplicationV2;
const windows = new Map();

async function askNumber(title, text, max, value = 1) {
  const r = await DialogV2.prompt({ window: { title }, position: { width: 340 }, rejectClose: false,
    content: `<div class="form-group"><label>${esc(text)}</label><div class="form-fields"><input type="number" name="n" value="${value}" min="1" ${max ? `max="${max}"` : ""} step="1"></div></div>`,
    ok: { label: "OK", callback: (e, b) => Math.round(Number(b.form.elements.n.value) || 0) } });
  return r && r >= 1 && (!max || r <= max) ? r : 0;
}

class ShopWindow extends ApplicationV2 {
  static DEFAULT_OPTIONS = { classes: ["wildcard", "wc-stash-app", "wc-shop-app"], tag: "div", window: { icon: "fa-solid fa-store", resizable: true }, position: { width: 600, height: "auto" } };
  constructor(tok) { super({ id: `wildcard-shop-${tok.id}`, window: { title: tok.name } }); this.tokUuid = tok.uuid; this.actorId = null; }
  get tok() { try { return fromUuidSync(this.tokUuid); } catch { return null; } }
  get title() { return this.tok?.name ?? "Merchant"; }

  acting(tok, info) {
    const list = game.actors.filter(a => a.type === "character" && actsFor(game.user, a) && (game.user.isGM || shownTo(info, game.user) || tokensOf(tok.parent, a).length));
    if (!list.find(a => a.id === this.actorId)) {
      const sel = canvas?.tokens?.controlled?.[0]?.actor;
      this.actorId = (sel && list.find(a => a.id === sel.id))?.id ?? list.find(a => a.id === game.user.character?.id)?.id ?? list[0]?.id ?? null;
    }
    return { list, me: game.actors.get(this.actorId) ?? null };
  }

  async _renderHTML() {
    const tok = this.tok, info = lootInfo(tok), shop = tok?.actor;
    if (info?.kind !== "merchant" || !shop) return `<div class="wc-stash"><p>This isn't a merchant any more.</p></div>`;
    const gm = game.user.isGM;
    const { list, me } = this.acting(tok, info);
    const ok = !!me && canShop(tok, info, me, game.user);
    const btn = (act, icon, text) => `<button type="button" class="wc-qm-btn" data-act="${act}">${fa(icon)} ${text}</button>`;
    const have = me ? money(me) : 0;
    const rows = shop.items.filter(isGiveable).map(i => {
      const q = Number(i.system.quantity ?? 1), p = buyPrice(info, i);
      return `<tr data-entry="${i.id}"><td class="wc-stash-name"><img src="${esc(i.img)}" width="24" height="24" alt=""> ${esc(i.name)}</td><td>${info.unlimited ? "∞" : q}</td><td>${p}</td>
        <td class="wc-stash-acts">${ok ? `<input type="number" class="wc-stash-qty" value="1" min="1" ${info.unlimited ? "" : `max="${q}"`} step="1"><button type="button" class="wc-qm-btn" data-act="buy"${p > have && !gm ? " disabled" : ""}>${fa("cart-shopping")} Buy</button>` : ""}
        ${gm ? `<button type="button" class="wc-qm-del" data-act="remove" data-tooltip="Remove from stock">${fa("trash")}</button>` : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="4" class="wc-hint">Nothing for sale.</td></tr>`;
    const shown = (info.shownTo ?? []).map(id => game.users.get(id)?.name).filter(Boolean);
    return `<div class="wc-stash">
      <div class="wc-stash-bar"><span class="wc-stash-state">${fa(info.state === "open" ? "door-open" : "door-closed")} ${info.state === "open" ? "Open" : "Closed"} · buys at ${Number(info.sell ?? 50)}%</span>
        ${list.length > 1 ? `<label>Buying for <select data-pick="actor">${list.map(a => `<option value="${a.id}"${a.id === me?.id ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>` : me ? `<span>Buying for <b>${esc(me.name)}</b></span>` : ""}</div>
      ${gm ? `<div class="wc-stash-bar">${btn("config", "sliders", "Prices and stock…")}${btn("toggle", info.state === "open" ? "door-closed" : "door-open", info.state === "open" ? "Close shop" : "Open shop")}${btn("show", "eye", "Show to players…")}${shown.length ? btn("hide", "eye-slash", "Hide") : ""}${btn("unmark", "ban", "Not a merchant")}
        <span class="wc-hint">${shown.length ? `Shown to ${esc(shown.join(", "))}` : ""}</span></div>` : ""}
      ${!me ? `<p class="wc-hint">You have no character here to shop for.</p>` : !ok ? `<p class="wc-hint">${info.state !== "open" ? "The shop is closed." : `${esc(me.name)} is too far away.`}</p>` : `<h3>${esc(me.name)} has ${cash(have)}</h3>`}
      <table class="wc-qm-table wc-stash-table"><thead><tr><th align="left">Item</th><th>Stock</th><th>Price</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <p class="wc-hint">${gm ? "Drag items here to stock the shop (from a sheet: moves; from a compendium or the Items sidebar: copies)." : ok ? `Drag gear from your sheet here to sell it (${Number(info.sell ?? 50)}% of its price).` : ""}</p></div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const t = this.window?.title;
    if (t && t.textContent !== this.title) t.textContent = this.title;
    content.querySelector('[data-pick="actor"]')?.addEventListener("change", ev => { this.actorId = ev.currentTarget.value; this.render(); });
    content.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", ev => { ev.preventDefault(); this.act(b.dataset.act, b).catch(e => console.error("WildCard | shop", e)); }));
    if (!content._wcDrop) {
      content._wcDrop = true;
      content.addEventListener("dragover", ev => ev.preventDefault());
      content.addEventListener("drop", ev => this.onDrop(ev).catch(e => console.error("WildCard | shop drop", e)));
    }
  }

  async act(act, el) {
    const tok = this.tok, info = lootInfo(tok);
    if (!info) return;
    const { me } = this.acting(tok, info);
    const row = el.closest("[data-entry]");
    switch (act) {
      case "buy": return me ? shopOp("buy", { token: tok.uuid, by: me.uuid, entry: row.dataset.entry, qty: Math.round(Number(row.querySelector(".wc-stash-qty")?.value) || 1) }) : null;
      case "remove": return tok.actor.items.get(row.dataset.entry)?.delete();
      case "toggle": return shopOp("config", { token: tok.uuid, set: { state: info.state === "open" ? "closed" : "open" } });
      case "hide": return shopOp("show", { token: tok.uuid, users: [] });
      case "unmark": await setLootable(tok, false); return this.close();
      case "show": {
        const players = game.users.filter(u => !u.isGM);
        if (!players.length) return ui.notifications.info("WildCard: there are no players in this world.");
        const users = await DialogV2.prompt({ window: { title: `Show ${tok.name}` }, position: { width: 360 }, rejectClose: false,
          content: `<p>Players who can shop at <b>${esc(tok.name)}</b> from anywhere. It opens on the screens of those connected.</p>${players.map(u => `<div><label><input type="checkbox" name="u" value="${u.id}"${(info.shownTo ?? []).includes(u.id) || (!(info.shownTo ?? []).length && u.active) ? " checked" : ""}> ${esc(u.name)}${u.active ? "" : " (not connected)"}</label></div>`).join("")}`,
          ok: { label: "Show", callback: (e, b) => [...b.form.querySelectorAll("input[name=u]:checked")].map(i => i.value) } });
        return users ? shopOp("show", { token: tok.uuid, users }) : null;
      }
      case "config": {
        const set = await DialogV2.prompt({ window: { title: `${tok.name}: prices and stock` }, position: { width: 420 }, rejectClose: false,
          content: `<div class="form-group"><label>Sells at (% of price)</label><div class="form-fields"><input type="number" name="markup" value="${Number(info.markup ?? 100)}" min="0" step="5"></div></div>
            <div class="form-group"><label>Buys at (% of price)</label><div class="form-fields"><input type="number" name="sell" value="${Number(info.sell ?? 50)}" min="0" step="5"></div></div>
            <div class="form-group"><label>Unlimited stock</label><div class="form-fields"><input type="checkbox" name="unlimited"${info.unlimited ? " checked" : ""}></div></div>
            <p class="wc-hint">Unlimited: sold items stay in stock. The merchant always has money to buy.</p>`,
          ok: { label: "Save", callback: (e, b) => ({ markup: Math.max(0, Number(b.form.elements.markup.value) || 0), sell: Math.max(0, Number(b.form.elements.sell.value) || 0), unlimited: b.form.elements.unlimited.checked }) } });
        return set ? shopOp("config", { token: tok.uuid, set }) : null;
      }
    }
  }

  async onDrop(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const tok = this.tok, info = lootInfo(tok);
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(ev);
    if (!tok || data?.type !== "Item" || !data.uuid) return;
    const item = await fromUuid(data.uuid);
    if (!item || !isGiveable(item)) return ui.notifications.warn("WildCard: merchants only deal in weapons, armor, shields, gear and consumables.");
    const owner = item.parent?.documentName === "Actor" ? item.parent : null;
    if (game.user.isGM && (!owner || !isPerson(owner) || owner.type !== "character")) {
      // The GM stocking the shop.
      if (owner) return owner.uuid === tok.actor.uuid ? null : (async () => { const n = qtyOf(item); if (n < 1) return; await receive(tok.actor, transferData(item, n), n); await takeFrom(item, n); })();
      const d = item.inCompendium ? game.items.fromCompendium(item, { clearFolder: true }) : item.toObject();
      delete d._id;
      return receive(tok.actor, d, Number(item.system.quantity ?? 1) || 1);
    }
    if (!owner) return ui.notifications.warn("WildCard: sell gear from your character's sheet.");
    if (!actsFor(game.user, owner)) return ui.notifications.warn(`WildCard: you can only sell your own character's gear, not ${owner.name}'s.`);
    const have = qtyOf(item);
    if (have < 1) return ui.notifications.warn(`WildCard: ${owner.name} has no ${item.name} left to sell.`);
    const qty = have > 1 ? await askNumber(item.name, `Sell how many of the ${have}? (${sellPrice(info, item)} each)`, have, have) : 1;
    if (!qty) return;
    const ok = await DialogV2.confirm({ window: { title: `Sell ${item.name}` }, rejectClose: false, content: `<p>Sell <b>${label(item.name, qty)}</b> to ${esc(tok.name)} for <b>${cash(sellPrice(info, item) * qty)}</b>?</p>` });
    return ok ? shopOp("sell", { token: tok.uuid, by: owner.uuid, item: item.id, qty }) : null;
  }
}

/** Open a merchant's shop (refused for a player too far away who hasn't been shown it, or when it's closed). */
export function openShop(tok) {
  const info = lootInfo(tok);
  if (info?.kind !== "merchant" || !lootOn(ON)) return;
  if (!game.user.isGM) {
    if (info.state !== "open") return ui.notifications.warn(`WildCard: ${tok.name}'s shop is closed.`);
    const mine = game.actors.filter(a => a.type === "character" && actsFor(game.user, a));
    if (!shownTo(info, game.user) && !mine.some(a => near(tok.parent, a, tok, game.user))) {
      const r = game.settings.get(ID, "lootRange");
      return ui.notifications.warn(`WildCard: move within ${r} square${r === 1 ? "" : "s"} of ${tok.name} to shop.`);
    }
  }
  let w = windows.get(tok.uuid);
  if (!w) { w = new ShopWindow(tok); windows.set(tok.uuid, w); }
  w.render({ force: true });
}

export function registerMerchants() {
  const refresh = () => { for (const [uuid, w] of windows) { if (!w.rendered) continue; const i = lootInfo(w.tok); if (i?.kind !== "merchant") { w.close(); windows.delete(uuid); } else w.render(); } };
  const later = foundry.utils.debounce(refresh, 50);
  for (const h of ["createItem", "updateItem", "deleteItem", "updateActor", "deleteToken"]) Hooks.on(h, () => { if (windows.size) later(); });
  // A shop newly shown to this player pops up; open windows follow price and state changes.
  Hooks.on("updateToken", (doc, changes) => {
    if (windows.size) later();
    const shown = foundry.utils.getProperty(changes, `flags.${ID}.loot.shownTo`);
    if (!game.user.isGM && Array.isArray(shown) && shown.includes(game.user.id) && lootOn(ON)) openShop(doc);
  });
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const b = html.querySelector?.("[data-wc-shop-undo]");
    if (!b) return;
    if (!game.user.isGM || message.getFlag(ID, "shopUndo")?.done) return b.closest(".wc-actions")?.remove();
    b.addEventListener("click", ev => { ev.preventDefault(); b.disabled = true; undoShop(message); });
  });
}
