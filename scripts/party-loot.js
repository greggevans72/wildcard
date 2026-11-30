import { ID, esc, fa } from "./util.js";
import { lootOn, isGiveable, isPerson, money, moneyName, actsFor, transferData, receive, takeFrom, STACKABLE, same, queued, qtyOf } from "./loot-core.js";

/**
 * Party Loot: named stashes of items and money (switch "partyLoot", off by default). The first stash is called "Party Loot".
 *
 * Stashes live in a hidden world setting ("stashes": {list: [{id, name, open, shownTo: [userIds], items: [{id, data, qty}], money}]}),
 * not in actors, so nothing is added to the Actors list and nobody needs ownership. Only the GM can write world settings, so every
 * change runs on the active GM's client, one at a time (`queued`). Players ask through the socket (type "stash"; only the player
 * operations take, takeMoney, put, putMoney and split are accepted from the socket; everything else is GM-only and local).
 *
 * The GM makes, renames and deletes stashes, fills them (drag from any sheet: moves it; from a compendium or the Items sidebar:
 * copies), loots selected tokens into one, opens or closes them and shows them to chosen players (the window pops up on their
 * screens; an Actors-sidebar button reopens it). Players take items and money for the character they act for, put their own gear
 * and money in, and share the money evenly. Takes and shares post a card with a GM Undo.
 */
const KEY = "stashes";
const ON = "partyLoot";
const SOCKET = `module.${ID}`;
const { DialogV2 } = foundry.applications.api;
const PLAYER_OPS = ["take", "takeMoney", "put", "putMoney", "split"];

/* ---------- State ---------- */
export function stashes() {
  let v = {};
  try { v = game.settings.get(ID, KEY) ?? {}; } catch { /* not registered */ }
  return foundry.utils.deepClone(Array.isArray(v.list) ? v.list : []).map(s => ({ id: s.id, name: s.name ?? "Stash", open: s.open !== false, shownTo: [...(s.shownTo ?? [])], items: s.items ?? [], money: Math.max(0, Number(s.money) || 0) }));
}
const save = list => game.settings.set(ID, KEY, { list });
const canSee = (s, user) => user.isGM || s.shownTo.includes(user.id);
/** The stashes this user sees (the GM all). */
export const visibleStashes = (user = game.user) => stashes().filter(s => canSee(s, user));

/** Add `qty` of creation data to a stash: gear and consumables stack (same rule as on sheets); weapons and armor stay separate. */
function stashAdd(s, data, qty) {
  const hit = STACKABLE.includes(data.type) && s.items.find(e => same(e.data, data));
  if (hit) hit.qty += qty;
  else s.items.push({ id: foundry.utils.randomID(), data, qty });
}
/**
 * Add items and money to a stash directly. Only for code already running inside the GM's `queued` chain (map-loot's "Send all to
 * stash"): going through `stashOp` from there would wait on the queue it is running in, and the queue would never move again.
 */
export async function addToStashDirect(stashId, entries, cashIn = 0) {
  const list = stashes();
  const s = list.find(x => x.id === stashId);
  if (!s) return null;
  for (const e of entries) stashAdd(s, e.data, e.qty);
  s.money += Math.max(0, Math.round(Number(cashIn) || 0));
  await save(list);
  return s;
}
const label = (name, qty) => `${qty > 1 ? `${qty} × ` : ""}${esc(name)}`;
const cash = n => `${n} ${esc(moneyName())}`;

/* ---------- Cards ---------- */
async function post(title, line, undo = null) {
  const btn = undo ? `<div class="wc-actions"><button type="button" class="wc-secondary" data-wc-stash-undo>${fa("rotate-left")} Undo (GM)</button></div>` : "";
  return ChatMessage.create({ speaker: { alias: "Party Loot" }, content: `<div class="wc-card wc-note wc-stash"><strong>${esc(title)}</strong><span class="wc-sub">${line}</span>${btn}</div>`,
    flags: undo ? { [ID]: { stashUndo: undo } } : {} });
}

/* ---------- Doing things (active GM's client) ---------- */

/** Ask for a stash operation: the GM does it here; a player sends it to the active GM. */
export function stashOp(op, data = {}) {
  const payload = { type: "stash", op, ...data, userId: game.user.id };
  if (game.user.isGM) return executeStash(payload);
  if (!PLAYER_OPS.includes(op)) return;
  if (!game.users.activeGM) return ui.notifications.warn("WildCard: a GM must be online for that.");
  game.socket.emit(SOCKET, payload);
}

