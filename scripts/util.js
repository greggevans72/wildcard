export const ID = "wildcard";
/** The name to show for an actor: an unlinked token's actor goes by its token's name (Goblin (2), or whatever the GM renamed it). */
export const nameOf = a => (a?.isToken ? a.token?.name || a.name : a?.name) ?? "";
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * Resolve a UUID to its actor. A card's saved `actorUuid`/`targetUuid` can point at either a Token document or an
 * Actor document (unlinked vs. linked actors), so every caller needs the same "unwrap to .actor if there is one"
 * step; this was duplicated across cards.js, fear.js and tables.js with slightly different error handling. Never
 * throws: a bad UUID or a deleted document resolves to null like a normal "not found".
 */
export async function actorFromUuid(uuid) {
  if (!uuid) return null;
  try { const doc = await fromUuid(uuid); return doc?.actor ?? doc ?? null; } catch { return null; }
}

/** Sum of a mods array's `value`s (GM adjustments, situational mods, etc). Shared by cards.js and damage.js. */
export const modSum = mods => (mods ?? []).reduce((n, m) => n + (Number(m.value) || 0), 0);

/** "+2" / "-1" / "0" for a mod value. Shared by cards.js and damage.js. */
export const sign = n => (n > 0 ? "+" : "") + n;

/** Synchronous actor lookup for a UUID already resolvable on the client (e.g. a targeted token). Unlike
 * actorFromUuid, never awaits, so it's safe to call from non-async contexts. Resolves to null on any failure. */
export function actorOf(uuid) {
  let doc = null;
  try { doc = fromUuidSync(uuid); } catch { doc = null; }
  return doc?.actor ?? doc ?? null;
}

/**
 * Mark a card as rerolled, so its buttons stop working. A player rerolling a card the GM posted (a Fear check, a Stun Vigor roll)
 * can't edit that message, so the GM's client does it (socket type "supersede").
 */
export async function supersede(message) {
  try {
    if (message.isOwner) return await message.setFlag(ID, "superseded", true);
    if (game.users.activeGM) game.socket.emit(`module.${ID}`, { type: "supersede", messageId: message.id });
  } catch (e) { console.warn("WildCard | couldn't mark the old card as rerolled", e); }
}

/** A FontAwesome solid icon <i>. Shared by cards.js and damage.js. */
export const fa = n => `<i class="fa-solid fa-${n} wc-fa" aria-hidden="true"></i>`;

/** "Critical failure" badge markup, as used in outcome text. */
export const CRIT = `<span class="wc-critword"><i class="fa-solid fa-skull-crossbones wc-fa" aria-hidden="true"></i> Critical failure</span>`;

/**
 * The Benny icon is the table's own Benny art. SWADE keeps one image for character sheets and chat, and a separate pair for the 3D
 * (Dice So Nice) chip. The sheet image wins; if it is still SWADE's stock one but the 3D chip was customised, the chip is used.
 */
const STOCK = { bennyImageSheet: "systems/swade/assets/bennie.webp", bennyImage3DFront: "systems/swade/assets/benny/benny-chip-front.png" };
export function bennySrc() {
  const get = k => { try { return game.settings.get("swade", k) || ""; } catch { return ""; } };
  const sheet = get("bennyImageSheet"), chip = get("bennyImage3DFront");
  if (sheet && sheet !== STOCK.bennyImageSheet) return sheet;
  if (chip && chip !== STOCK.bennyImage3DFront) return chip;
  return sheet || chip;
}
/* ---------- The GM die ----------
   WildCard's GM mark, a d20 with a pen, for the GM corner on cards: inline SVG, added when the card is shown, since chat messages
   strip <svg>. */
