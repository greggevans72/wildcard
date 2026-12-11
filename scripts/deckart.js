import { ID, esc } from "./util.js";

/**
 * Action Deck art: the GM points WildCard at a folder of card pictures and the world's SWADE Action Deck (and the
 * cards of it lying in piles and hands) show those instead. Each card's own picture is saved in a flag first, so
 * "Restore" puts everything back exactly. The pictures aren't part of WildCard: the GM supplies the folder.
 * Files are matched to cards by name, not by a fixed naming scheme (see cardKey).
 */

const SUITS = { club: "clubs", clubs: "clubs", diamond: "diamonds", diamonds: "diamonds", heart: "hearts", hearts: "hearts", spade: "spades", spades: "spades" };
const FACE_RANKS = { ace: 14, a: 14, king: 13, k: 13, queen: 12, q: 12, jack: 11, j: 11 };
const IMAGE = /\.(png|webp|jpe?g|avif|svg)$/i;

/** "clubs-5", "hearts-14", "joker-red", "back" or null, from a card's name or a file's name. */
export function cardKey(text) {
  const t = String(text ?? "").toLowerCase().replace(/\.[a-z0-9]+$/, "").split(/[^a-z0-9]+/).filter(Boolean);
  if (t.includes("back")) return "back";
  if (t.includes("joker")) return t.includes("red") ? "joker-red" : t.includes("black") ? "joker-black" : null;
  const suit = t.map(x => SUITS[x]).find(Boolean);
  if (!suit) return null;
  for (const x of t) {
    if (x in FACE_RANKS) return `${suit}-${FACE_RANKS[x]}`;
    if (/^\d{1,2}$/.test(x) && +x >= 2 && +x <= 10) return `${suit}-${+x}`;
  }
  return null;
}

/** Card pictures that come with this copy of WildCard, if any (a deck-art folder next to the scripts). */
const INCLUDED = `modules/${ID}/deck-art`;
async function hasIncluded() {
  try { return (await filesIn(INCLUDED)).size > 0; } catch { return false; }
}

const actionDeck = () => game.cards.get(game.settings.get("swade", "actionDeck"));

/** The deck's piles and hands that hold cards of the deck, plus the deck itself. */
function stacksOf(deck) {
  return [deck, ...game.cards.filter(s => s.id !== deck.id && s.type !== "deck")];
}

/** Picture files in a folder, by card key. */
async function filesIn(folder) {
  const FP = foundry.applications.apps.FilePicker.implementation;
  const found = await FP.browse("data", folder);
  const byKey = new Map();
  for (const f of found.files.filter(f => IMAGE.test(f)).sort()) {
    const key = cardKey(decodeURIComponent(f.split("/").pop()));
    if (key && !byKey.has(key)) byKey.set(key, f);
  }
  return byKey;
}

/**
 * Show the folder's pictures on the Action Deck. Returns { updated, missing, back } or { error }.
 * Cards with no matching file keep what they have.
 */