/** Socket payloads from players: only the player operations, every field coerced. */
export function sanitizeStashPayload(d) {
  if (!d || d.type !== "stash" || !PLAYER_OPS.includes(d.op)) return null;
  const str = v => (typeof v === "string" && v ? v : null);
  const int = v => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : 0; };
  return { type: "stash", op: d.op, stash: str(d.stash), entry: str(d.entry), item: str(d.item), by: str(d.by), userId: str(d.userId),
    qty: int(d.qty), amount: int(d.amount), recipients: Array.isArray(d.recipients) ? d.recipients.filter(r => typeof r === "string").slice(0, 20) : [] };
}

export function executeStash(d) {
  return queued(async () => {
    const user = game.users.get(d.userId);
    if (!user) return;
    if (!user.isGM && !lootOn(ON)) return;
    const list = stashes();
    const s = list.find(x => x.id === d.stash);
    if (user.isGM && GM_OPS[d.op]) return GM_OPS[d.op](list, s, d);
    if (!s || !canSee(s, user) || (!s.open && !user.isGM)) return;
    const actor = d.by ? await actorOf(d.by) : null;
    switch (d.op) {
      case "take": {
        const e = s.items.find(x => x.id === d.entry);
        if (!e || !isPerson(actor) || !actsFor(user, actor)) return;
        const n = Math.min(Math.max(1, d.qty), e.qty);
        if (n < 1) return;
        await receive(actor, foundry.utils.deepClone(e.data), n);
        e.qty -= n;
        if (e.qty <= 0) s.items = s.items.filter(x => x !== e);
        await save(list);
        return post("Taken", `${esc(actor.name)} takes <b>${label(e.data.name, n)}</b> from ${esc(s.name)}.`, { kind: "item", stash: s.id, actor: actor.uuid, data: e.data, qty: n });
      }
      case "takeMoney": {
        if (!isPerson(actor) || !actsFor(user, actor)) return;
        const n = Math.min(Math.max(0, d.amount), s.money);
        if (n < 1) return;
        await actor.update({ "system.details.currency": money(actor) + n });
        s.money -= n;
        await save(list);
        return post("Money taken", `${esc(actor.name)} takes <b>${cash(n)}</b> from ${esc(s.name)}.`, { kind: "money", stash: s.id, actor: actor.uuid, amount: n });
      }
      case "put": {
        const item = actor?.items.get(d.item);
        if (!item || !isGiveable(item) || !actsFor(user, actor)) return;
        // A used-up item (quantity 0) has nothing to put in.
        const n = Math.min(Math.max(1, d.qty), qtyOf(item));
        if (n < 1) return;
        stashAdd(s, transferData(item, n), n);
        await takeFrom(item, n);
        await save(list);
        return post("Put in a stash", `${esc(actor.name)} puts <b>${label(item.name, n)}</b> in ${esc(s.name)}.`);
      }
      case "putMoney": {
        if (!isPerson(actor) || !actsFor(user, actor)) return;
        const n = Math.min(Math.max(0, d.amount), money(actor));
        if (n < 1) return;
        await actor.update({ "system.details.currency": money(actor) - n });
        s.money += n;
        await save(list);
        return post("Put in a stash", `${esc(actor.name)} puts <b>${cash(n)}</b> in ${esc(s.name)}.`);
      }
      case "split": {
        const who = (await Promise.all(d.recipients.map(actorOf))).filter(a => a?.type === "character");
        if (!who.length || !(user.isGM || who.some(a => actsFor(user, a)))) return;
        const each = Math.floor(s.money / who.length);
        if (each < 1) return;
        for (const a of who) await a.update({ "system.details.currency": money(a) + each });
        s.money -= each * who.length;
        await save(list);
        return post("Money shared", `${esc(s.name)}'s money is shared evenly: <b>${cash(each)}</b> each to ${who.map(a => esc(a.name)).join(", ")}${s.money ? `. ${cash(s.money)} is left in the stash` : ""}.`,
          { kind: "split", stash: s.id, actors: who.map(a => a.uuid), amount: each });
      }
    }
  });
}

async function actorOf(uuid) {
  try { const doc = await fromUuid(uuid); return doc?.actor ?? doc ?? null; } catch { return null; }
}