const GM_DIE = "M224.4-8.2c19.6-11.1 43.6-11.1 63.1 0l192 108.8c20 11.4 32.4 32.6 32.4 55.7v215.6c0 23-12.4 44.3-32.4 55.7l-192 108.8c-19.6 11.1-43.6 11.1-63.1 0l-192-108.9C12.4 416.1 0 394.8 0 371.8V156.2c0-23 12.4-44.3 32.4-55.7zm52 73.2c-9.4-15.2-31.4-15.2-40.8 0L159 188.7l-85.4-46.3-3.8-1.6c-8.9-2.7-18.8 1.1-23.4 9.6s-2.4 18.9 4.7 24.8l3.3 2.3 83.4 45.2-74.6 120.6C55.3 356.2 61 373 75 378.4l161 61.9V480c0 11 9 20 20 20s20-9 20-20v-39.7l161-61.9c14-5.4 19.7-22.2 11.8-35l-74.7-120.6 83.4-45.2c9.7-5.3 13.3-17.4 8.1-27.1s-17.4-13.3-27.1-8.1L353 188.7zm-47 329.9-122-46.9 54.5-88.1zM404.6 348l-122 46.9 67.5-135zm-85.3-116L256 358.6 192.7 232zM308 192H203.9l52-84 52 84z";
const GM_PEN = "M352.9 21.2 308 66.1 445.9 204l44.9-44.9c13.6-13.5 21.2-31.9 21.2-51.1s-7.6-37.6-21.2-51.1l-35.7-35.7C441.6 7.6 423.2 0 404 0s-37.6 7.6-51.1 21.2M274.1 100 58.9 315.1c-10.7 10.7-18.5 24.1-22.6 38.7L.9 481.6c-2.3 8.3 0 17.3 6.2 23.4s15.1 8.5 23.4 6.2l127.8-35.5c14.6-4.1 27.9-11.8 38.7-22.6l215-215.2z";
export const gmIcon = id => `<svg class="wc-gm-svg" width="20" height="20" viewBox="0 0 512 512" aria-hidden="true" style="width:20px;height:20px;max-width:20px;max-height:20px"><defs><mask id="wc-gm-cut-${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><rect width="512" height="512" fill="#fff"/><g transform="translate(246,246) scale(.52)"><path d="${GM_PEN}" fill="#000" stroke="#000" stroke-width="150" stroke-linejoin="round"/></g></mask></defs><path fill="currentColor" mask="url(#wc-gm-cut-${id})" transform="scale(.86)" d="${GM_DIE}"/><g transform="translate(246,246) scale(.52)"><path fill="currentColor" d="${GM_PEN}"/></g></svg>`;

/**
 * The Benny icon for buttons that aren't WildCard's own markup (SWADE's roll buttons, Foundry dialogs, which only take an icon
 * class): an empty <i class="wc-benny-i"> whose picture is the CSS variable --wc-benny-img, the table's Benny art.
 * Add "wc-benny-gm" for the GM's Benny (a small "GM" tag) and "wc-benny-sm" for a smaller one beside a word (Soak).
 * setIconArt() sets the variable; main.js calls it at ready and when SWADE's Benny images change. WildCard's own cards use it
 * too (ICON.benny), so there is one Benny everywhere; a card that has its Benny as an <img class="wc-benny"> gets it when shown.
 */
export const BENNY_I = '<i class="wc-benny-i" aria-hidden="true"></i>';
export const BENNY_GM_I = '<i class="wc-benny-i wc-benny-gm" aria-hidden="true"></i>';
export const BENNY_SM_I = '<i class="wc-benny-i wc-benny-sm" aria-hidden="true"></i>';
/** The Yes and No of "Spend a Benny to reroll?" prompts (DialogV2.confirm): a Benny Reroll button, and Keep the result. */
export const BENNY_REROLL = { label: "Reroll", icon: "wc-benny-i", default: true };
export const KEEP_RESULT = { label: "Keep the result", icon: "fa-solid fa-check" };
export function setIconArt() {
  const src = bennySrc();
  if (!src) return;
  // Absolute: a relative url() in a custom property resolves against the stylesheet that uses it (modules/wildcard/styles/).
  let href = src;
  try { href = new URL(src, document.baseURI).href; } catch { /* keep as given */ }
  document.documentElement.style.setProperty("--wc-benny-img", `url("${href.replace(/"/g, "%22")}")`);
}
/** Small icon set used on card buttons. Shared by cards.js and damage.js. */
export const ICON = { benny: BENNY_I, arrow: fa("rotate-right"), aim: fa("crosshairs"), drop: fa("droplet"), burst: fa("burst"), star: fa("star") };

/**
 * One rolled number, marked when it Aced (rolled its maximum and exploded): bold, in the theme's raise colour, with a small
 * burst icon and "Aced" on hover. The icon keeps it readable without the colour.
 */
export const aceNum = (n, aced) => aced ? `<b class="wc-ace" data-tooltip="Aced">${n}${fa("burst")}</b>` : String(n);