export async function applyDeckArt(folder) {
  const deck = actionDeck();
  if (!deck) return { error: "This world has no Action Deck." };
  let files;
  try { files = await filesIn(String(folder ?? "").replace(/^\/+|\/+$/g, "")); } catch { return { error: "That folder can't be read." }; }
  const faceFiles = [...files.keys()].filter(k => k !== "back");
  if (!faceFiles.length) return { error: "No card pictures found there. Files need names like \"CLUBS_10\", \"hearts-ace\" or \"Red_Joker\"." };

  // A card elsewhere (the discard pile, a hand) belongs to the deck if it carries one of the deck's pictures.
  const deckPictures = new Map();
  for (const c of deck.cards) {
    const key = cardKey(c.name);
    if (key) deckPictures.set(key, new Set([c.getFlag(ID, "originalArt")?.face, c.faces[0]?.img].filter(Boolean)));
  }
  const back = files.get("back") ?? null;
  const missing = [];
  let updated = 0;
  for (const stack of stacksOf(deck)) {
    const changes = [];
    for (const c of stack.cards) {
      const key = cardKey(c.name);
      if (!key) continue;
      const own = stack.id === deck.id;
      const face = c.faces[0]?.img;
      if (!own && !c.getFlag(ID, "originalArt") && !deckPictures.get(key)?.has(face)) continue;
      const file = files.get(key);
      if (!file) { if (own) missing.push(c.name); continue; }
      const faces = c.toObject().faces;
      faces[0].img = file;
      const change = { _id: c.id, faces, "flags.wildcard.originalArt": c.getFlag(ID, "originalArt") ?? { face, back: c.back?.img ?? null } };
      if (back) change["back.img"] = back;
      changes.push(change);
    }
    if (changes.length) { await stack.updateEmbeddedDocuments("Card", changes); updated += changes.length; }
  }
  if (back) {
    if (!deck.getFlag(ID, "originalDeckImg")) await deck.setFlag(ID, "originalDeckImg", deck.img);
    await deck.update({ img: back });
  }
  await game.settings.set(ID, "deckArtFolder", folder);
  await syncSwitch(true);
  return { updated, missing, back: !!back };
}

/** Put every card, and the deck's own picture, back as they were. Returns how many cards were restored. */
export async function restoreDeckArt() {
  const deck = actionDeck();
  if (!deck) return 0;
  let restored = 0;
  for (const stack of stacksOf(deck)) {
    const changes = [];
    for (const c of stack.cards) {
      const o = c.getFlag(ID, "originalArt");
      if (!o) continue;
      const faces = c.toObject().faces;
      faces[0].img = o.face;
      changes.push({ _id: c.id, faces, "back.img": o.back ?? c.back?.img, "flags.wildcard.-=originalArt": null });
    }
    if (changes.length) { await stack.updateEmbeddedDocuments("Card", changes); restored += changes.length; }
  }
  const img = deck.getFlag(ID, "originalDeckImg");
  if (img) { await deck.update({ img }); await deck.unsetFlag(ID, "originalDeckImg"); }
  await syncSwitch(false);
  return restored;
}

let syncing = false;
/** Show the on/off switch as it really is, without the switch's own handler running. */
async function syncSwitch(on) {
  if (game.settings.get(ID, "deckArtOn") === on) return;
  syncing = true;
  try { await game.settings.set(ID, "deckArtOn", on); } finally { syncing = false; }
}

const isUsingArt = () => !!actionDeck()?.cards.some(c => c.getFlag(ID, "originalArt"));

/** The switch was flipped: the active GM's client puts the art on or takes it off. */
async function onSwitch(on) {
  if (syncing || !game.user.isActiveGM || !actionDeck()) return;
  if (on) {
    const folder = game.settings.get(ID, "deckArtFolder") || INCLUDED;
    const r = await applyDeckArt(folder);
    if (r.error) { ui.notifications.warn(`WildCard: ${r.error}`); await syncSwitch(false); }
  } else await restoreDeckArt();
}

const ApplicationV2 = foundry.applications.api.ApplicationV2;

