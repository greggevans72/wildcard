// Turn banner: when a combat turn starts, every screen shows who acts, their action card and who is next,
// in the table theme's style. Layout and the Default look are in styles/wildcard.css, the theme looks in styles/themes.css.
import { ID, esc } from "./util.js";
import { SWADE } from "./swade.js";
import { activeTheme } from "./themes.js";

const NOTE = {
  joker: "Joker: +2 to Trait and damage rolls this round",
  shaken: "Shaken: roll Spirit to recover before you act",
  stunned: "Stunned: roll Vigor to recover"
};

// What players see instead of a hidden combatant's name, in each theme's voice.
const HIDDEN_LINE = {
  horror: "Something stirs in the dark", darkfantasy: "Something stirs in the dark", darkside: "Something stirs in the dark", heroic: "Something stirs in the dark",
  scifi: "Unknown contact", lightside: "Unknown contact", cyberpunk: "Signal unknown", western: "Someone moves in the shadows",
  supers: "Meanwhile, in the shadows", modern: "Something moves", default: "Something moves"
};

// No picture for Foundry's default art, for video (animated tokens), or for a random-image wildcard path.
const isDefaultArt = src => !src || src === CONST.DEFAULT_TOKEN || src.endsWith("mystery-man.svg")
  || src.includes("*") || /\.(webm|mp4|m4v|ogv|ogg|mov)(\?|$)/i.test(src);

/** Players see a hidden combatant veiled unless it's theirs, as in Foundry's own tracker. */
const veiledFor = (combatant, user) => !!combatant.hidden && !user.isGM && !combatant.actor?.testUserPermission(user, "OWNER");

/** First non-GM owner of a combatant's actor, preferring one who is logged in. */
function playerOf(combatant) {
  const owners = game.users.filter(u => !u.isGM && combatant.actor?.testUserPermission(u, "OWNER"));
  return owners.find(u => u.active) ?? owners[0] ?? null;
}

/** The picture for a combatant: the actor's portrait, else the token's. Null when neither is a real picture. */
function portraitOf(combatant) {
  const img = combatant.actor?.img;
  if (!isDefaultArt(img)) return { src: img, fromToken: false };
  const tok = combatant.token?.texture?.src ?? combatant.actor?.prototypeToken?.texture?.src;
  if (!isDefaultArt(tok)) return { src: tok, fromToken: true };
  return null;
}

/** The combatant whose card this one acts on: a group's followers act on their leader's card. */
const dealtOf = combatant => (combatant.group && combatant.groupLeader) || combatant;

/** The action card a combatant holds, matched in SWADE's action deck for its picture. */
function cardOf(combatant, faceDown) {
  combatant = dealtOf(combatant);
  const sys = combatant.system ?? {};
  // Until a card is dealt the card fields hold SWADE's sort numbers, and there's no initiative.
  if (combatant.initiative == null || sys.cardValue == null) return null;
  const deck = game.cards.get(game.settings.get("swade", "actionDeck"));
  const card = deck?.cards.find(c => c.value === sys.cardValue && c.system?.suit === sys.suitValue);
  const text = sys.cardString ?? "";
  if (faceDown) return { src: card?.back?.img || deck?.img || null, text: "", faceDown: true };
  return { src: card?.faces?.[0]?.img ?? null, text, faceDown: false };
}

/** Who acts after the current combatant, as this user may see it. At the end of the round nobody is known yet:
 *  SWADE deals new cards first. */
function nextOf(combat, user) {
  // SWADE skips defeated combatants and lost turns only when the tracker's skip-defeated setting is on.
  const skip = !!combat.settings?.skipDefeated;
  for (let i = combat.turn + 1; i < combat.turns.length; i++) {
    const c = combat.turns[i];
    if (skip && (c.isDefeated || c.turnLost)) continue;
    if (veiledFor(c, user)) continue;
    return { name: c.name, src: portraitOf(c)?.src ?? null };
  }
  return { newRound: true };
}

