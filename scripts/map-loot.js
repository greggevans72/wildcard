import { ID, esc, fa } from "./util.js";
import { isDropBase, lootOn, isGiveable, isPerson, money, moneyName, actsFor, transferData, receive, takeFrom, queued, qtyOf } from "./loot-core.js";

/**
 * Loot on the map (switch "mapLoot", off by default): loot drops, chests and lootable foes.
 *
 * - A LOOT DROP or CHEST is an unlinked token of one "WildCard Loot Drop" actor (flag dropBase; kept in a "WildCard" folder, default
 *   ownership Limited so players can double-click it). The token holds its own items and money (its actor delta), so the Actors
 *   list gets one entry, not one per loot drop. Token flag `loot` {kind: "drop"|"chest"|"foe", state: "open"|"closed"|"locked", imgs}.
 * - A FOE is an NPC token the GM marks Lootable (token HUD button). Marking gives players Limited on that token (the delta's
 *   ownership for an unlinked token; the actor's default for a linked one, restored when unmarked), because Foundry only lets a
 *   user double-click a token whose actor they can at least see.
 * - Double-clicking a loot token opens the loot window (Token#_onClickLeft2 is wrapped with libWrapper when it is installed, else
 *   patched once, guarded by `wcLoot`; every other token gets the original, and the GM double-clicking a foe still gets its sheet).
 *   Players must have a token of a character they act for within `lootRange` squares.
 * - Dropping an item on the map: on a loot drop or chest puts it in; on empty ground makes a new loot drop (the GM always; players only with
 *   "mapDrop" on, near their token). Compendium and sidebar items are copied (GM only); items from a sheet move.
 * Every change runs on the active GM's client (socket type "drop"), one at a time.
 */
const ON = "mapLoot";
const SOCKET = `module.${ID}`;
const { DialogV2 } = foundry.applications.api;
const PLAYER_OPS = ["take", "takeAll", "takeMoney", "put", "putMoney", "drop", "open"];
const LIMITED = CONST.DOCUMENT_OWNERSHIP_LEVELS.LIMITED;
const IMG = { drop: "icons/containers/bags/sack-simple-leather-brown.webp", chest: "icons/containers/chest/chest-reinforced-steel-brown.webp" };
const setting = (k, d) => { try { return game.settings.get(ID, k); } catch { return d; } };

export const lootInfo = doc => doc?.getFlag?.(ID, "loot") ?? null;
const nameOf = doc => doc?.name || "Loot";
const label = (name, qty) => `${qty > 1 ? `${qty} × ` : ""}${esc(name)}`;
const cash = n => `${n} ${esc(moneyName())}`;
const goods = actor => actor?.items.filter(isGiveable) ?? [];
/** What can actually be taken: a used-up item (quantity 0) stays where it is. */
const takeable = actor => goods(actor).filter(i => qtyOf(i) >= 1);
/** Quantity `qty` asked for, no more than the item holds; 0 when there's nothing to move. */
const amount = (qty, item) => Math.min(Math.max(1, Number(qty) || 1), qtyOf(item));

/* ---------- Distance ---------- */
/** Squares between two rectangles on a scene (0 = touching or overlapping), Chebyshev, in grid units. */
function gap(scene, a, b) {
  const g = scene.grid.size;
  const box = r => ({ x: r.x / g, y: r.y / g, w: r.width ?? 0, h: r.height ?? 0 });
  const A = box(a), B = box(b);
  const dx = Math.max(0, B.x - (A.x + A.w), A.x - (B.x + B.w));
  const dy = Math.max(0, B.y - (A.y + A.h), A.y - (B.y + B.h));
  return Math.max(Math.round(dx * 100) / 100, Math.round(dy * 100) / 100);
}
export const tokensOf = (scene, actor) => scene.tokens.filter(t => t.actor && (t.actor.id === actor.id || t.actor.baseActor?.id === actor.id || (t.actorLink && t.actorId === actor.id)));
/** Is one of this actor's tokens within range of a rectangle (a token doc or {x, y, width: 0, height: 0} point)? */
export function near(scene, actor, rect, user) {
  if (user?.isGM) return true;
  const r = Math.max(0, Number(setting("lootRange", 1)) || 0);
  return tokensOf(scene, actor).some(t => gap(scene, t, rect) <= r);
}

/* ---------- Requests ---------- */
export function dropOp(op, data = {}) {
  const payload = { type: "drop", op, ...data, userId: game.user.id };
  if (game.user.isGM) return executeDrop(payload);
  if (!PLAYER_OPS.includes(op)) return;
  if (!game.users.activeGM) return ui.notifications.warn("WildCard: a GM must be online for that.");
  game.socket.emit(SOCKET, payload);
}