/** GM-only operations (never accepted from the socket). */
const GM_OPS = {
  async create(list, s, d) {
    const n = { id: foundry.utils.randomID(), name: String(d.name || "Party Loot").slice(0, 60), open: true, shownTo: [], items: [], money: 0 };
    list.push(n);
    await save(list);
    return n.id;
  },
  async rename(list, s, d) { if (s && d.name) { s.name = String(d.name).slice(0, 60); await save(list); } },
  async remove(list, s, d) {
    if (!s) return;
    const to = d.moveTo ? list.find(x => x.id === d.moveTo && x.id !== s.id) : null;
    if (to) { for (const e of s.items) stashAdd(to, e.data, e.qty); to.money += s.money; }
    else if (s.items.length || s.money) return ui.notifications.warn("WildCard: empty that stash first, or move its contents to another one.");
    await save(list.filter(x => x.id !== s.id));
  },
  async toggle(list, s) { if (s) { s.open = !s.open; await save(list); } },
  async show(list, s, d) { if (s) { s.shownTo = [...new Set(d.users ?? [])]; await save(list); } },
  async add(list, s, d) { if (s && d.data) { stashAdd(s, d.data, Math.max(1, Math.round(Number(d.qty) || 1))); await save(list); } },
  async addMoney(list, s, d) { if (s) { s.money = Math.max(0, s.money + Math.round(Number(d.amount) || 0)); await save(list); } },
  async drop(list, s, d) { if (s) { s.items = s.items.filter(e => e.id !== d.entry); await save(list); } },
  async move(list, s, d) {
    const to = list.find(x => x.id === d.moveTo);
    const e = s?.items.find(x => x.id === d.entry);
    if (!to || !e || to === s) return;
    const n = Math.min(Math.max(1, Math.round(Number(d.qty) || e.qty)), e.qty);
    stashAdd(to, foundry.utils.deepClone(e.data), n);
    e.qty -= n;
    if (e.qty <= 0) s.items = s.items.filter(x => x !== e);
    await save(list);
  },
  /** Everything physical and all money from the selected tokens' actors goes into the stash. */
  async lootTokens(list, s, d) {
    if (!s) return;
    const lines = [];
    for (const uuid of d.actors ?? []) {
      const a = await actorOf(uuid);
      if (!isPerson(a)) continue;
      const items = a.items.filter(i => isGiveable(i) && qtyOf(i) >= 1);
      const cashHere = money(a);
      if (!items.length && !cashHere) continue;
      for (const i of items) { const q = Number(i.system.quantity ?? 1); stashAdd(s, transferData(i, q), q); }
      if (items.length) await a.deleteEmbeddedDocuments("Item", items.map(i => i.id));
      if (cashHere) { s.money += cashHere; await a.update({ "system.details.currency": 0 }); }
      lines.push(`${esc(a.name)}: ${[...items.map(i => label(i.name, Number(i.system.quantity ?? 1))), ...(cashHere ? [cash(cashHere)] : [])].join(", ")}`);
    }
    await save(list);
    if (lines.length) return post("Looted", `Into ${esc(s.name)}: ${lines.join("; ")}.`);
    ui.notifications.info("WildCard: the selected tokens carry nothing to loot.");
  }
};

/** The GM takes back a Take or a Share. */
async function undoStash(message) {
  const rec = message.getFlag(ID, "stashUndo");
  if (!rec || rec.done || !game.user.isGM) return;
  return queued(async () => {
    const list = stashes();
    const s = list.find(x => x.id === rec.stash);
    if (!s) return ui.notifications.warn("WildCard: that stash is gone.");
    if (rec.kind === "item") {
      const a = await actorOf(rec.actor);
      const mine = a?.items.find(i => same(i, rec.data) && Number(i.system.quantity ?? 1) >= rec.qty);
      if (!mine) return ui.notifications.warn(`WildCard: ${a?.name ?? "That character"} no longer has ${rec.data.name} to give back.`);
      await takeFrom(mine, rec.qty);
      stashAdd(s, rec.data, rec.qty);
    } else {
      const who = (await Promise.all((rec.kind === "split" ? rec.actors : [rec.actor]).map(actorOf))).filter(Boolean);
      if (who.some(a => money(a) < rec.amount)) return ui.notifications.warn("WildCard: someone no longer has that money.");
      for (const a of who) await a.update({ "system.details.currency": money(a) - rec.amount });
      s.money += rec.amount * who.length;
    }
    await save(list);
    const content = message.content.replace(/<div class="wc-actions">[\s\S]*?<\/div>/, `<p class="wc-hint">Undone by the GM.</p>`);
    await message.update({ content, [`flags.${ID}.stashUndo.done`]: true });
  });
}