/** Everything one user's banner shows for the combat's current turn, or null when there's no turn to show. */
export function bannerData(combat, user = game.user, theme = activeTheme()) {
  const c = combat?.started ? combat.combatant : null;
  if (!c) return null;
  const hidden = veiledFor(c, user);
  const mine = !user.isGM && !!c.actor?.testUserPermission(user, "OWNER");
  const player = playerOf(c);
  const notes = [];
  if (!hidden) {
    if (dealtOf(c).system?.hasJoker) notes.push(NOTE.joker);
    if (c.actor && SWADE.hasStatus(c.actor, "shaken")) notes.push(NOTE.shaken);
    if (c.actor && SWADE.hasStatus(c.actor, "stunned")) notes.push(NOTE.stunned);
  }
  const owner = player?.active ? player : null;
  return {
    combatantId: c.id,
    round: combat.round,
    mine,
    hidden,
    name: hidden ? (HIDDEN_LINE[theme] ?? HIDDEN_LINE.default) : c.name,
    kicker: mine ? "Your turn" : `Round ${combat.round}`,
    line: !mine && !hidden && player && player.id !== user.id ? `Played by ${player.name}` : null,
    notes,
    portrait: portraitOf(c),
    card: cardOf(c, hidden),
    next: nextOf(combat, user),
    color: (owner ?? game.users.activeGM)?.color?.css ?? String((owner ?? game.users.activeGM)?.color ?? "#7a3fbf")
  };
}

const kinds = new Map();

/** "cutout" when the picture has a transparent edge (a figure with no background), else "square".
 *  Token art is always framed: round token rings would look wrong rising out of the banner.
 *  A picture that can't be loaded or read (another site's image) counts as square. Answers are kept per picture. */
export function portraitKind(src, fromToken = false) {
  if (fromToken || !src) return Promise.resolve("square");
  if (!kinds.has(src)) kinds.set(src, new Promise(resolve => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => resolve("square");
    img.onload = () => {
      try {
        const N = 64, RING = 4;
        const cv = document.createElement("canvas");
        cv.width = cv.height = N;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, N, N);
        const px = ctx.getImageData(0, 0, N, N).data;
        let edge = 0, clear = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
          if (x >= RING && x < N - RING && y >= RING && y < N - RING) continue;
          edge++;
          if (px[(y * N + x) * 4 + 3] < 16) clear++;
        }
        resolve(clear / edge >= 0.25 ? "cutout" : "square");
      } catch { resolve("square"); }
    };
    img.src = src;
  }));
  return kinds.get(src);
}

/** The banner element for one user's view of a turn. `kind` is the portrait's look: "cutout", "square" or null (none). */
export function renderBanner(data, kind) {
  const el = document.createElement("section");
  el.className = `wc-turn wc-turn-${kind ?? "none"}${data.hidden ? " wc-turn-hidden" : ""}${data.mine ? " wc-turn-mine" : ""}`;
  el.setAttribute("aria-live", "polite");
  el.style.setProperty("--wc-turn-color", data.color);
  const pic = kind && data.portrait
    ? `<div class="wc-turn-portrait"><div class="wc-turn-portrait-in"><img src="${esc(data.portrait.src)}" alt="">${data.hidden ? `<div class="wc-turn-veil"></div>` : ""}</div></div>` : "";
  const card = !data.card ? ""
    : data.card.src ? `<div class="wc-turn-card"><img src="${esc(data.card.src)}" alt="${esc(data.card.text)}"></div>`
    : `<div class="wc-turn-card"><span class="wc-turn-cardtext">${esc(data.card.text)}</span></div>`;
  const next = !data.next ? ""
    : data.next.newRound ? `<div class="wc-turn-next wc-turn-next-round"><div class="wc-turn-nextlabel">Next</div><div class="wc-turn-nextname">New round</div></div>`
    : `<div class="wc-turn-next"><div class="wc-turn-nextlabel">Next</div>${data.next.src ? `<div class="wc-turn-nextpic"><img src="${esc(data.next.src)}" alt=""></div>` : ""}<div class="wc-turn-nextname">${esc(data.next.name)}</div></div>`;
  el.innerHTML = `<div class="wc-turn-band" aria-hidden="true"></div>
    <div class="wc-turn-frame">
      <div class="wc-turn-deco" aria-hidden="true"></div>
      <div class="wc-turn-text">
        <div class="wc-turn-kicker">${esc(data.kicker)}</div>
        <div class="wc-turn-name">${esc(data.name)}</div>
        ${data.line ? `<div class="wc-turn-line">${esc(data.line)}</div>` : ""}
        ${data.notes.length ? `<div class="wc-turn-notes">${data.notes.map(n => `<div class="wc-turn-note">${esc(n)}</div>`).join("")}</div>` : ""}
      </div>
      ${card}${next}
    </div>${pic}`;
  return el;
}