export function sanitizeDropPayload(d) {
  if (!d || d.type !== "drop" || !PLAYER_OPS.includes(d.op)) return null;
  const str = v => (typeof v === "string" && v ? v : null);
  const int = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : 0; };
  return { type: "drop", op: d.op, token: str(d.token), entry: str(d.entry), item: str(d.item), by: str(d.by), scene: str(d.scene), userId: str(d.userId),
    qty: int(d.qty), amount: int(d.amount), x: int(d.x), y: int(d.y) };
}

export async function docOf(uuid) { try { return uuid ? await fromUuid(uuid) : null; } catch { return null; } }
export async function actorOf(uuid) { const d = await docOf(uuid); return d?.actor ?? d ?? null; }
const post = (doc, title, line) => ChatMessage.create({ speaker: { alias: nameOf(doc) }, content: `<div class="wc-card wc-note wc-stash"><strong>${esc(title)}</strong><span class="wc-sub">${line}</span></div>` });

/** Remove a loot drop that has nothing left, when the GM wants that (chests and foes stay). */
async function tidy(tok) {
  const info = lootInfo(tok);
  if (info?.kind !== "drop" || !setting("removeEmptyDrops", true)) return;
  if (!takeable(tok.actor).length && !money(tok.actor)) await tok.delete();
}

export function executeDrop(d) {
  return queued(async () => {
    const user = game.users.get(d.userId);
    if (!user || (!user.isGM && !lootOn(ON))) return;
    if (user.isGM && GM_OPS[d.op]) return GM_OPS[d.op](d);
    const actor = await actorOf(d.by);
    if (!isPerson(actor) || !actsFor(user, actor)) return;
    if (d.op === "drop") {
      if (!user.isGM && !setting("mapDrop", false)) return;
      const scene = game.scenes.get(d.scene);
      const item = actor.items.get(d.item);
      if (!scene || !item || !isGiveable(item)) return;
      if (!near(scene, actor, { x: d.x, y: d.y, width: 0, height: 0 }, user)) return;
      const n = amount(d.qty, item);
      if (n < 1) return;
      await makeDrop(scene, d.x, d.y, [{ data: transferData(item, n), qty: n }], 0);
      await takeFrom(item, n);
      return post({ name: "Loot drop" }, "Dropped", `${esc(actor.name)} drops <b>${label(item.name, n)}</b> on the ground.`);
    }
    const tok = await docOf(d.token);
    const info = lootInfo(tok);
    const lootActor = tok?.actor;
    if (!info || !lootActor || info.kind === "merchant") return;
    if (!user.isGM && info.state === "locked") return;
    if (!near(tok.parent, actor, tok, user)) return;
    switch (d.op) {
      case "open": if (info.kind === "chest" && info.state === "closed") await setState(tok, "open"); return;
      case "take": {
        const item = lootActor.items.get(d.entry);
        if (!item || !isGiveable(item)) return;
        const n = amount(d.qty, item);
        if (n < 1) return;
        await receive(actor, transferData(item, n), n);
        await takeFrom(item, n);
        await post(tok, "Taken", `${esc(actor.name)} takes <b>${label(item.name, n)}</b> from ${esc(nameOf(tok))}.`);
        return tidy(tok);
      }
      case "takeAll": {
        const items = takeable(lootActor), m = money(lootActor);
        if (!items.length && !m) return;
        for (const i of items) { const q = Number(i.system.quantity ?? 1); await receive(actor, transferData(i, q), q); }
        if (items.length) await lootActor.deleteEmbeddedDocuments("Item", items.map(i => i.id));
        if (m) { await actor.update({ "system.details.currency": money(actor) + m }); await lootActor.update({ "system.details.currency": 0 }); }
        await post(tok, "Taken", `${esc(actor.name)} takes everything from ${esc(nameOf(tok))}: ${[...items.map(i => label(i.name, Number(i.system.quantity ?? 1))), ...(m ? [cash(m)] : [])].join(", ")}.`);
        return tidy(tok);
      }
      case "takeMoney": {
        const n = Math.min(Math.max(0, d.amount), money(lootActor));
        if (n < 1) return;
        await actor.update({ "system.details.currency": money(actor) + n });
        await lootActor.update({ "system.details.currency": money(lootActor) - n });
        await post(tok, "Money taken", `${esc(actor.name)} takes <b>${cash(n)}</b> from ${esc(nameOf(tok))}.`);
        return tidy(tok);
      }
      case "put": {
        if (info.kind === "foe") return;
        const item = actor.items.get(d.item);
        if (!item || !isGiveable(item)) return;
        const n = amount(d.qty, item);
        if (n < 1) return;
        await receive(lootActor, transferData(item, n), n);
        await takeFrom(item, n);
        return post(tok, "Put in", `${esc(actor.name)} puts <b>${label(item.name, n)}</b> in ${esc(nameOf(tok))}.`);
      }
      case "putMoney": {
        if (info.kind === "foe") return;
        const n = Math.min(Math.max(0, d.amount), money(actor));
        if (n < 1) return;
        await actor.update({ "system.details.currency": money(actor) - n });
        await lootActor.update({ "system.details.currency": money(lootActor) + n });
        return post(tok, "Put in", `${esc(actor.name)} puts <b>${cash(n)}</b> in ${esc(nameOf(tok))}.`);
      }
    }
  });
}

