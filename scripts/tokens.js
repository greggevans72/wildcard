import { ID } from "./util.js";
import { isDropBase } from "./loot-core.js";
import { SWADE } from "./swade.js";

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

export function registerTokenSetup() {
  Hooks.on("preCreateToken", (doc, data) => {
    try {
      if (!game.user.isGM || !game.settings.get(ID, "tokenSetup")) return;
      const actor = doc.actor ?? game.actors.get(data.actorId);
      const u = tokenSetup(actor);
      // tokenSetup already leaves anything customised on the actor's prototype token alone.
      if (Object.keys(u).length) doc.updateSource(u);
    } catch (e) { console.warn("WildCard | token setup failed", e); }
  });
}

/** Apply the same setup to tokens already on the scene (selected ones, or all if none are selected). */
export async function setupSceneTokens() {
  const toks = canvas.tokens.controlled.length ? canvas.tokens.controlled : canvas.tokens.placeables;
  const updates = toks.filter(t => t.actor).map(t => ({ _id: t.document.id, ...tokenSetup(t.actor) }));
  await canvas.scene.updateEmbeddedDocuments("Token", updates);
  ui.notifications.info(`WildCard: set up ${updates.length} token${updates.length === 1 ? "" : "s"}.`);
}