class DeckArtMenu extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "wildcard-deck-art", classes: ["wildcard"], tag: "div",
    window: { title: "WildCard: Action Deck art", icon: "fa-solid fa-diamond" },
    position: { width: 560, height: "auto" }
  };

  async _renderHTML() {
    const folder = game.settings.get(ID, "deckArtFolder");
    const flagged = actionDeck()?.cards.some(c => c.getFlag(ID, "originalArt"));
    const included = await hasIncluded();
    return `<div style="padding:10px;display:flex;flex-direction:column;gap:10px">
      <p style="margin:0;opacity:0.85">Show your own pictures on the Action Deck: the turn banner, chat, hands and the discard pile all follow. Put the pictures in a folder in your Foundry data and choose it here. Files are matched to cards by name, for example <i>CLUBS_10</i>, <i>hearts-ace</i>, <i>Red_Joker</i>, and one with <i>back</i> in its name is used as the card back.</p>
      <label style="display:flex;gap:8px;align-items:center"><b style="flex:0 0 auto">Folder</b>
        <input type="text" name="folder" value="${esc(folder)}" placeholder="worlds/my-world/assets/action-deck" style="flex:1 1 auto">
        <button type="button" data-browse title="Browse"><i class="fa-solid fa-folder-open"></i></button></label>
      <p data-msg style="margin:0;min-height:1.4em"></p>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
        ${included ? `<button type="button" class="wc-qm-btn wc-qm-save" data-included><i class="fa-solid fa-diamond"></i> Use the included art</button>` : ""}
        <button type="button" data-restore${flagged ? "" : " disabled"}><i class="fa-solid fa-rotate-left"></i> Restore original art</button>
        <button type="button" class="wc-qm-btn wc-qm-save" data-apply><i class="fa-solid fa-check"></i> Use these pictures</button></div>
      <p style="margin:0;opacity:0.7;font-size:0.92em">Each card's original picture is kept, so Restore puts it back exactly. Old chat messages keep the picture they were made with.</p></div>`;
  }

  _replaceHTML(result, content) {
    content.innerHTML = result;
    const input = content.querySelector("[name=folder]");
    const msg = content.querySelector("[data-msg]");
    const say = (text, bad = false) => { msg.textContent = text; msg.style.color = bad ? "#e0603c" : ""; };
    content.querySelector("[data-browse]").onclick = () => {
      new foundry.applications.apps.FilePicker.implementation({ type: "folder", current: input.value, callback: p => { input.value = p; } }).render(true);
    };
    content.querySelector("[data-apply]").onclick = async () => {
      say("Working...");
      report(await applyDeckArt(input.value.trim()));
    };
    const report = r => {
      if (r.error) return say(r.error, true);
      say(`${r.updated} cards updated${r.back ? ", card back too" : ", no card back found"}${r.missing.length ? `. No picture for: ${r.missing.join(", ")}.` : "."}`);
      content.querySelector("[data-restore]").disabled = false;
    };
    const incl = content.querySelector("[data-included]");
    if (incl) incl.onclick = async () => { say("Working..."); input.value = INCLUDED; report(await applyDeckArt(INCLUDED)); };
    content.querySelector("[data-restore]").onclick = async () => {
      const n = await restoreDeckArt();
      say(`${n} cards restored.`);
      content.querySelector("[data-restore]").disabled = true;
    };
  }
}

export function registerDeckArt() {
  game.settings.register(ID, "deckArtFolder", { scope: "world", config: false, type: String, default: "" });
  game.settings.register(ID, "deckArtOn", {
    name: "Action Deck art",
    hint: "On (the default): the Action Deck shows WildCard's own card art, or the folder you chose under Choose pictures. Off: the original cards come back. Nothing is lost either way.",
    scope: "world", config: true, type: Boolean, default: true, onChange: onSwitch
  });
  // The switch decides: when a world loads with it on (the default) and the deck still has its own pictures, the active GM's
  // client puts the art on; with it off and the art still on the deck, it takes it off.
  const sync = async () => {
    if (!game.user.isActiveGM || !actionDeck()) return;
    const want = game.settings.get(ID, "deckArtOn");
    if (want === isUsingArt()) return;
    await onSwitch(want);
  };
  if (game.ready) sync(); else Hooks.once("ready", sync);
  game.settings.registerMenu(ID, "deckArtMenu", {
    name: "Action Deck art folder",
    label: "Choose pictures",
    hint: "Show your own card pictures on the SWADE Action Deck. You choose the folder; the original art can be put back at any time.",
    icon: "fa-solid fa-diamond", type: DeckArtMenu, restricted: true
  });
}