/* ---------- GM side ---------- */

/** The one actor every loot drop and chest token is made from. */
async function lootBaseActor() {
  let a = game.actors.find(isDropBase);
  if (a) return a;
  let folder = game.folders.find(f => f.type === "Actor" && f.name === "WildCard");
  folder ??= await Folder.create({ name: "WildCard", type: "Actor" });
  return Actor.create({ name: "WildCard Loot Drop", type: "npc", img: IMG.drop, folder: folder.id, ownership: { default: LIMITED },
    prototypeToken: { name: "Loot drop", actorLink: false, texture: { src: IMG.drop }, width: 1, height: 1, disposition: 0, sight: { enabled: false }, displayName: CONST.TOKEN_DISPLAY_MODES.HOVER },
    flags: { [ID]: { dropBase: true } } });
}

/** A new loot drop token at (x, y) holding the given creation data and money. */
async function makeDrop(scene, x, y, entries, cashIn, kind = "drop") {
  const base = await lootBaseActor();
  const g = scene.grid.size;
  const td = await base.getTokenDocument({ x: Math.floor(x / g) * g, y: Math.floor(y / g) * g, name: kind === "chest" ? "Chest" : "Loot drop",
    texture: { src: IMG[kind] }, flags: { [ID]: { loot: { kind, state: kind === "chest" ? "closed" : "open" } } } });
  const [tok] = await scene.createEmbeddedDocuments("Token", [td.toObject()]);
  for (const e of entries) await receive(tok.actor, e.data, e.qty);
  if (cashIn) await tok.actor.update({ "system.details.currency": cashIn });
  return tok;
}

async function setState(tok, state) {
  const info = { ...lootInfo(tok), state };
  const img = info.imgs?.[state];
  await tok.update({ [`flags.${ID}.loot`]: info, ...(img ? { "texture.src": img } : {}) });
}

/** Mark or unmark an NPC token as lootable, giving players Limited on it while it is. */
export async function setLootable(tok, on, kind = "foe", extra = {}) {
  if (!game.user.isGM || !tok?.actor) return;
  if (on) {
    const keep = tok.actorLink ? tok.actor.ownership.default : null;
    await tok.update({ [`flags.${ID}.loot`]: { kind, state: "open", keep, ...extra } });
    if (tok.actorLink) { if (tok.actor.ownership.default < LIMITED) await tok.actor.update({ "ownership.default": LIMITED }); }
    else await tok.update({ "delta.ownership": { ...tok.actor.ownership, default: Math.max(LIMITED, tok.actor.ownership.default ?? 0) } });
  } else {
    const info = lootInfo(tok);
    await tok.unsetFlag(ID, "loot");
    if (tok.actorLink) { if (info?.keep != null) await tok.actor.update({ "ownership.default": info.keep }); }
    else await tok.update({ "delta.ownership": foundry.utils.deepClone(game.actors.get(tok.actorId)?.ownership ?? { default: 0 }) });
  }
}