/* ---------- Dialogs ---------- */
async function askNumber(title, labelText, max, value = max) {
  const r = await DialogV2.prompt({ window: { title }, position: { width: 340 }, rejectClose: false,
    content: `<div class="form-group"><label>${esc(labelText)}</label><div class="form-fields"><input type="number" name="n" value="${value}" min="1" ${max ? `max="${max}"` : ""} step="1"></div></div>`,
    ok: { label: "OK", callback: (e, b) => Math.round(Number(b.form.elements.n.value) || 0) } });
  if (!r || r < 1 || (max && r > max)) return 0;
  return r;
}
async function askText(title, value = "") {
  return DialogV2.prompt({ window: { title }, position: { width: 360 }, rejectClose: false,
    content: `<div class="form-group"><label>Name</label><div class="form-fields"><input type="text" name="t" value="${esc(value)}" autofocus></div></div>`,
    ok: { label: "OK", callback: (e, b) => String(b.form.elements.t.value ?? "").trim() } });
}
async function askChoice(title, text, options) {
  return DialogV2.prompt({ window: { title }, position: { width: 380 }, rejectClose: false,
    content: `<p>${text}</p><div class="form-group"><div class="form-fields"><select name="c">${options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select></div></div>`,
    ok: { label: "OK", callback: (e, b) => b.form.elements.c.value } });
}

/* ---------- The window ---------- */
const ApplicationV2 = foundry.applications.api.ApplicationV2;

export class StashApp extends ApplicationV2 {
  static instance = null;
  static DEFAULT_OPTIONS = {
    id: "wildcard-stashes", classes: ["wildcard", "wc-stash-app"], tag: "div",
    window: { title: "Party Loot", icon: "fa-solid fa-sack-dollar", resizable: true },
    position: { width: 640, height: "auto" }
  };

  static async open(stashId = null) {
    if (!lootOn(ON)) return;
    // The first time the GM opens it, a stash called "Party Loot" is ready (generic enough for any setting).
    if (game.user.isGM && !stashes().length) stashId = await stashOp("create", { name: "Party Loot" });
    StashApp.instance ??= new StashApp();
    if (stashId) StashApp.instance.stashId = stashId;
    StashApp.instance.render({ force: true });
    return StashApp.instance;
  }

  stashId = null;
  actorId = null;

  get stash() {
    const list = visibleStashes();
    if (!list.find(s => s.id === this.stashId)) this.stashId = list[0]?.id ?? null;
    return list.find(s => s.id === this.stashId) ?? null;
  }

  /** The characters this user can act for (the GM: all characters, the selected token's first). */
  get acting() {
    const list = game.actors.filter(a => a.type === "character" && actsFor(game.user, a));
    if (!list.find(a => a.id === this.actorId)) {
      const sel = canvas?.tokens?.controlled?.[0]?.actor;
      this.actorId = (sel && list.find(a => a.id === sel.id)) ? sel.id : (game.user.character && list.find(a => a.id === game.user.character.id) ? game.user.character.id : list[0]?.id ?? null);
    }
    return { list, me: game.actors.get(this.actorId) ?? null };
  }

