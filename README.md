# WildCard 1.4.2

A Foundry VTT module for **Savage Worlds (SWADE)** that puts attacks, skill rolls, damage, soaking and area blasts on tidy chat cards, so most of a fight is a few clicks. Built for Foundry v13/v14 and SWADE 6.0.4.

**Install:** in Foundry's Add-on Modules, choose **Install Module**, and paste this manifest URL into the box at the bottom (the copy button on the right of the box copies it):

```
https://github.com/greggevans72/wildcard/releases/latest/download/module.json
```

Then enable WildCard in your world. (Or unzip a release so the folder is `Data/modules/wildcard/`, and restart Foundry.)

WildCard isn't listed in Foundry's built-in module browser, so searching there won't find it: install it with the manifest URL above. Updates come through the same link, like any other module.

## What it does
- **Roll from the sheet.** Click a skill, attribute, weapon or power name and a roll dialog opens. Nothing is posted until you press Roll. Hold Shift, Ctrl or Alt while clicking for SWADE's normal roll.
- **Automatic modifiers.** Wounds, fatigue, Distracted, range, cover, Min Str, edges and active effects are added for you and shown as chips on the card.
- **Wild Die and Bennies.** Every roll, damage included, has a Benny reroll, plus a GM free reroll and GM adjust. The Wild Die uses the owner's Dice So Nice look.
- **Rate of fire.** One trait die per shot plus a Wild Die, each shot judged and given its own damage button.
- **Damage, soak and Apply.** Roll damage (with raises), Soak with a Benny, Apply to the token, and the GM can Undo an application.
- **Merchants (optional).** NPC shops: buy with your money, sell your gear for a share of its price. Turned on in Loot and trading.
- **Loot on the map (optional).** Loot drops, chests and lootable fallen foes; players double-click them when close. Turned on in Loot and trading.
- **Party Loot (optional).** Named stashes the GM fills and shows to players, who take items and money and share it evenly. Turned on in Loot and trading.
- **Giving gear (optional).** Give gear and money to other characters from the sheet, with an Offer the other player accepts. Turned on in Loot and trading.
- **Area attacks.** Aim a burst, cone or stream template, roll Deviation on a miss (Bombard doubles it), then Area damage finds the tokens in the template, with cover per token. Dead and incapacitated tokens are skipped. Apply to all, then clear the template.
- **Power effects.** A successful power puts its status on the targets for you: Deflection, Protection, Boost/Lower Trait, Blind, Confusion, Entangle, Slumber, Puppet, Growth/Shrink, Sloth/Speed, Warrior's Gift, Damage Field and the rest of the core powers. See **Power effects** below.
- **Stun grenades.** Targets in the blast roll Vigor, and failures can be marked Stunned.
- **Incapacitation and recovery.** Vigor rolls, the Injury Table, Bleeding Out, Shaken and Stunned rolls with their Benny choices.
- **Vehicles.** A crew panel to fire vehicle weapons with the gunner's skill, Out of Control rolls and tables, Critical Hits tables, Maneuver Checks.
- **Edges and rules.** Rapid Fire, Rock and Roll!, Frenzy, Marksman, No Mercy, Dead Shot, Mighty Blow, Sweep, Two-Fisted, First Strike, Elan, Heavy Armor, Called Shot, Wild Attack, Desperate Attack and more.
- **Quick modifiers.** Add any edge or ability of your own as a checkbox in the roll dialog.
- **Fear checks** (optional), **group rolls** for Extras, and automatic **token setup** for new tokens. NPC tokens of the same creature are **numbered** as you place them (Goblin (1), Goblin (2)), and cards show each token's own name.
- **Turn banner (optional).** When a combat turn starts, every screen shows a banner for a few seconds: who acts, their action card and who is next. See **Turn banner** below.
- **Themes.** Default (none), Heroic Fantasy, Dark Fantasy, Sci-Fi, Horror, Modern, Light Side, Dark Side, Cyberpunk, Western or Supers for the chat cards and dialogs. Each genre theme has its own colors, fonts and card ornaments, and carries its look onto the character, NPC, vehicle and item sheets, SWADE's windows and, if you like, the whole interface.

## Settings
Game Settings, WildCard. The version banner at the top shows what is installed. GM settings include the table theme, how far it reaches (**Theme the sheets and interface**: Whole interface, Sheets and SWADE windows, or Off), vehicle tables, Fear checks, Desperate Attack, area damage and its template question, power effects, numbering NPC tokens, GM Undo, and the free reroll for players. Each player can turn off click-to-roll on sheets.

## Sheets and interface
The GM picks the table theme, and everyone sees it. It also restyles the rest of the game, built from the theme's palette, so every theme is matched with nothing extra to set up:
- **Whole interface** (default): actor and item sheets, SWADE's own windows (roll dialog, tweaks, setting configuration), and every other window, the sidebar, chat log, combat tracker, players list, hotbar, menus and tooltips.
- **Sheets and SWADE windows**: just the sheets and SWADE's windows; the rest of Foundry keeps its own look.
- **Off**: SWADE's own look everywhere. The **Default (none)** theme has no palette, so it always leaves SWADE's own look.