const GM_OPS = {
  async makeDrop(d) { const scene = game.scenes.get(d.scene); if (scene) return makeDrop(scene, d.x, d.y, d.entries ?? [], d.cash ?? 0, d.kind ?? "drop"); },
  async addTo(d) { const tok = await docOf(d.token); if (tok?.actor && d.data) await receive(tok.actor, d.data, Math.max(1, d.qty || 1)); },
  async moveTo(d) {
    const tok = await docOf(d.token), from = await actorOf(d.by), item = from?.items.get(d.item);
    if (!tok?.actor || !item) return;
    const n = amount(d.qty, item);
    if (n < 1) return;
    await receive(tok.actor, transferData(item, n), n);
    await takeFrom(item, n);
  },
  async dropFrom(d) {
    const scene = game.scenes.get(d.scene), from = await actorOf(d.by), item = from?.items.get(d.item);
    if (!scene || !item) return;
    const n = amount(d.qty, item);
    if (n < 1) return;
    await makeDrop(scene, d.x, d.y, [{ data: transferData(item, n), qty: n }], 0);
    await takeFrom(item, n);
  },
  async state(d) { const tok = await docOf(d.token); if (lootInfo(tok)) await setState(tok, d.state); },
  async kind(d) {
    const tok = await docOf(d.token), info = lootInfo(tok);
    if (!info || info.kind === "foe") return;
    await tok.update({ [`flags.${ID}.loot`]: { ...info, kind: d.kind, state: d.kind === "chest" ? "closed" : "open" }, name: d.kind === "chest" ? "Chest" : "Loot drop",
      "texture.src": (d.kind === "chest" ? info.imgs?.closed : null) ?? IMG[d.kind] });
  },
  async imgs(d) { const tok = await docOf(d.token), info = lootInfo(tok); if (info) { await tok.update({ [`flags.${ID}.loot`]: { ...info, imgs: d.imgs } }); await setState(tok, info.state); } },
  async addMoney(d) { const tok = await docOf(d.token); if (tok?.actor) await tok.actor.update({ "system.details.currency": Math.max(0, money(tok.actor) + (d.amount || 0)) }); },
  async remove(d) { const tok = await docOf(d.token); await tok?.actor?.items.get(d.entry)?.delete(); },
  async toStash(d) {
    const tok = await docOf(d.token), lootActor = tok?.actor;
    if (!lootActor) return;
    // Straight into the stash: this already runs inside `queued`, so stashOp (which queues) would deadlock.
    const { addToStashDirect } = await import("./party-loot.js");
    const items = takeable(lootActor), m = money(lootActor);
    const s = await addToStashDirect(d.stash, items.map(i => { const q = Number(i.system.quantity ?? 1); return { data: transferData(i, q), qty: q }; }), m);
    if (!s) return;
    if (items.length) await lootActor.deleteEmbeddedDocuments("Item", items.map(i => i.id));
    if (m) await lootActor.update({ "system.details.currency": 0 });
    await post(tok, "Sent to a stash", `Everything in ${esc(nameOf(tok))} goes to ${esc(s.name)}.`);
    return tidy(tok);
  }
};

/* ---------- The window ---------- */
const ApplicationV2 = foundry.applications.api.ApplicationV2;
const windows = new Map();

async function askNumber(title, text, max, value = max) {
  const r = await DialogV2.prompt({ window: { title }, position: { width: 340 }, rejectClose: false,
    content: `<div class="form-group"><label>${esc(text)}</label><div class="form-fields"><input type="number" name="n" value="${value}" min="1" ${max ? `max="${max}"` : ""} step="1"></div></div>`,
    ok: { label: "OK", callback: (e, b) => Math.round(Number(b.form.elements.n.value) || 0) } });
  return r && r >= 1 && (!max || r <= max) ? r : 0;
}

class LootWindow extends ApplicationV2 {
  static DEFAULT_OPTIONS = { classes: ["wildcard", "wc-stash-app", "wc-drop-app"], tag: "div", window: { icon: "fa-solid fa-box-open", resizable: true }, position: { width: 560, height: "auto" } };
  constructor(tok) { super({ id: `wildcard-loot-${tok.id}`, window: { title: nameOf(tok) } }); this.tokUuid = tok.uuid; this.actorId = null; }
  get tok() { try { return fromUuidSync(this.tokUuid); } catch { return null; } }
  get title() { return nameOf(this.tok); }

  /** Characters this user acts for that have a token on this scene (the GM: any character). */
  acting(tok) {
    const list = game.actors.filter(a => a.type === "character" && actsFor(game.user, a) && (game.user.isGM || tokensOf(tok.parent, a).length));
    if (!list.find(a => a.id === this.actorId)) {
      const sel = canvas?.tokens?.controlled?.[0]?.actor;
      this.actorId = (sel && list.find(a => a.id === sel.id))?.id ?? list.find(a => a.id === game.user.character?.id)?.id ?? list[0]?.id ?? null;
    }
    return { list, me: game.actors.get(this.actorId) ?? null };
  }

