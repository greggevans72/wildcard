import { SWADE } from "./swade.js";
import { crewInfo, candidateVehicles, vehicleWeapons, fireVehicleWeapon } from "./vehicle.js";
import { esc } from "./util.js";

function crewActors() {
  const map = new Map();
  for (const a of game.actors) if (!SWADE.isVehicle(a)) map.set(a.uuid, a);
  for (const t of canvas.scene?.tokens ?? []) if (t.actor && !SWADE.isVehicle(t.actor)) map.set(t.actor.uuid, t.actor);
  return [...map.values()];
}

/* Shoot buttons go inside each crew member's card on the vehicle sheet,
 * right under their Role, like SWADE's own Maneuver Check button.
 * If a card can't be found, those buttons fall back to a panel at the top. */
function findCard(root, actor) {
  const name = actor.name.trim();
  for (const fs of root.querySelectorAll("fieldset")) {
    const lg = fs.querySelector(":scope > legend");
    if (lg && lg.textContent.trim().includes(name)) return fs;
  }
  return null;
}

function injectCrewPanel(app, el) {
  try {
    const vehicle = app.document ?? app.actor ?? app.object;
    if (!vehicle || !SWADE.isVehicle(vehicle)) return;
    const root = el instanceof HTMLElement ? el : el?.[0];
    if (!root) return;
    root.querySelectorAll(".wc-shoot, .wc-crewbar").forEach(n => n.remove());

    const weapons = vehicleWeapons(vehicle);
    const refBtn = [...root.querySelectorAll("button")].find(b => /maneuver/i.test(b.textContent));
    const btnClass = refBtn?.className ?? "";
    const leftovers = [];

    const mkButtons = (actor, list) => list.map(w =>
      `<button type="button" class="${esc(btnClass)}" data-wc-actor="${actor.uuid}" data-wc-weapon="${w.id}">Shoot: ${esc(w.name)}</button>`).join("");
    const onClick = async ev => {
      const b = ev.target.closest("button[data-wc-actor]");
      if (!b) return;
      ev.preventDefault();
      const actor = await fromUuid(b.dataset.wcActor);
      fireVehicleWeapon({ actor, vehicle, weapon: vehicle.items.get(b.dataset.wcWeapon) });
    };

    for (const actor of crewActors()) {
      if (!actor.isOwner) continue;
      const info = crewInfo(vehicle, actor);
      if (!info) continue;
      const list = info.hasList ? weapons.filter(w => info.assigned.has(w.id)) : weapons;
      if (!list.length) continue;

      const card = findCard(root, actor);
      if (!card) { leftovers.push({ actor, info, list }); continue; }
      const box = document.createElement("div");
      box.className = "wc-shoot";
      box.innerHTML = mkButtons(actor, list);
      box.addEventListener("click", onClick);
      const roleSel = card.querySelector("select");
      const anchor = roleSel?.closest(".form-group") ?? roleSel?.parentElement;
      if (anchor) anchor.after(box); else card.append(box);
    }

    if (leftovers.length) {
      const bar = document.createElement("div");
      bar.className = "wc-crewbar";
      bar.innerHTML = leftovers.map(({ actor, info, list }) =>
        `<div class="wc-crewrow"><span><strong>${esc(actor.name)}</strong> <span class="wc-sub">${esc(info.role)}</span></span>
         <span class="wc-crewbtns">${mkButtons(actor, list)}</span></div>`).join("");
      bar.addEventListener("click", onClick);
      (root.querySelector(".window-content") ?? root).prepend(bar);
    }
  } catch (e) { console.warn("WildCard | couldn't add Shoot buttons", e); }
}

/* Crosshair button on the Token HUD of anyone crewing a vehicle with weapons. */
function injectHudButton(hud, el) {
  try {
    const root = el instanceof HTMLElement ? el : el?.[0];
    const actor = hud.object?.actor;
    if (!root || !actor || SWADE.isVehicle(actor)) return;
    const ok = candidateVehicles().some(v => crewInfo(v, actor) && vehicleWeapons(v).length);
    if (!ok) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "control-icon";
    btn.dataset.tooltip = "Fire vehicle weapon";
    btn.innerHTML = '<i class="fa-solid fa-crosshairs"></i>';
    btn.addEventListener("click", ev => { ev.preventDefault(); fireVehicleWeapon({ actor }); hud.close?.(); });
    root.querySelector(".col.right")?.append(btn);
  } catch (e) { console.warn("WildCard | couldn't add HUD button", e); }
}

export function registerUI() {
  Hooks.on("renderApplicationV2", injectCrewPanel);
  Hooks.on("renderActorSheet", injectCrewPanel); // legacy sheets, harmless if never fired
  Hooks.on("renderTokenHUD", injectHudButton);
}
