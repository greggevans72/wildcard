// Vehicle Maneuver Check: SWADE's button on the vehicle sheet posts its own roll card.
// Route it through WildCard so it gets the same dialog and card as every other skill roll.
import { ID } from "./util.js";
import { rollSkill } from "./flows.js";

export function registerManeuver() {
  const VD = CONFIG.Actor.dataModels?.vehicle;
  const orig = VD?.prototype?.rollManeuverCheck;
  if (!orig || orig.wcWrapped) return;
  const wrapped = async function (actor = this.operator) {
    let own = true;
    try { own = game.settings.get(ID, "sheetClicks"); } catch { /* setting missing: keep ours on */ }
    if (!own || !actor?.isOwner) return orig.call(this, actor);
    const skillName = this.driver?.skill || this.driver?.skillAlternative;
    const skill = actor.itemTypes.skill.find(i => i.name === skillName);
    if (!skill) return orig.call(this, actor);
    const wounds = this.parent.calcWoundPenalties?.() ?? 0;
    const floor = CONFIG.SWADE?.vehicles?.maxHandlingPenalty ?? -4;
    const handling = Math.max((Number(this.handling) || 0) + wounds, floor);
    const mods = handling ? [{ label: "Handling", value: handling }] : [];
    return rollSkill(actor, skill, { mods });
  };
  wrapped.wcWrapped = true;
  VD.prototype.rollManeuverCheck = wrapped;
}