  async _renderHTML() {
    const tok = this.tok, info = lootInfo(tok), lootActor = tok?.actor;
    if (!info || !lootActor) return `<div class="wc-stash"><p>This isn't loot any more.</p></div>`;
    const gm = game.user.isGM;
    const { list, me } = this.acting(tok);
    const close = me ? near(tok.parent, me, tok, game.user) : false;
    const locked = info.state === "locked";
    const can = !!me && (gm || (close && !locked));
    const canPut = can && info.kind !== "foe";
    const btn = (act, icon, text) => `<button type="button" class="wc-qm-btn" data-act="${act}">${fa(icon)} ${text}</button>`;
    const items = goods(lootActor);
    const m = money(lootActor);
    const rows = items.map(i => {
      const q = Number(i.system.quantity ?? 1);
      return `<tr data-entry="${i.id}"><td class="wc-stash-name"><img src="${esc(i.img)}" width="24" height="24" alt=""> ${esc(i.name)}</td><td>${q}</td><td>${Math.round((Number(i.system.weight) || 0) * q * 100) / 100}</td>
        <td class="wc-stash-acts">${can ? `${q > 1 ? `<input type="number" class="wc-stash-qty" value="1" min="1" max="${q}" step="1">` : ""}<button type="button" class="wc-qm-btn" data-act="take">${fa("hand")} Take</button>` : ""}
        ${gm ? `<button type="button" class="wc-qm-del" data-act="remove" data-tooltip="Remove">${fa("trash")}</button>` : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="4" class="wc-hint">Nothing here.</td></tr>`;
    const kindText = { drop: "Loot drop", chest: "Chest", foe: "Lootable" }[info.kind];
    const stateText = info.kind === "chest" ? ` · ${locked ? `${fa("lock")} Locked` : info.state === "open" ? "Open" : "Closed"}` : "";
    const stashes = gm && lootOn("partyLoot") ? (await import("./party-loot.js")).stashes() : [];
    return `<div class="wc-stash">
      <div class="wc-stash-bar"><span class="wc-stash-state">${esc(kindText)}${stateText}</span>
        ${list.length > 1 ? `<label>Acting as <select data-pick="actor">${list.map(a => `<option value="${a.id}"${a.id === me?.id ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>` : me ? `<span>Acting as <b>${esc(me.name)}</b></span>` : ""}</div>
      ${!me ? `<p class="wc-hint">You have no character here to take things for.</p>` : !gm && !close ? `<p class="wc-hint">${esc(me.name)} is too far away. Move within ${setting("lootRange", 1)} square${setting("lootRange", 1) === 1 ? "" : "s"}.</p>` : ""}
      ${locked && !gm ? `<p class="wc-hint">${fa("lock")} It's locked.</p>` : ""}
      ${gm ? `<div class="wc-stash-bar">${info.kind === "chest" ? `${btn("state-open", "box-open", "Open")}${btn("state-closed", "box", "Close")}${btn(locked ? "state-closed" : "state-locked", locked ? "lock-open" : "lock", locked ? "Unlock" : "Lock")}${btn("imgs", "image", "Images…")}${btn("kind-drop", "sack-xmark", "Make it a loot drop")}` : ""}
        ${info.kind === "drop" ? btn("kind-chest", "box", "Make it a chest") : ""}${info.kind === "foe" ? btn("unmark", "ban", "Not lootable") : ""}
        ${stashes.length ? `<select data-stash>${stashes.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>${btn("toStash", "sack-dollar", "Send all to stash")}` : ""}</div>` : ""}
      <h3>${esc(moneyName())}: ${m}</h3>
      <div class="wc-stash-bar">${can && m ? btn("takeMoney", "coins", "Take…") : ""}${canPut ? btn("putMoney", "piggy-bank", "Put in…") : ""}${can && (items.length || m) ? btn("takeAll", "hand-holding", "Take everything") : ""}
        ${gm ? `<input type="number" data-add-money placeholder="±" step="1" style="width:80px">${btn("addMoney", "plus", "Add")}` : ""}</div>
      <table class="wc-qm-table wc-stash-table"><thead><tr><th align="left">Item</th><th>Qty</th><th>Wt</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${canPut ? `<p class="wc-hint">Drag gear from your sheet here to leave it.</p>` : ""}</div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const t = this.window?.title;
    if (t && t.textContent !== this.title) t.textContent = this.title;
    content.querySelector('[data-pick="actor"]')?.addEventListener("change", ev => { this.actorId = ev.currentTarget.value; this.render(); });
    content.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", ev => { ev.preventDefault(); this.act(b.dataset.act, b).catch(e => console.error("WildCard | loot", e)); }));
    if (!content._wcDrop) {
      content._wcDrop = true;
      content.addEventListener("dragover", ev => ev.preventDefault());
      content.addEventListener("drop", ev => this.onDrop(ev).catch(e => console.error("WildCard | loot drop", e)));
    }
  }

  async act(act, el) {
    const tok = this.tok, lootActor = tok?.actor;
    if (!lootActor) return;
    const { me } = this.acting(tok);
    const base = { token: tok.uuid, by: me?.uuid };
    const row = el.closest("[data-entry]");
    if (act.startsWith("state-")) return dropOp("state", { token: tok.uuid, state: act.slice(6) });
    if (act.startsWith("kind-")) return dropOp("kind", { token: tok.uuid, kind: act.slice(5) });
    switch (act) {
      case "take": return dropOp("take", { ...base, entry: row.dataset.entry, qty: Math.round(Number(row.querySelector(".wc-stash-qty")?.value) || 1) });
      case "takeAll": return dropOp("takeAll", base);
      case "takeMoney": { const n = await askNumber(`Take ${moneyName()}`, `How much? (${money(lootActor)} there)`, money(lootActor)); return n ? dropOp("takeMoney", { ...base, amount: n }) : null; }
      case "putMoney": { const have = money(me); if (!have) return ui.notifications.warn(`WildCard: ${me.name} has no ${moneyName()}.`); const n = await askNumber(`Leave ${moneyName()}`, `How much? (${me.name} has ${have})`, have, ""); return n ? dropOp("putMoney", { ...base, amount: n }) : null; }
      case "remove": return dropOp("remove", { token: tok.uuid, entry: row.dataset.entry });
      case "addMoney": { const n = Math.round(Number(this.element.querySelector("[data-add-money]")?.value) || 0); return n ? dropOp("addMoney", { token: tok.uuid, amount: n }) : null; }
      case "unmark": await setLootable(tok, false); return this.close();
      case "toStash": return dropOp("toStash", { token: tok.uuid, stash: this.element.querySelector("[data-stash]")?.value });
      case "imgs": {
        const cur = lootInfo(tok).imgs ?? {};
        const f = (k, l) => `<div class="form-group"><label>${l}</label><div class="form-fields"><input type="text" name="${k}" value="${esc(cur[k] ?? "")}" placeholder="${esc(IMG.chest)}"></div></div>`;
        const imgs = await DialogV2.prompt({ window: { title: "Chest images" }, position: { width: 520 }, rejectClose: false,
          content: `<p class="wc-hint">An image path for each state (leave blank to keep the token's image).</p>${f("closed", "Closed")}${f("open", "Open")}${f("locked", "Locked")}`,
          ok: { label: "Save", callback: (e, b) => Object.fromEntries(["closed", "open", "locked"].map(k => [k, b.form.elements[k].value.trim() || null])) } });
        return imgs ? dropOp("imgs", { token: tok.uuid, imgs }) : null;
      }
    }
  }

  async onDrop(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(ev);
    return dropOnLoot(this.tok, data);
  }
}

/** Open the loot window for a token (refused for a player too far away or a locked chest). */
export function openLoot(tok) {
  const info = lootInfo(tok);
  if (info?.kind === "merchant") {
    if (!lootOn("merchants")) return false;
    import("./merchant.js").then(m => m.openShop(tok)).catch(e => console.error("WildCard | shop", e));
    return true;
  }
  if (!info || !lootOn(ON)) return false;
  if (!game.user.isGM) {
    const mine = game.actors.filter(a => a.type === "character" && actsFor(game.user, a) && tokensOf(tok.parent, a).length);
    if (!mine.some(a => near(tok.parent, a, tok, game.user))) { ui.notifications.warn(`WildCard: move within ${setting("lootRange", 1)} square${setting("lootRange", 1) === 1 ? "" : "s"} of ${nameOf(tok)} to search it.`); return true; }
    if (info.state === "locked") { ui.notifications.warn(`WildCard: ${nameOf(tok)} is locked.`); return true; }
    if (info.kind === "chest" && info.state === "closed") dropOp("open", { token: tok.uuid, by: mine.find(a => near(tok.parent, a, tok, game.user))?.uuid });
  }
  let w = windows.get(tok.uuid);
  if (!w) { w = new LootWindow(tok); windows.set(tok.uuid, w); }
  w.render({ force: true });
  return true;
}

/** Something dropped on a loot drop (its token or its window). */
async function dropOnLoot(tok, data) {
  if (!tok || data?.type !== "Item" || !data.uuid) return;
  const info = lootInfo(tok);
  if (!info) return;
  const item = await fromUuid(data.uuid);
  if (!item || !isGiveable(item)) return ui.notifications.warn("WildCard: only weapons, armor, shields, gear and consumables can be left here.");
  const owner = item.parent?.documentName === "Actor" ? item.parent : null;
  if (!owner) {
    if (!game.user.isGM) return ui.notifications.warn("WildCard: only the GM adds new things to loot.");
    const d = item.inCompendium ? game.items.fromCompendium(item, { clearFolder: true }) : item.toObject();
    delete d._id;
    return dropOp("addTo", { token: tok.uuid, data: d, qty: Number(item.system.quantity ?? 1) || 1 });
  }
  if (!actsFor(game.user, owner)) return ui.notifications.warn(`WildCard: you can only leave your own character's gear, not ${owner.name}'s.`);
  if (info.kind === "foe" && !game.user.isGM) return ui.notifications.warn("WildCard: you can't put things on a fallen foe.");
  const have = qtyOf(item);
  if (have < 1) return ui.notifications.warn(`WildCard: ${owner.name} has no ${item.name} left.`);
  const qty = have > 1 ? await askNumber(item.name, `How many of the ${have}?`, have) : 1;
  if (!qty) return;
  return game.user.isGM ? dropOp("moveTo", { token: tok.uuid, by: owner.uuid, item: item.id, qty }) : dropOp("put", { token: tok.uuid, by: owner.uuid, item: item.id, qty });
}

/** Items dropped on the map: onto a loot drop or chest, or onto empty ground (a new loot drop). Other tokens are left alone. */
function onDropCanvas(cnv, data) {
  if (!(lootOn(ON) || (game.user.isGM && lootOn("merchants"))) || data?.type !== "Item" || !data.uuid) return;
  if (!lootOn(ON)) {
    // Merchants only: the GM dropping an item onto a merchant adds it to the stock; nothing else happens on the map.
    const shop = canvas.tokens.placeables.find(t => t.bounds?.contains(data.x, data.y) && lootInfo(t.document)?.kind === "merchant");
    if (!shop) return;
    dropOnLoot(shop.document, data);
    return false;
  }
  const at = canvas.tokens.placeables.filter(t => t.bounds?.contains(data.x, data.y));
  const dropTok = at.find(t => { const i = lootInfo(t.document); return i && i.kind !== "foe" && (i.kind !== "merchant" || game.user.isGM); });
  if (dropTok) { dropOnLoot(dropTok.document, data); return false; }
  if (at.length) return;
  (async () => {
    const item = await fromUuid(data.uuid);
    if (!item || !isGiveable(item)) return;
    const owner = item.parent?.documentName === "Actor" ? item.parent : null;
    const scene = canvas.scene;
    if (!owner) {
      if (!game.user.isGM) return;
      const d = item.inCompendium ? game.items.fromCompendium(item, { clearFolder: true }) : item.toObject();
      delete d._id;
      return dropOp("makeDrop", { scene: scene.id, x: data.x, y: data.y, entries: [{ data: d, qty: Number(item.system.quantity ?? 1) || 1 }] });
    }
    if (!actsFor(game.user, owner)) return ui.notifications.warn(`WildCard: you can only drop your own character's gear, not ${owner.name}'s.`);
    if (!game.user.isGM && !setting("mapDrop", false)) return ui.notifications.warn("WildCard: dropping gear on the map is turned off.");
    if (!game.user.isGM && !near(scene, owner, { x: data.x, y: data.y, width: 0, height: 0 }, game.user)) return ui.notifications.warn(`WildCard: drop it within ${setting("lootRange", 1)} square${setting("lootRange", 1) === 1 ? "" : "s"} of ${owner.name}.`);
    const have = qtyOf(item);
    if (have < 1) return ui.notifications.warn(`WildCard: ${owner.name} has no ${item.name} left.`);
    const qty = have > 1 ? await askNumber(item.name, `Drop how many of the ${have}?`, have) : 1;
    if (!qty) return;
    return game.user.isGM ? dropOp("dropFrom", { scene: scene.id, x: data.x, y: data.y, by: owner.uuid, item: item.id, qty })
      : dropOp("drop", { scene: scene.id, x: data.x, y: data.y, by: owner.uuid, item: item.id, qty });
  })().catch(e => console.error("WildCard | map drop", e));
  return false;
}

/** The GM's token HUD button: mark an NPC token lootable, or open a loot token's window. */
function onTokenHUD(hud, html) {
  if (!game.user.isGM || !(lootOn(ON) || lootOn("merchants"))) return;
  const tok = hud.object?.document;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const col = root?.querySelector(".col.right");
  if (!tok?.actor || !col) return;
  const info = lootInfo(tok);
  if (!info && tok.actor.type !== "npc") return;
  if (isDropBase(tok.actor) && !info) return;
  const add = (cls, icon, tip, active, fn) => {
    col.insertAdjacentHTML("beforeend", `<button type="button" class="control-icon ${cls}${active ? " active" : ""}" data-tooltip="${tip}">${fa(icon)}</button>`);
    col.querySelector(`.${cls}`).addEventListener("click", ev => { ev.preventDefault(); fn().catch?.(e => console.error("WildCard | HUD", e)); });
  };
  if (info) {
    const shop = info.kind === "merchant";
    if (shop ? lootOn("merchants") : lootOn(ON)) add("wc-loot-hud", shop ? "store" : "sack-dollar", shop ? "Open the shop (WildCard)" : "Open its loot (WildCard)", true, async () => openLoot(tok));
    return;
  }
  if (lootOn(ON)) add("wc-loot-hud", "sack-dollar", "Make lootable (WildCard)", false, async () => {
    await setLootable(tok, true);
    hud.render();
    ui.notifications.info(`WildCard: ${tok.name} can now be searched. Players double-click it within range.`);
  });
  if (lootOn("merchants")) add("wc-shop-hud", "store", "Make a merchant (WildCard)", false, async () => {
    await setLootable(tok, true, "merchant", { markup: 100, sell: 50, unlimited: false, shownTo: [] });
    hud.render();
    ui.notifications.info(`WildCard: ${tok.name} is now a merchant selling the gear it carries. Players double-click it within range.`);
  });
}

export function registerMapLoot() {
  Hooks.on("dropCanvasData", onDropCanvas);
  Hooks.on("renderTokenHUD", (hud, html) => { try { onTokenHUD(hud, html); } catch (e) { console.error("WildCard | loot HUD", e); } });
  // Open loot windows follow changes to their token's contents.
  const refresh = () => { for (const [uuid, w] of windows) { if (!w.rendered) continue; if (!w.tok || !lootInfo(w.tok)) { w.close(); windows.delete(uuid); } else w.render(); } };
  const later = foundry.utils.debounce(refresh, 50);
  for (const h of ["createItem", "updateItem", "deleteItem", "updateActor", "updateToken", "deleteToken"]) Hooks.on(h, () => { if (windows.size) later(); });
  Hooks.once("ready", wrapDoubleClick);
}

const CLICK_TARGET = "foundry.canvas.placeables.Token.prototype._onClickLeft2";

/** A double-click on a loot token: true if WildCard handled it, so the token's own double-click (its sheet) doesn't run. */
function lootDoubleClick(token, event) {
  try {
    const info = lootInfo(token.document);
    const on = !!info && lootOn(info.kind === "merchant" ? "merchants" : ON);
    const sheetWanted = game.user.isGM && (info?.kind === "foe" || event?.altKey);
    if (on && !sheetWanted && openLoot(token.document)) return true;
    // Switched off: a loot token or merchant still carries the Limited permission it was given, so a player's double-click
    // would show its limited sheet. Do nothing instead.
    if (info && !on && !game.user.isGM) return true;
  } catch (e) { console.error("WildCard | loot double-click", e); }
  return false;
}

/** Wrapped with libWrapper when it is installed, so other modules can wrap it too; without it, patched once directly. */
function wrapDoubleClick() {
  const T = foundry.canvas.placeables.Token.prototype;
  const orig = T._onClickLeft2;
  if (!orig) return;
  if (globalThis.libWrapper) {
    try {
      libWrapper.register(ID, CLICK_TARGET, function (wrapped, event, ...args) { return lootDoubleClick(this, event) ? undefined : wrapped(event, ...args); }, "MIXED");
      return;
    } catch (e) { console.warn("WildCard | libWrapper couldn't wrap the token double-click; patching it directly", e); }
  }
  if (orig.wcLoot) return;
  const wrapped = function (event, ...args) { return lootDoubleClick(this, event) ? undefined : orig.call(this, event, ...args); };
  wrapped.wcLoot = true;
  T._onClickLeft2 = wrapped;
}
