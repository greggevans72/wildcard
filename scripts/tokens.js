import { ID } from "./util.js";
import { isDropBase } from "./loot-core.js";

/** Grid squares across for a creature of a given SWADE size. */
export const gridSize = size => (size <= -3 ? 0.5 : size <= 3 ? 1 : size <= 7 ? 2 : size <= 11 ? 3 : 4);

/**
 * What a new token should look like, worked out from its actor:
 * player characters are friendly and linked, other characters hostile, size follows the creature's Size,
 * wounds and fatigue bars are shown. Anything the user already customised on the actor's prototype token is left alone.
 */
export function tokenSetup(actor) {
  // Loot drops and chests (map-loot's "WildCard Loot Drop" actor, an NPC) keep their own neutral, bar-less token: made hostile,
  // a loot drop counted for Gang Up and was offered as a Sweep target.
  if (!actor || isDropBase(actor)) return {};
  const proto = actor.prototypeToken ?? {};
  const out = {};
  const D = CONST.TOKEN_DISPOSITIONS;
  if (actor.type === "character") { if (actor.hasPlayerOwner) { out.disposition = D.FRIENDLY; out.actorLink = true; } }
  else if (actor.type === "npc") { out.disposition = D.HOSTILE; out.actorLink = false; }

  if (actor.type !== "vehicle") {
    const size = Number(actor.system?.stats?.size);
    if (Number.isFinite(size) && (proto.width ?? 1) === 1 && (proto.height ?? 1) === 1) {
      const g = gridSize(size);
      if (g !== 1) { out.width = g; out.height = g; }
    }
  }
  if (actor.type !== "vehicle") {
    if (!proto.bar1?.attribute) out.bar1 = { attribute: "wounds" };
    if (!proto.bar2?.attribute) out.bar2 = { attribute: "fatigue" };
  } else if (!proto.bar1?.attribute) out.bar1 = { attribute: "wounds" };
  if (!proto.displayBars) out.displayBars = CONST.TOKEN_DISPLAY_MODES.OWNER;
  return out;
}

// Numbers handed out in the last moments, per scene and actor, so several tokens made in one go don't share a number.
const pending = new Map();

/**
 * Number an unlinked NPC token as it is placed: "Goblin (1)", "Goblin (2)", the lowest number free on the scene. The base is the
 * prototype token's name. A token with any other name (renamed, or given an adjective by Foundry) is left alone; one already
 * numbered (Foundry's own Append Number, or a pasted copy) keeps its number unless another token has it.
 */
export function numberToken(doc, actor) {
  const scene = doc.parent;
  if (!scene || actor?.type !== "npc" || doc.actorLink || isDropBase(actor)) return;
  const base = String(actor.prototypeToken?.name || actor.name).trim();
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const numbered = new RegExp(`^${escaped} \\((\\d+)\\)$`);
  const own = numbered.exec(doc.name);
  if (doc.name.trim() !== base && !own) return;
  const key = `${scene.id}.${actor.id}`;
  const used = new Set(scene.tokens.filter(t => t.actorId === actor.id).map(t => Number(numbered.exec(t.name)?.[1]) || 0));
  for (const n of pending.get(key) ?? []) used.add(n);
  let n = own ? Number(own[1]) : 0;
  if (!n || used.has(n)) { n = 1; while (used.has(n)) n++; }
  if (!pending.has(key)) pending.set(key, new Set());
  pending.get(key).add(n);
  // Free the reservation once the token exists (createToken below), or after a moment if the creation never happens.
  setTimeout(() => pending.get(key)?.delete(n), 3000);
  doc.updateSource({ name: `${base} (${n})` });
}
const unreserve = doc => {
  const set = pending.get(`${doc.parent?.id}.${doc.actorId}`);
  const n = Number(/\((\d+)\)$/.exec(doc.name ?? "")?.[1]);
  if (set && n) set.delete(n);
};

export function registerTokenSetup() {
  Hooks.on("preCreateToken", (doc, data) => {
    const actor = doc.actor ?? game.actors.get(data.actorId);
    try {
      if (game.user.isGM && game.settings.get(ID, "tokenSetup")) {
        const u = tokenSetup(actor);
        // tokenSetup already leaves anything customised on the actor's prototype token alone.
        if (Object.keys(u).length) doc.updateSource(u);
      }
    } catch (e) { console.warn("WildCard | token setup failed", e); }
    try { if (game.settings.get(ID, "numberNpcTokens")) numberToken(doc, actor); }
    catch (e) { console.warn("WildCard | token numbering failed", e); }
  });
  Hooks.on("createToken", unreserve);
}

/** Apply the same setup to tokens already on the scene (selected ones, or all if none are selected). */
export async function setupSceneTokens() {
  const toks = canvas.tokens.controlled.length ? canvas.tokens.controlled : canvas.tokens.placeables;
  const updates = toks.filter(t => t.actor).map(t => ({ _id: t.document.id, ...tokenSetup(t.actor) }));
  await canvas.scene.updateEmbeddedDocuments("Token", updates);
  ui.notifications.info(`WildCard: set up ${updates.length} token${updates.length === 1 ? "" : "s"}.`);
}
