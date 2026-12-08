# Tokyo Ghoul Tracker (SillyTavern extension) v0.3.1

Made for the **Tokyo Ghoul: Living World** card (V0.4 or later). It reads the bot's `### WORLD STATE ###` panel and adds a floating, lightly transparent panel. It works out of the box with that card. It can work with other bots that print the same panel lines.

## Install
1. Copy the `TokyoGhoul-Tracker` folder into `SillyTavern/public/scripts/extensions/third-party/`. Or zip it, put it in a git repo, and use **Extensions → Install extension** with the repo URL.
2. Reload SillyTavern. The panel opens at the top right when a chat is open. Drag it by its header. When it is hidden, a round portrait button brings it back.
3. Settings live in the panel (the sliders icon in the header). A short drawer under **Extensions → Tokyo Ghoul Tracker** can turn the extension on or off and recover the panel.

## Interface (v0.2 redesign)
* **Header**: the title bar, with settings, collapse (a compact identity-and-vitals strip) and hide.
* **Identity card**: race portrait, name, race, faction, role and the Mask switch. The HP, RC (Stamina for humans) and Hunger vitals always stay visible.
* **Tabs**:
  * **Overview**: Reputation, Hunger stages and their effects, Combat profile and Condition.
  * **Inventory**: grouped into Masks, Consumables and Belongings.
  * **Combat**: the encounter card, the new-fight setup and the battle screen. The battle screen has fighter cards, actions grouped as Offense, Defense and Tactics, the aftermath choices, the send-to-story bar and a dedicated combat log.
  * **Journal**: fight record and totals.
* **Design system**: one set of colour, type, spacing, radius and motion tokens in `style.css`, built from charcoal, grey and one crimson accent. Every control is custom: buttons, segmented controls, switches, slider, chips and meters. Icons are inline SVG, one stroke style.
* **Layout**: the panel is 360 px wide. Below 640 px it becomes a bottom sheet. It respects reduced-motion settings. Typed text and scroll position survive updates.


## What it tracks
| Feature | How it works |
|---|---|
| **Race icon** | Human (silhouette), Ghoul (kakugan eye) and Half-Ghoul (half human eye, half kakugan). It changes when the panel's `Character:` line changes race. |
| **Hunger** | A meter from 0 to 100 with stage names. Ghoul stages run from Sated to Frenzy. Human stages run from Sated to Starving, with no Frenzy. It syncs from `Hunger:`. Hunger hits ghouls much harder: healing slows, defence drops, and at Starving or Frenzy you can lose control in fights. For humans, hunger only means small stamina and attack penalties. |
| **Reputation** | A number with three tracks. **Ghoul Infamy:** Whispered, then Rated C to SSS. The CCG hunts you harder as it climbs. **CCG Renown:** Reliable through Legend of the Doves, with promotion candidacy. **Civilian Standing.** Fights change it automatically, and it syncs from `Reputation:`. |
| **Mask: Off / On** | A button for ghouls and half-ghouls only. It is locked until a mask is in your inventory. Its state is told to the bot, and it decides whether fights add Exposure. |
| **Inventory** | Synced from the `Gear:` line. Consumables are flagged "usable" in fights: flesh, sugar cubes, first aid kits, food, coffee. |
| **Fights** | See below. |

## The fight system (the extension rolls, the bot narrates)
* **Fights start on their own.** The player never sets enemy stats. The story does.
  * When the bot's panel shows `Encounter: who | race | threat | type | stance`, the battle opens straight away, and the panel opens if it was hidden. The bot takes the threat from the character's dossier and the Ghoul Ratings scale.
  * If the bot forgets that line, the extension reads the reply itself. It looks for an attack aimed at you, or you attacking someone ("I lunge at Nishiki"). The guessed opponent is threat C for a ghoul or B for an investigator, unless the text names a rating. As soon as a later panel prints an Encounter line, its numbers replace the guess. The player cannot edit them.
  * A Hostile enemy gets the first strike. With stance Wary (they have not struck yet) or Target (you are the hunter), you move first.
  * **Not a fight** appears only for a text-guessed fight, before the first move, to cancel a misread. Fights started from an Encounter line can only end through play: win, lose, Talk or Flee.
  * While a fight is live, every message tells the bot a fight is in progress, so walking away in prose doesn't end it.
* **No player-editable numbers.** Reputation, hunger, health and inventory all come from the story's panel lines and from fight results. There are no plus or minus buttons and no manual item adding. **Reset this chat** only re-reads the panel, and it is disabled during a fight.
* **Each round** you pick Strike, Kagune/Quinque, Guard, Evade, Regenerate, Item, Talk or Flee. The extension rolls a d20 plus modifiers against defence. The modifiers come from:
  * kagune stage and RC
  * CCG rank and quinque
  * the enemy's threat rating
  * hunger
  * the kagune matchup: Ukaku beats Bikaku, Bikaku beats Rinkaku, Rinkaku beats Koukaku, Koukaku beats Ukaku

  The enemy then replies. HP and RC are tracked for both sides.
* **Send to story.** The extension injects a `[TG FIGHT - ALREADY RESOLVED BY DICE]` block and sends your message. The bot narrates exactly those blows. You can roll several rounds and send them together, or turn on auto-send in settings.
* **After a win** you choose Feed, Spare, Finish, Call it in (CCG only) or Leave. Feeding lowers hunger. Ghoul flesh fills less and has a cost.
* **Results.** Reputation changes by the enemy's threat. Hunger rises after a fight, more for ghouls. Fighting with your mask off is flagged so the bot raises Exposure.
* **Rough balance from 400 simulated fights each.** A Trained, fed ghoul beats B threats about 90% of the time and A threats about 13%. A Rank 2 investigator with a quinque beats C threats about 80% of the time. A civilian loses to almost any ghoul. Talking or running is often the smart move.

## What it sends to the model
* Every turn (can be turned off): a short `[TG TRACKER]` note with race, hunger stage, reputation and title, mask state and inventory.
* After you press Send in a fight: the `[TG FIGHT]` block. It is used once and cleared when the reply arrives.
No extra model calls are made.

## Limits
* Swiping or deleting a message does not undo a fight round. Use **Abandon fight** if you need to.
* State is saved per chat in the chat's metadata.