  async _renderHTML() {
    const gm = game.user.isGM;
    const all = visibleStashes();
    const s = this.stash;
    const { list, me } = this.acting;
    const btn = (act, icon, text, extra = "") => `<button type="button" class="wc-qm-btn" data-act="${act}" ${extra}>${fa(icon)} ${text}</button>`;
    if (!s) return `<div class="wc-stash"><p>${gm ? "No stashes yet." : "Nothing has been shown to you."}</p>${gm ? `<div class="wc-stash-bar">${btn("create", "plus", "New stash")}</div>` : ""}</div>`;
    const can = !!me && (s.open || gm);
    const picker = all.length > 1 || gm
      ? `<select data-pick="stash">${all.map(x => `<option value="${x.id}"${x.id === s.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>`
      : `<strong>${esc(s.name)}</strong>`;
    const acting = list.length > 1 ? `<label>Acting as <select data-pick="actor">${list.map(a => `<option value="${a.id}"${a.id === me?.id ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>`
      : me ? `<span>Acting as <b>${esc(me.name)}</b></span>` : `<span class="wc-hint">You have no character to take things for.</span>`;
    const shown = s.shownTo.map(id => game.users.get(id)?.name).filter(Boolean);
    const rows = s.items.map(e => {
      const w = Math.round((Number(e.data.system?.weight) || 0) * e.qty * 100) / 100;
      const v = Math.round((Number(e.data.system?.price) || 0) * e.qty * 100) / 100;
      return `<tr data-entry="${e.id}"><td class="wc-stash-name"><img src="${esc(e.data.img)}" width="24" height="24" alt=""> ${esc(e.data.name)}</td><td>${e.qty}</td><td>${w}</td><td>${v}</td>
        <td class="wc-stash-acts">${can ? `${e.qty > 1 ? `<input type="number" class="wc-stash-qty" value="1" min="1" max="${e.qty}" step="1">` : ""}<button type="button" class="wc-qm-btn" data-act="take">${fa("hand")} Take</button>` : ""}
        ${gm ? `<button type="button" class="wc-qm-del" data-act="move" data-tooltip="Move to another stash">${fa("right-left")}</button><button type="button" class="wc-qm-del" data-act="drop" data-tooltip="Remove from the stash">${fa("trash")}</button>` : ""}</td></tr>`;
    }).join("") || `<tr><td colspan="5" class="wc-hint">Nothing here.</td></tr>`;
    return `<div class="wc-stash">
      <div class="wc-stash-bar">${picker}
        <span class="wc-stash-state">${fa(s.open ? "lock-open" : "lock")} ${s.open ? "Open" : "Closed: look, don't take"}</span>
        ${gm ? `${btn("create", "plus", "New")}${btn("rename", "pen", "Rename")}${btn("delete", "trash", "Delete")}` : ""}</div>
      ${gm ? `<div class="wc-stash-bar">${btn("toggle", s.open ? "lock" : "lock-open", s.open ? "Close it" : "Open it")}${btn("show", "eye", "Show to players…")}${s.shownTo.length ? btn("hide", "eye-slash", "Hide") : ""}${btn("loot", "skull", "Loot selected tokens")}
        <span class="wc-hint">${shown.length ? `Shown to ${esc(shown.join(", "))}` : "Not shown to anyone"}</span></div>` : ""}
      <div class="wc-stash-bar">${acting}</div>
      <h3>${esc(moneyName())}: ${s.money}</h3>
      <div class="wc-stash-bar">${can ? btn("takeMoney", "coins", "Take…") : ""}${me && (s.open || gm) ? btn("putMoney", "piggy-bank", "Put in…") : ""}${(s.open || gm) && s.money ? btn("split", "scale-balanced", "Share evenly…") : ""}
        ${gm ? `<input type="number" data-add-money value="" placeholder="±" step="1" style="width:80px">${btn("addMoney", "plus", "Add")}` : ""}</div>
      <h3>Items</h3>
      <table class="wc-qm-table wc-stash-table"><thead><tr><th align="left">Item</th><th>Qty</th><th>Wt</th><th>Value</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <p class="wc-hint">${gm ? "Drag items in from a sheet (moves them), a compendium or the Items sidebar (copies)." : "Drag your own gear here to put it in this stash."}</p></div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    content.querySelector('[data-pick="stash"]')?.addEventListener("change", ev => { this.stashId = ev.currentTarget.value; this.render(); });
    content.querySelector('[data-pick="actor"]')?.addEventListener("change", ev => { this.actorId = ev.currentTarget.value; this.render(); });
    content.querySelectorAll("[data-act]").forEach(b => b.addEventListener("click", ev => { ev.preventDefault(); this.#act(b.dataset.act, b).catch(e => console.error("WildCard | stash", e)); }));
    if (!content._wcDrop) {
      content._wcDrop = true;
      content.addEventListener("dragover", ev => ev.preventDefault());
      content.addEventListener("drop", ev => this.#onDrop(ev).catch(e => console.error("WildCard | stash drop", e)));
    }
  }

  async #act(act, el) {
    const s = this.stash;
    const me = this.acting.me;
    const row = el.closest("[data-entry]");
    const entry = row ? s?.items.find(e => e.id === row.dataset.entry) : null;
    switch (act) {
      case "create": { const name = await askText("New stash", stashes().length ? "" : "Party Loot"); if (name) this.stashId = await stashOp("create", { name }); return this.render(); }
      case "rename": { const name = await askText("Rename stash", s.name); if (name) return stashOp("rename", { stash: s.id, name }); return; }
      case "delete": {
        const others = stashes().filter(x => x.id !== s.id);
        if (!s.items.length && !s.money) {
          const ok = await DialogV2.confirm({ window: { title: "Delete stash" }, content: `<p>Delete the empty stash <b>${esc(s.name)}</b>?</p>`, rejectClose: false });
          return ok ? stashOp("remove", { stash: s.id }) : null;
        }
        if (!others.length) return ui.notifications.warn("WildCard: empty this stash first (it's the only one, so its contents have nowhere to go).");
        const to = await askChoice("Delete stash", `<b>${esc(s.name)}</b> isn't empty. Move everything in it to:`, others.map(o => ({ value: o.id, label: o.name })));
        return to ? stashOp("remove", { stash: s.id, moveTo: to }) : null;
      }
      case "toggle": return stashOp("toggle", { stash: s.id });
      case "hide": return stashOp("show", { stash: s.id, users: [] });
      case "show": {
        const players = game.users.filter(u => !u.isGM);
        if (!players.length) return ui.notifications.info("WildCard: there are no players in this world.");
        const users = await DialogV2.prompt({ window: { title: `Show ${s.name}` }, position: { width: 360 }, rejectClose: false,
          content: `<p>Players who can see and use <b>${esc(s.name)}</b>. It opens on the screens of those connected.</p>${players.map(u => `<div><label><input type="checkbox" name="u" value="${u.id}"${s.shownTo.includes(u.id) || (!s.shownTo.length && u.active) ? " checked" : ""}> ${esc(u.name)}${u.active ? "" : " (not connected)"}</label></div>`).join("")}`,
          ok: { label: "Show", callback: (e, b) => [...b.form.querySelectorAll("input[name=u]:checked")].map(i => i.value) } });
        return users ? stashOp("show", { stash: s.id, users }) : null;
      }
      case "loot": {
        const actors = (canvas?.tokens?.controlled ?? []).map(t => t.actor).filter(a => a && a.type === "npc");
        if (!actors.length) return ui.notifications.warn("WildCard: select the NPC tokens to loot first.");
        const ok = await DialogV2.confirm({ window: { title: "Loot selected tokens" }, rejectClose: false,
          content: `<p>Move every weapon, armor, shield, gear and consumable and all ${esc(moneyName())} from ${actors.map(a => `<b>${esc(a.name)}</b>`).join(", ")} into <b>${esc(s.name)}</b>?</p>` });
        return ok ? stashOp("lootTokens", { stash: s.id, actors: actors.map(a => a.uuid) }) : null;
      }
      case "addMoney": { const n = Math.round(Number(this.element.querySelector("[data-add-money]")?.value) || 0); return n ? stashOp("addMoney", { stash: s.id, amount: n }) : null; }
      case "drop": return entry ? stashOp("drop", { stash: s.id, entry: entry.id }) : null;
      case "move": {
        const others = stashes().filter(x => x.id !== s.id);
        if (!entry || !others.length) return ui.notifications.warn("WildCard: there's no other stash to move it to.");
        const to = await askChoice(`Move ${entry.data.name}`, "Move it to:", others.map(o => ({ value: o.id, label: o.name })));
        if (!to) return;
        const qty = entry.qty > 1 ? await askNumber(`Move ${entry.data.name}`, `How many of the ${entry.qty}?`, entry.qty) : 1;
        return qty ? stashOp("move", { stash: s.id, entry: entry.id, moveTo: to, qty }) : null;
      }
      case "take": {
        if (!me || !entry) return;
        const qty = Math.round(Number(row.querySelector(".wc-stash-qty")?.value) || 1);
        return stashOp("take", { stash: s.id, entry: entry.id, qty, by: me.uuid });
      }
      case "takeMoney": { if (!me) return; const n = await askNumber(`Take ${moneyName()}`, `How much? (${s.money} there)`, s.money, s.money); return n ? stashOp("takeMoney", { stash: s.id, amount: n, by: me.uuid }) : null; }
      case "putMoney": { if (!me) return; const have = money(me); if (!have) return ui.notifications.warn(`WildCard: ${me.name} has no ${moneyName()}.`); const n = await askNumber(`Put ${moneyName()} in`, `How much? (${me.name} has ${have})`, have, ""); return n ? stashOp("putMoney", { stash: s.id, amount: n, by: me.uuid }) : null; }
      case "split": {
        const chars = game.actors.filter(a => a.type === "character" && !a.name.startsWith("ZZ_"));
        const played = chars.filter(a => game.users.some(u => !u.isGM && actsFor(u, a)));
        const ticked = new Set((played.length ? played : chars).map(a => a.uuid));
        const recipients = await DialogV2.prompt({ window: { title: `Share ${s.name}'s ${moneyName()}` }, position: { width: 380 }, rejectClose: false,
          content: `<p>${s.money} ${esc(moneyName())} shared evenly; what can't be split stays in the stash.</p>${chars.map(a => `<div><label><input type="checkbox" name="r" value="${a.uuid}"${ticked.has(a.uuid) ? " checked" : ""}> ${esc(a.name)}</label></div>`).join("")}`,
          ok: { label: "Share", callback: (e, b) => [...b.form.querySelectorAll("input[name=r]:checked")].map(i => i.value) } });
        return recipients?.length ? stashOp("split", { stash: s.id, recipients }) : null;
      }
    }
  }

  async #onDrop(ev) {
    ev.preventDefault();
    const s = this.stash;
    if (!s) return;
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(ev);
    if (data?.type !== "Item" || !data.uuid) return;
    const item = await fromUuid(data.uuid);
    if (!item || !isGiveable(item)) return ui.notifications.warn("WildCard: only weapons, armor, shields, gear and consumables go in a stash.");
    if (item.parent?.documentName === "Actor") {
      const actor = item.parent;
      if (!actsFor(game.user, actor)) return ui.notifications.warn(`WildCard: you can only put in gear from your own character, not ${actor.name}'s.`);
      if (!s.open && !game.user.isGM) return ui.notifications.warn("WildCard: that stash is closed.");
      const have = qtyOf(item);
      if (have < 1) return ui.notifications.warn(`WildCard: ${actor.name} has no ${item.name} left.`);
      const qty = have > 1 ? await askNumber(item.name, `How many of the ${have}?`, have) : 1;
      return qty ? stashOp("put", { stash: s.id, by: actor.uuid, item: item.id, qty }) : null;
    }
    if (!game.user.isGM) return ui.notifications.warn("WildCard: only the GM adds new things to a stash.");
    const d = item.inCompendium ? game.items.fromCompendium(item, { clearFolder: true }) : item.toObject();
    delete d._id;
    return stashOp("add", { stash: s.id, data: d, qty: Number(item.system.quantity ?? 1) || 1 });
  }
}