Everyone's screen follows when the GM changes the theme; no reload needed. The styles are in `styles/sheets.css`, all scoped to two classes WildCard puts on `<body>` (`wct-on`, and `wct-all` for the whole interface); a touch for one theme only goes under `body.wct-on.wc-theme-NAME`.

## Power effects
On by default (**Apply power effects** in the settings). When a core SWADE power succeeds, WildCard puts its status on each target, or on the caster when there are no targets. The card lists what went on and for how long. If the power needs a choice, such as Ranged or Melee for Deflection or which trait for Boost/Lower Trait, you are asked before the roll.
- **A raise** gives the stronger version. A Benny reroll swaps the effect for the new result, and the GM can Undo it from the card.
- **Resisted powers** (Puppet, Slumber, Empathy, and Growth/Shrink or Intangibility on an unwilling target) roll the target's Spirit for you.
- **The effects count in rolls.** Deflection, Invisibility, Arcane Protection, Darksight, Farsight, Smite, Empathy and Intangibility change the matching attack, damage and skill rolls.
- **Shaking it off.** Blind, Lower Trait, Sloth and an unwilling Intangibility roll Vigor or Spirit at the end of the target's turn to end the effect.
- **Warrior's Gift** puts the chosen Combat Edge on the target's sheet while it lasts (and its Improved version with a raise). **Damage Field** rolls its damage at everyone next to the bearer when their turn ends.
- A player's casting is applied by the GM's client, so a GM must be online. Turn the setting off to use SWADE's own drag-on effects instead.

## Turn banner
On by default (**Turn banner** in the settings). Each time a combat turn starts, everyone sees a banner styled after the table theme for about five seconds; click it to close it sooner.
- **Who acts:** the combatant's portrait, name and round. The player who owns it sees "Your turn"; everyone else sees which player plays it.
- **Their action card**, with reminders when they hold a Joker or are Shaken or Stunned, and who acts next ("New round" at the end of the round).
- **Portraits:** a picture with a transparent background stands out of the banner; any other picture sits in a frame in the theme's style.
- **Hidden combatants:** players see a veiled portrait, a face-down card and a line such as "Something stirs in the dark" in place of the name. The GM and the combatant's owner see it as it is.

## Action Deck art
WildCard comes with a set of its own card pictures for the SWADE Action Deck: parchment number cards, illustrated Aces and court cards, two Jokers and a card back. **Action Deck art** is on by default (Game Settings, WildCard): the first time a GM loads the world, the deck, the discard pile, chat cards and the turn banner start showing them. Turn it off and the original cards come back.
- **Your own pictures:** choose **Choose pictures** and pick any folder of card images in your Foundry data instead. Files are matched to cards by name (for example `CLUBS_10`, `hearts-ace`, `Red_Joker`), and a file with `back` in its name becomes the card back.
- **Nothing is lost:** every card remembers its original picture, and turning the switch off (or **Restore original art** in the folder window) puts them all back. Old chat messages keep the picture they were made with.

## Fear checks
Off by default. Turn on **Enable Fear checks**, then type `/fear` (or `/fear -2`), press Alt+F, or run `WildCard.fear()`.

## Firing a vehicle weapon
1. Put the crew on the vehicle sheet as usual (Operator / Gunner) and assign guns.
2. Click **Shoot** in the crew panel, or click a weapon name on the sheet. Alt+G, `/gun` and `WildCard.fire()` also work.
3. Pick the weapon, range, cover and modifiers, press Roll, then Roll damage and Apply per target.

## Upgrading from an earlier version
If your world used a WildCard version from before its public release, check these once after updating:
- **WildCard Theme module:** its sheet styling is now part of WildCard. Turn the separate **WildCard Theme** module off in Manage Modules and uninstall it, otherwise the sheets are styled twice. Then set **Theme the sheets and interface** in WildCard's settings (it starts at Whole interface).
- **Table theme:** if the chat cards look plain after updating, pick your theme again in **Table theme**.
- **Loot on the map:** loot left on a scene from the old version won't open; remove it and drop it again. An old **WildCard Loot Pile** actor in the WildCard folder isn't used any more and can be deleted (WildCard makes a new **WildCard Loot Drop** actor when needed). Check **Remove loot drops once they're empty** in Loot and trading.

## If something doesn't work
Select your token, open the browser console (F12) and run `WildCard.diagnose()`. If clicks on sheets do nothing, run `WildCard.debug(true)`, click a skill name, and send the console text.

## Credits and thanks
Thanks to Felipe Figueiredo (lipefl), author of **SWADE Tools**, and to Javier Rivera and Dan Brown, authors of **Better Rolls 2 for SWADE**: their work showed how much good automation can add to Savage Worlds in Foundry. WildCard is an independent module, written from scratch, and does not include their code. Thanks also to the authors of the SWADE system for Foundry VTT.

WildCard was written with the help of an AI assistant, and every release has been tested in play.

Savage Worlds is a trademark of Pinnacle Entertainment Group. WildCard is a fan-made, unofficial module, not affiliated with or endorsed by Pinnacle Entertainment Group or Foundry Gaming LLC.

## License
WildCard is released under the **MIT License** (see `LICENSE`): free to use, copy, change and share. The fonts in `fonts/` keep their own free licenses (SIL Open Font License, one under the Apache License), listed in `fonts/LICENSES.txt`.
