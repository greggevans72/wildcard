// Vehicle Maneuver Check: SWADE's button on the vehicle sheet posts its own roll card.
// Route it through WildCard so it gets the same dialog and card as every other skill roll. A Critical Failure on it means the
// vehicle goes Out of Control (SWADE), which the card offers as a button.
//
// The method is wrapped with libWrapper when it is installed, so other modules can wrap it too; without libWrapper it is
// patched once directly (guarded by `wcWrapped`).
import { ID } from "./util.js";
import { rollSkill } from "./flows.js";

const TARGET = "CONFIG.Actor.dataModels.vehicle.prototype.rollManeuverCheck";

/** WildCard's Maneuver Check. `this` is the vehicle's data model; `original(actor)` is SWADE's own. */
async function maneuverCheck(original, actor = this.operator) {
  let own = true;
  try { own = game.settings.get(ID, "sheetClicks"); } catch { /* setting missing: keep ours on */ }
  if (!own || !actor?.isOwner) return original(actor);
  const skillName = this.driver?.skill || this.driver?.skillAlternative;
  if (!skillName) return original(actor);
  // An operator without the skill rolls it unskilled (d4-2), as in SWADE.
  const skill = actor.itemTypes.skill.find(i => i.name === skillName) ?? null;
  const wounds = this.parent.calcWoundPenalties?.() ?? 0;
  const floor = CONFIG.SWADE?.vehicles?.maxHandlingPenalty ?? -4;
  const handling = Math.max((Number(this.handling) || 0) + wounds, floor);
  const mods = handling ? [{ label: "Handling", value: handling }] : [];
  return rollSkill(actor, skill, { mods, name: skillName, outcome: { type: "maneuver", vehicleUuid: this.parent.uuid, name: this.parent.name } });
}

export function registerManeuver() {
  const VD = CONFIG.Actor.dataModels?.vehicle;
  const orig = VD?.prototype?.rollManeuverCheck;
  if (!orig) return;
  if (globalThis.libWrapper) {
    try {
      libWrapper.register(ID, TARGET, function (wrapped, ...args) { return maneuverCheck.call(this, a => wrapped(a), ...args); }, "MIXED");
      return;
    } catch (e) { console.warn("WildCard | libWrapper couldn't wrap the Maneuver Check; patching it directly", e); }
  }
  if (orig.wcWrapped) return;
  const wrapped = function (...args) { return maneuverCheck.call(this, a => orig.call(this, a), ...args); };
  wrapped.wcWrapped = true;
  VD.prototype.rollManeuverCheck = wrapped;
}