/* ---------- Wiring ---------- */
export function registerPartyLoot() {
  let seen = null;
  game.settings.register(ID, KEY, { scope: "world", config: false, type: Object, default: { list: [] },
    onChange: () => {
      const mine = new Set(visibleStashes().map(s => s.id));
      if (!game.user.isGM && lootOn(ON) && seen) {
        const fresh = [...mine].find(id => !seen.has(id));
        if (fresh) StashApp.open(fresh);
        else if (!mine.size) StashApp.instance?.close();
      }
      seen = mine;
      if (StashApp.instance?.rendered) StashApp.instance.render();
      ui.actors?.render();
    } });
  Hooks.once("ready", () => { seen = new Set(visibleStashes().map(s => s.id)); });
  // The Party Loot button on the Actors sidebar: the GM always, a player while a stash is shown to them.
  Hooks.on("renderActorDirectory", (app, html) => {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || !lootOn(ON) || root.querySelector(".wc-stash-button")) return;
    if (!game.user.isGM && !visibleStashes().length) return;
    const where = root.querySelector(".header-actions") ?? root.querySelector(".directory-header");
    if (!where) return;
    where.insertAdjacentHTML("beforeend", `<button type="button" class="wc-stash-button">${fa("sack-dollar")} Party Loot</button>`);
    where.querySelector(".wc-stash-button").addEventListener("click", ev => { ev.preventDefault(); StashApp.open(); });
  });
  // Undo on Taken and Shared cards: the GM only.
  Hooks.on("renderChatMessageHTML", (message, html) => {
    const b = html.querySelector?.("[data-wc-stash-undo]");
    if (!b) return;
    if (!game.user.isGM || message.getFlag(ID, "stashUndo")?.done) return b.closest(".wc-actions")?.remove();
    b.addEventListener("click", ev => { ev.preventDefault(); b.disabled = true; undoStash(message); });
  });
}