const SHOW_MS = 5000, FADE_MS = 400, WIDTH = 960;

/** Centre the banner in the room between the scene controls and the sidebar, and shrink it when that room is narrower
 *  than the banner, so it never covers the chat or the controls. */
function fitBanner(el) {
  const left = (document.getElementById("scene-controls")?.getBoundingClientRect().right ?? 0) + 12;
  const right = (document.getElementById("sidebar")?.getBoundingClientRect().left ?? window.innerWidth) - 12;
  const room = Math.max(320, right - left);
  const scale = Math.min(1, room / WIDTH);
  el.style.left = `${Math.round(left + (room - WIDTH * scale) / 2)}px`;
  el.style.marginLeft = "0";
  if (scale < 1) el.style.scale = String(scale);
  // How far the banner must travel to start fully off the left edge of the screen.
  el.style.setProperty("--wc-turn-shift", `${Math.round(left / scale + WIDTH)}px`);
}
let showing = 0, timer = null;

/** Take the banner down with its fade. */
function dismiss(el) {
  if (!el.isConnected || el.classList.contains("wc-turn-out")) return;
  el.classList.add("wc-turn-out");
  setTimeout(() => el.remove(), FADE_MS);
}

/** Show this user's banner for the combat's current turn, replacing any banner already up. */
export async function showBanner(combat) {
  if (!game.settings.get(ID, "turnBanner")) return;
  const data = bannerData(combat);
  if (!data) return;
  const ticket = ++showing;
  const kind = data.portrait ? await portraitKind(data.portrait.src, data.portrait.fromToken) : null;
  if (ticket !== showing) return; // a newer turn came in while the picture was being checked
  document.querySelectorAll(".wc-turn").forEach(e => e.remove());
  clearTimeout(timer);
  const el = renderBanner(data, kind);
  el.addEventListener("click", () => dismiss(el));
  document.body.append(el);
  fitBanner(el);
  timer = setTimeout(() => dismiss(el), SHOW_MS);
}

const lastShown = new Map();

/** Every client shows the banner when the active combat moves to another turn or round. */
export function registerTurnBanner() {
  document.body.classList.toggle("wc-motion-always", game.settings.get(ID, "bannerMotion") === "always");
  Hooks.on("updateCombat", (combat, changes, options) => {
    // SWADE sends its own bookkeeping (clearing cards, finishing a deal) with turnEvents off: those aren't turns.
    if (options?.turnEvents === false) return;
    if (!("turn" in changes || "round" in changes) || !combat.started || !combat.active) return;
    // SWADE re-sorts turns when cards change; only a real change of who acts, or a new round, gets a banner.
    const key = `${combat.round}:${combat.combatant?.id}`;
    if (lastShown.get(combat.id) === key) return;
    lastShown.set(combat.id, key);
    showBanner(combat);
  });
  Hooks.on("deleteCombat", combat => lastShown.delete(combat.id));
}
