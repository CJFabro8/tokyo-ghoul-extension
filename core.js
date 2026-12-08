// Tokyo Ghoul Tracker — pure game logic (no DOM, no SillyTavern).
// Parsing the WORLD STATE panel, hunger, reputation, inventory, mask and the fight engine.
// Everything here is deterministic when given an rng, so it can be tested in Node.

export const VERSION = '0.3.1';

/* ------------------------------------------------------------------ */
/* Panel parsing                                                       */
/* ------------------------------------------------------------------ */

const PANEL_RE = /###\s*WORLD STATE\s*###([\s\S]*?)(?:\n\s*\*\*\*|$)/gi;

/** Returns the rows of the LAST world-state panel in a message, or null. */
export function lastPanel(text) {
    const src = String(text || '');
    let m, last = null;
    PANEL_RE.lastIndex = 0;
    while ((m = PANEL_RE.exec(src))) last = m[1];
    if (last == null) return null;
    const rows = {};
    for (const raw of last.split('\n')) {
        const line = raw.replace(/<[^>]+>/g, '').replace(/^[\s>*_`-]+/, '').trim();
        const mm = line.match(/^([A-Za-z][A-Za-z ]{1,20}):\s*(.+)$/);
        if (mm) rows[mm[1].trim().toLowerCase()] = mm[2].trim();
    }
    return rows;
}

export const RACES = ['Human', 'Ghoul', 'Half-Ghoul'];

export function normRace(word) {
    const w = String(word || '').toLowerCase();
    if (/half|one-eyed|one eyed/.test(w)) return 'Half-Ghoul';
    if (/ghoul/.test(w)) return 'Ghoul';
    if (/human|investigator|civilian/.test(w)) return 'Human';
    return null;
}

/** Character: Name | Race | Side | Role */
export function parseCharacter(value) {
    const p = String(value || '').split('|').map(s => s.trim());
    return { name: p[0] || '', race: normRace(p[1]) || null, side: p[2] || '', role: p[3] || '' };
}

/** Kagune: Type | Stage | RC: level */
export function parseKagune(value) {
    const v = String(value || '');
    const type = (v.match(/\b(Ukaku|Koukaku|Rinkaku|Bikaku)\b/i) || [])[1] || null;
    const stage = (v.match(/\b(Unawakened|Raw|Trained|Honed|Mastered)\b/i) || [])[1] || null;
    const rc = (v.match(/RC:\s*(Very High|High|Average|Low)/i) || [])[1] || null;
    return { type: type && cap(type), stage: stage && cap(stage), rc: rc && titleCase(rc) };
}

/** CCG: rank | Partner: x | Quinque: name (type) */
export function parseCCG(value) {
    const v = String(value || '');
    const rank = CCG_RANKS.find(r => v.toLowerCase().includes(r.toLowerCase())) || null;
    const q = (v.match(/Quinque:\s*([^|]+)/i) || [])[1];
    const qtype = q && (q.match(/\b(Ukaku|Koukaku|Rinkaku|Bikaku)\b/i) || [])[1];
    return { rank, quinque: q ? q.trim() : null, quinqueType: qtype ? cap(qtype) : null };
}

/** Gear / inventory line -> list of item names. */
export function parseGear(value) {
    return String(value || '')
        .split(/\s*(?:,|;|·|\|)\s*/)
        .map(s => s.replace(/^[-•*]\s*/, '').trim())
        .filter(s => s && !/^(none|n\/a|nothing)$/i.test(s) && s.length < 80);
}

/** Encounter: Name | Race | Threat | Type | Stance */
export function parseEncounter(value) {
    const p = String(value || '').split('|').map(s => s.trim());
    if (!p[0]) return null;
    const threat = (String(p[2] || '').match(/\b(SSS|SS|S|A|B|C|Civilian)\b/i) || [])[1];
    const type = (String(p[3] || '').match(/\b(Ukaku|Koukaku|Rinkaku|Bikaku)\b/i) || [])[1];
    return {
        name: p[0],
        race: /investigator|ccg|dove/i.test(p[1] || '') ? 'Investigator' : (normRace(p[1]) || 'Ghoul'),
        threat: threat ? (threat.toLowerCase() === 'civilian' ? 'Civilian' : threat.toUpperCase()) : 'C',
        type: type ? cap(type) : null,
        stance: String(p[4] || '').split('/')[0].replace(/\([^)]*\)/g, '').replace(/[.;]+$/, '').trim() || 'Hostile',
    };
}

/** Reputation: 340 | Feared ... -> 340 */
export function parseReputation(value) {
    const m = String(value || '').match(/(-?\d[\d,]*)/);
    return m ? parseInt(m[1].replace(/,/g, ''), 10) : null;
}

/* ------------------------------------------------------------------ */
/* Hunger                                                              */
/* ------------------------------------------------------------------ */

// 0 = full, 100 = frenzy. Stages and their upper bounds.
export const GHOUL_HUNGER = [['Sated', 15], ['Fed', 35], ['Peckish', 55], ['Hungry', 75], ['Starving', 92], ['Frenzy', 100]];
export const HUMAN_HUNGER = [['Sated', 15], ['Fed', 40], ['Peckish', 65], ['Hungry', 85], ['Starving', 100]];

export function hungerTable(race) { return race === 'Human' ? HUMAN_HUNGER : GHOUL_HUNGER; }

export function hungerStage(value, race) {
    const t = hungerTable(race);
    const v = clamp(value, 0, 100);
    for (const [name, top] of t) if (v <= top) return name;
    return t[t.length - 1][0];
}

/** The meter value a stage word maps to, keeping `current` if it already sits in that stage. */
export function hungerFromStage(word, race, current) {
    const t = hungerTable(race);
    const i = t.findIndex(([n]) => n.toLowerCase() === String(word || '').toLowerCase());
    if (i < 0) return current;
    const lo = i === 0 ? 0 : t[i - 1][1] + 1, hi = t[i][1];
    if (current >= lo && current <= hi) return current;
    return Math.round((lo + hi) / 2);
}

/** Fight modifiers from hunger. Ghouls feel it far more than humans. */
export function hungerEffects(value, race) {
    const s = hungerStage(value, race);
    if (race === 'Human') {
        return ({
            Sated: { atk: 0, def: 0, regen: 0, stamina: 0, control: 0, note: '' },
            Fed: { atk: 0, def: 0, regen: 0, stamina: 0, control: 0, note: '' },
            Peckish: { atk: 0, def: 0, regen: 0, stamina: 0, control: 0, note: '' },
            Hungry: { atk: -1, def: 0, regen: 0, stamina: -1, control: 0, note: 'Hungry: a little slower, tires sooner.' },
            Starving: { atk: -2, def: -1, regen: 0, stamina: -2, control: 0, note: 'Starving: weak and light-headed.' },
        })[s];
    }
    return ({
        Sated: { atk: 0, def: 0, regen: 1.25, stamina: 1, control: 0, note: 'Sated: wounds close fast.' },
        Fed: { atk: 0, def: 0, regen: 1, stamina: 0, control: 0, note: '' },
        Peckish: { atk: 0, def: 0, regen: 0.75, stamina: 0, control: 0, note: 'Peckish: healing a little slow.' },
        Hungry: { atk: 1, def: -1, regen: 0.5, stamina: 0, control: 0, note: 'Hungry: sharper, sloppier, healing halved.' },
        Starving: { atk: 2, def: -2, regen: 0.25, stamina: 0, control: 0.2, note: 'Starving: the smell of blood pulls at you. Wounds barely close.' },
        Frenzy: { atk: 4, def: -3, regen: 0, stamina: 0, control: 0.5, note: 'Frenzy: instinct is steering. No healing until you eat.' },
    })[s];
}

/* ------------------------------------------------------------------ */
/* Reputation                                                          */
/* ------------------------------------------------------------------ */

export const CCG_RANKS = ['Academy Student', 'Rank 3', 'Rank 2', 'Rank 1', 'First Class', 'Associate Special Class', 'Special Class'];

export const REP_TRACKS = {
    ghoul: {
        label: 'Infamy',
        tiers: [
            [-Infinity, 'Prey', 'Other ghouls see you as weak and push you around.'],
            [-50, 'Nobody', 'No one is looking for you.'],
            [50, 'Whispered', 'Ghouls in your ward know your mask. The CCG has rumours only.'],
            [150, 'Rated C', 'The CCG opens a file and gives you an alias. Patrols ask questions.'],
            [300, 'Rated B', 'A Rank 1 or First Class investigator is assigned to your case.'],
            [600, 'Rated A - Feared', 'Squads hunt your ward. Lesser ghouls step aside when you pass.'],
            [1000, 'Rated S - Dreaded', 'An Associate Special Class leads your case. Bounties and baited traps.'],
            [1600, 'Rated SS - Calamity', 'A Special Class investigator wants you personally. Raids are planned around you.'],
            [2500, 'Rated SSS - Legend', 'An extermination order. Your name is a story ghouls tell their children.'],
        ],
    },
    ccg: {
        label: 'Renown',
        tiers: [
            [-Infinity, 'Suspended', 'Under internal review. No field work.'],
            [-50, 'Under Review', 'Superiors are watching your reports closely.'],
            [0, 'Unproven', 'A face in the bureau. Rank 3 work.'],
            [50, 'Reliable', 'Candidate for Rank 2.'],
            [150, 'Commended', 'Candidate for Rank 1. Given your own cases.'],
            [300, 'Decorated', 'Candidate for First Class. A named quinque is within reach.'],
            [600, 'Renowned', 'Candidate for Associate Special Class. Juniors ask to be your partner.'],
            [1000, 'Celebrated', 'Candidate for Special Class. Ghouls in your ward know your face and fear it.'],
            [1600, 'Legend of the Doves', 'The bureau builds operations around you. So do the ghouls who want you dead.'],
        ],
    },
    civilian: {
        label: 'Standing',
        tiers: [
            [-Infinity, 'Outcast', 'People avoid you. Doors close.'],
            [-50, 'Nobody', 'One of fourteen million.'],
            [50, 'Known Face', 'Locals recognise you and talk to you.'],
            [150, 'Trusted', 'People confide in you, ghouls included.'],
            [300, 'Respected', 'Your word carries weight in the ward.'],
            [600, 'Notable', 'Reporters, investigators and ghouls all know your name.'],
        ],
    },
};

export function repTrack(race, side) {
    if (/ccg|dove|investigator/i.test(side || '')) return 'ccg';
    if (race === 'Ghoul' || race === 'Half-Ghoul') return 'ghoul';
    return 'civilian';
}

export function repInfo(value, track) {
    const t = REP_TRACKS[track] || REP_TRACKS.civilian;
    let i = 0;
    for (let k = 0; k < t.tiers.length; k++) if (value >= t.tiers[k][0]) i = k;
    const cur = t.tiers[i], next = t.tiers[i + 1] || null;
    const floor = cur[0] === -Infinity ? Math.min(value, (t.tiers[1] || cur)[0] - 100) : cur[0];
    const pct = next ? clamp(Math.round(((value - floor) / (next[0] - floor)) * 100), 0, 100) : 100;
    return { track, label: t.label, title: cur[1], effect: cur[2], next: next ? { at: next[0], title: next[1] } : null, pct, index: i };
}

/* ------------------------------------------------------------------ */
/* Inventory and mask                                                  */
/* ------------------------------------------------------------------ */

export function isMask(name) { return /\bmask\b/i.test(String(name || '')) && !/\b(surgical|face ?mask for|gas)\b/i.test(name); }

const USE_EFFECTS = [
    [/first[- ]aid|bandage|medkit|med kit/i, { heal: 12, races: ['Human', 'Half-Ghoul'], uses: 1 }],
    [/\b(flesh|meat|cube|sugar cube|lunch ?box|bento of flesh)\b/i, { hunger: -25, races: ['Ghoul', 'Half-Ghoul'], uses: 1 }],
    [/\b(onigiri|sandwich|bento|ramen|food|snack|bread)\b/i, { hunger: -20, races: ['Human'], uses: 1 }],
    [/\b(coffee)\b/i, { stamina: 2, uses: 1 }],
    [/\b(rc suppressant|suppressant)\b/i, { stamina: 3, uses: 1 }],
];

export function itemEffect(name) {
    for (const [re, eff] of USE_EFFECTS) if (re.test(name)) return eff;
    return null;
}

/** Replace the inventory with the story's Gear line (kept notes carry over by name). */
export function syncInventory(inv, gearNames) {
    const hud = gearNames.map(n => {
        const prev = (inv || []).find(i => same(i.name, n));
        return { name: n, source: 'panel', mask: isMask(n), note: prev?.note || '' };
    });
    return hud; // the story's Gear line is the only source of items
}

export function masksIn(inv) { return (inv || []).filter(i => i.mask || isMask(i.name)); }

/* ------------------------------------------------------------------ */
/* Fight engine                                                        */
/* ------------------------------------------------------------------ */

export const THREATS = {
    Civilian: { hp: 15, atk: 0, def: 9, rc: 0, rep: 2 },
    C: { hp: 35, atk: 3, def: 11, rc: 6, rep: 10 },
    B: { hp: 50, atk: 5, def: 12, rc: 8, rep: 20 },
    A: { hp: 80, atk: 7, def: 14, rc: 10, rep: 40 },
    S: { hp: 120, atk: 9, def: 15, rc: 12, rep: 80 },
    SS: { hp: 170, atk: 11, def: 17, rc: 14, rep: 150 },
    SSS: { hp: 240, atk: 13, def: 18, rc: 16, rep: 250 },
};
export const THREAT_ORDER = ['Civilian', 'C', 'B', 'A', 'S', 'SS', 'SSS'];

// Ukaku > Bikaku > Rinkaku > Koukaku > Ukaku (the bot's own matchup law).
const BEATS = { Ukaku: 'Bikaku', Bikaku: 'Rinkaku', Rinkaku: 'Koukaku', Koukaku: 'Ukaku' };
export function matchup(attacker, defender) {
    if (!attacker || !defender) return 0;
    if (BEATS[attacker] === defender) return 1;
    if (BEATS[defender] === attacker) return -1;
    return 0;
}

const STAGE = { Unawakened: 0, Raw: 1, Trained: 2, Honed: 3, Mastered: 4 };
const RCB = { Low: 0, Average: 0, High: 1, 'Very High': 2 };
const CCG_POW = { 'Academy Student': 0, 'Rank 3': 1, 'Rank 2': 2, 'Rank 1': 3, 'First Class': 4, 'Associate Special Class': 5, 'Special Class': 6 };

/** Player combat stats from what the panel says about them. */
export function playerStats(st) {
    const race = st.race || 'Human';
    if (race === 'Human') {
        const p = st.ccg?.rank ? CCG_POW[st.ccg.rank] ?? 1 : -1;
        if (p < 0) return { hp: 20, atk: 0, def: 10, rc: 4, special: null, specialName: null, regen: 0 };
        return {
            hp: 30 + p * 8, atk: 2 + p * 1.5 | 0, def: 11 + (p >> 1), rc: 6 + p,
            special: st.ccg.quinque ? (st.ccg.quinqueType || 'Quinque') : null,
            specialName: st.ccg.quinque || null, regen: 0,
        };
    }
    const s = STAGE[st.kagune?.stage] ?? 0, rc = RCB[st.kagune?.rc] ?? 0;
    const half = race === 'Half-Ghoul' ? 1 : 0;
    return {
        hp: 30 + s * 15 + half * 10, atk: 1 + s * 2 + rc, def: 11 + s + (st.kagune?.type === 'Koukaku' ? 2 : 0),
        rc: 6 + s * 2 + rc * 2, special: s > 0 ? (st.kagune?.type || 'Kagune') : null,
        specialName: s > 0 ? (st.kagune?.type || 'kagune') : null, regen: 2 + s + rc,
    };
}

export function enemyFrom(enc) {
    const t = THREATS[enc.threat] || THREATS.C;
    const isGhoul = enc.race === 'Ghoul' || enc.race === 'Half-Ghoul';
    return {
        name: enc.name, race: enc.race, threat: enc.threat in THREATS ? enc.threat : 'C', type: enc.type || null,
        hp: t.hp, maxHp: t.hp, atk: t.atk, def: t.def + (enc.type === 'Koukaku' ? 2 : 0), rc: t.rc, maxRc: t.rc,
        regen: isGhoul ? Math.floor(t.atk / 4) : 0, guard: false, evade: false,
        stance: enc.stance || 'Hostile',
    };
}

export function d(n, rng) { return 1 + Math.floor(rng() * n); }

/**
 * Start a fight. `st` is the tracker state (race, kagune, ccg, hunger, hp, inventory...).
 * who: 'enemy' if they ambushed the player, 'player' if the player started it.
 */
export function startFight(st, enc, who, rng = Math.random) {
    const ps = playerStats(st);
    const enemy = enemyFrom(enc);
    const maxHp = ps.hp;
    const hp = clamp(st.hp ?? maxHp, 1, maxHp);
    const fight = {
        id: Date.now().toString(36), round: 0, initiator: who, over: false, outcome: null,
        player: { hp, maxHp, rc: ps.rc, maxRc: ps.rc, guard: false, evade: false, edge: 0 },
        enemy, log: [], pending: [],
    };
    // Initiative: an ambush gives the ambusher a free strike.
    const lines = [];
    if (who === 'enemy') {
        lines.push(`${enemy.name} strikes first.`);
        lines.push(...enemyTurn(fight, st, rng, true));
    } else {
        fight.player.edge = 2;
        lines.push(`You move first. +2 to your opening attack.`);
    }
    fight.log.push({ round: 0, action: 'Start', lines });
    fight.pending.push({ round: 0, action: 'Start', lines });
    return fight;
}

export const ACTIONS = {
    strike: { label: 'Strike', hint: 'Fists, feet, a knife. No cost.' },
    special: { label: 'Kagune', hint: 'Your kagune or quinque. Costs 3 RC.' },
    guard: { label: 'Guard', hint: 'Halve the next hit and get 2 RC back.' },
    evade: { label: 'Evade', hint: '+4 defence this round. A miss against you gives +2 next attack.' },
    regen: { label: 'Regenerate', hint: 'Ghouls only. Heal, but hunger rises.' },
    item: { label: 'Item', hint: 'Use a consumable from your inventory.' },
    talk: { label: 'Talk', hint: 'Try to end it without blood. Easier when they are hurt or you are feared.' },
    flee: { label: 'Flee', hint: 'Break away. Ukaku and Bikaku users run better.' },
};

/** Which actions the player can take right now, with a reason when one is locked. */
export function availableActions(fight, st) {
    const ps = playerStats(st);
    const out = {};
    const frenzy = hungerStage(st.hunger, st.race) === 'Frenzy';
    for (const k of Object.keys(ACTIONS)) out[k] = { ok: true, why: '' };
    if (!ps.special) out.special = { ok: false, why: st.race === 'Human' ? 'No quinque issued.' : 'Kagune not awakened.' };
    else if (fight.player.rc < 3) out.special = { ok: false, why: 'Not enough RC.' };
    if (st.race === 'Human') out.regen = { ok: false, why: 'Humans cannot regenerate.' };
    else if (hungerEffects(st.hunger, st.race).regen === 0) out.regen = { ok: false, why: 'Too hungry to heal.' };
    if (frenzy) { out.talk = { ok: false, why: 'Frenzy: you cannot find words.' }; out.flee = { ok: false, why: 'Frenzy: you will not run.' }; }
    const usable = (st.inventory || []).filter(i => { const e = itemEffect(i.name); return e && (!e.races || e.races.includes(st.race)); });
    if (!usable.length) out.item = { ok: false, why: 'Nothing usable in your inventory.' };
    return out;
}

/** Resolve one full round: the player's action, then the enemy's reply. Mutates fight and st. */
export function playRound(fight, st, action, opts = {}, rng = Math.random) {
    if (fight.over) return fight;
    fight.round++;
    const P = fight.player, E = fight.enemy, ps = playerStats(st), he = hungerEffects(st.hunger, st.race);
    const lines = [];
    let label = ACTIONS[action]?.label || action;
    P.guard = false; P.evade = false;

    // Hunger can take the wheel.
    if (he.control && action !== 'strike' && action !== 'special' && rng() < he.control) {
        lines.push(`Hunger takes over. You meant to ${label.toLowerCase()}, but your body lunges instead.`);
        action = ps.special && P.rc >= 3 ? 'special' : 'strike';
        label = ACTIONS[action].label + ' (lost control)';
    }
    const atkBonus = ps.atk + he.atk + P.edge;
    P.edge = 0;

    if (action === 'strike' || action === 'special') {
        const special = action === 'special';
        if (special) P.rc -= 3;
        const mu = special ? matchup(ps.special, E.type) : 0;
        const roll = d(20, rng);
        const total = roll + atkBonus + (special ? 2 : 0) + mu * 2;
        const def = E.def + (E.evade ? 4 : 0);
        const what = special ? (st.race === 'Human' ? `your quinque${ps.specialName ? ' ' + ps.specialName : ''}` : `your ${ps.specialName}`) : 'a strike';
        if (roll === 1) lines.push(`You go in with ${what} and it goes wrong: a clean miss that leaves you open (rolled 1).`);
        else if (roll === 20 || total >= def) {
            let dmg = special ? d(8, rng) + d(8, rng) + ps.atk : d(6, rng) + Math.floor(ps.atk / 2);
            if (mu > 0) dmg = Math.round(dmg * 1.25);
            if (mu < 0) dmg = Math.round(dmg * 0.8);
            if (roll === 20) dmg *= 2;
            if (E.guard) dmg = Math.ceil(dmg / 2);
            dmg = Math.max(1, dmg);
            E.hp = Math.max(0, E.hp - dmg);
            lines.push(`${roll === 20 ? 'Critical! ' : ''}You hit ${E.name} with ${what} for ${dmg} damage (rolled ${roll}, total ${total} vs ${def}).${mu > 0 ? ' Your type has the edge.' : mu < 0 ? ' Their type resists yours.' : ''}${E.guard ? ' They guarded and took half.' : ''}`);
        } else lines.push(`You attack with ${what} and miss (rolled ${roll}, total ${total} vs ${def}).`);
        if (special) st.hunger = clamp(st.hunger + (st.race === 'Human' ? 0 : 3), 0, 100);
    } else if (action === 'guard') {
        P.guard = true; P.rc = Math.min(P.maxRc, P.rc + 2);
        lines.push('You set your guard and catch your breath (+2 RC).');
    } else if (action === 'evade') {
        P.evade = true;
        lines.push('You stay light on your feet, watching for the opening (+4 defence this round).');
    } else if (action === 'regen') {
        const heal = Math.max(1, Math.round((d(10, rng) + ps.regen) * Math.max(he.regen, 0.25)));
        P.hp = Math.min(P.maxHp, P.hp + heal);
        st.hunger = clamp(st.hunger + 6, 0, 100);
        lines.push(`You force the wound closed: +${heal} HP. The effort makes you hungrier.`);
    } else if (action === 'item') {
        const item = (st.inventory || []).find(i => same(i.name, opts.item || '')) ||
            (st.inventory || []).find(i => { const e = itemEffect(i.name); return e && (!e.races || e.races.includes(st.race)); });
        const eff = item && itemEffect(item.name);
        if (!eff) lines.push('You fumble for something useful and find nothing.');
        else {
            const bits = [];
            if (eff.heal) { P.hp = Math.min(P.maxHp, P.hp + eff.heal); bits.push(`+${eff.heal} HP`); }
            if (eff.hunger) { st.hunger = clamp(st.hunger + eff.hunger, 0, 100); bits.push('hunger eased'); }
            if (eff.stamina) { P.rc = Math.min(P.maxRc, P.rc + eff.stamina); bits.push(`+${eff.stamina} RC`); }
            st.inventory = st.inventory.filter(i => i !== item);
            fight.used = [...(fight.used || []), item.name];
            lines.push(`You use the ${item.name}: ${bits.join(', ')}.`);
        }
    } else if (action === 'talk') {
        const fear = repInfo(st.rep || 0, repTrack(st.race, st.side)).index;
        const hurt = E.hp <= E.maxHp * 0.25 ? 5 : E.hp <= E.maxHp * 0.5 ? 2 : 0;
        const roll = d(20, rng), total = roll + Math.floor(fear / 2) + hurt;
        const dc = 12 + THREAT_ORDER.indexOf(E.threat) + (/frenz|starv|bloodthirst/i.test(E.stance) ? 4 : 0);
        if (total >= dc) {
            fight.over = true; fight.outcome = 'talked';
            lines.push(`Your words land (rolled ${roll}, total ${total} vs ${dc}). ${E.name} backs off. Nobody has to die tonight.`);
        } else lines.push(`${E.name} isn't listening (rolled ${roll}, total ${total} vs ${dc}).`);
    } else if (action === 'flee') {
        const speed = ps.special === 'Ukaku' ? 3 : ps.special === 'Bikaku' ? 1 : 0;
        const roll = d(20, rng), total = roll + speed + (P.hp < P.maxHp / 3 ? -2 : 0);
        const dc = 10 + THREAT_ORDER.indexOf(E.threat);
        if (total >= dc) { fight.over = true; fight.outcome = 'fled'; lines.push(`You break away and lose them (rolled ${roll}, total ${total} vs ${dc}).`); }
        else lines.push(`You try to run but ${E.name} cuts you off (rolled ${roll}, total ${total} vs ${dc}).`);
    }

    if (!fight.over && E.hp <= 0) { fight.over = true; fight.outcome = 'won'; lines.push(`${E.name} goes down and does not get up. The fight is yours. What you do with them is your choice.`); }

    if (!fight.over) lines.push(...enemyTurn(fight, st, rng));
    if (!fight.over && P.hp <= 0) { fight.over = true; fight.outcome = 'lost'; lines.push('You fall. Whether you wake up, and where, is up to the story.'); }

    // Passive ghoul healing between exchanges.
    if (!fight.over && st.race !== 'Human' && he.regen > 0 && P.hp < P.maxHp) {
        const h = Math.floor(ps.regen * he.regen / 3);
        if (h > 0) { P.hp = Math.min(P.maxHp, P.hp + h); lines.push(`Your body knits itself: +${h} HP.`); }
    }
    if (!fight.over && E.regen && E.hp > 0 && E.hp < E.maxHp) E.hp = Math.min(E.maxHp, E.hp + E.regen);
    P.rc = Math.min(P.maxRc, P.rc + 1 + Math.max(he.stamina, -1));
    E.rc = Math.min(E.maxRc, E.rc + 1);
    E.guard = false; E.evade = false;

    if (he.note && fight.round === 1) lines.push(he.note);

    const entry = { round: fight.round, action: label, lines, hp: P.hp, enemyHp: E.hp };
    fight.log.push(entry);
    fight.pending.push(entry);
    st.hp = P.hp;
    return fight;
}

function enemyTurn(fight, st, rng, ambush = false) {
    const P = fight.player, E = fight.enemy, lines = [];
    const isGhoul = E.race === 'Ghoul' || E.race === 'Half-Ghoul';
    // Weak enemies may run when beaten.
    if (!ambush && E.hp <= E.maxHp * 0.2 && THREAT_ORDER.indexOf(E.threat) <= 2 && rng() < 0.35) {
        fight.over = true; fight.outcome = 'enemy_fled';
        lines.push(`${E.name} breaks and runs.`);
        return lines;
    }
    const r = rng();
    let move = 'attack';
    if (E.rc >= 3 && (E.type || E.race === 'Investigator') && r < 0.45) move = 'special';
    else if (r > 0.9) move = 'guard';
    if (move === 'guard') { E.guard = true; lines.push(`${E.name} falls back and guards.`); return lines; }
    const special = move === 'special';
    if (special) E.rc -= 3;
    const ps = playerStats(st), he = hungerEffects(st.hunger, st.race);
    const mu = special ? matchup(E.type, ps.special && ps.special !== 'Quinque' ? ps.special : null) : 0;
    const roll = d(20, rng);
    const total = roll + E.atk + (special ? 2 : 0) + mu * 2;
    const def = ps.def + he.def + (P.evade ? 4 : 0);
    const what = special ? (isGhoul ? `their ${E.type || 'kagune'}` : 'their quinque') : 'a blow';
    if (roll !== 1 && (roll === 20 || total >= def)) {
        let dmg = special ? d(8, rng) + d(8, rng) + E.atk : d(6, rng) + Math.floor(E.atk / 2);
        if (mu > 0) dmg = Math.round(dmg * 1.25);
        if (mu < 0) dmg = Math.round(dmg * 0.8);
        if (roll === 20) dmg *= 2;
        if (P.guard) dmg = Math.ceil(dmg / 2);
        dmg = Math.max(1, dmg);
        P.hp = Math.max(0, P.hp - dmg);
        lines.push(`${roll === 20 ? 'Critical! ' : ''}${E.name} hits you with ${what} for ${dmg} damage (rolled ${roll}, total ${total} vs ${def}).${P.guard ? ' Your guard took half.' : ''}`);
    } else {
        lines.push(`${E.name} comes at you with ${what} and misses (rolled ${roll}, total ${total} vs ${def}).`);
        if (P.evade) { P.edge = 2; lines.push('You saw it coming. +2 to your next attack.'); }
    }
    return lines;
}

/** After a fight: reputation change and notes for the story. */
export function fightResult(fight, st) {
    const track = repTrack(st.race, st.side);
    const base = (THREATS[fight.enemy.threat] || THREATS.C).rep;
    const enemyIsCCG = fight.enemy.race === 'Investigator';
    let rep = 0;
    const notes = [];
    switch (fight.outcome) {
        case 'won':
            rep = base;
            if (track === 'ghoul' && enemyIsCCG) { rep = Math.round(base * 1.5); notes.push('Downing an investigator draws the CCG\'s full attention.'); }
            if (track === 'ccg' && fight.enemy.race === 'Human') { rep = -base; notes.push('An investigator hurting a human will be reported.'); }
            if (track === 'civilian') rep = Math.round(base / 2);
            break;
        case 'talked': rep = Math.round(base / 3); notes.push('Ended without blood. Some will call it mercy, some weakness.'); break;
        case 'enemy_fled': rep = Math.round(base / 2); notes.push('They got away. They will remember your face, or your mask.'); break;
        case 'fled': rep = -5; notes.push('You ran. Word of that travels too.'); break;
        case 'lost': rep = -10; break;
    }
    if (st.race !== 'Human' && track === 'ghoul') {
        if (st.mask) notes.push('Your mask was on: witnesses saw the mask, not your face. Infamy goes to your alias.');
        else if (fight.outcome !== 'talked') notes.push('Your mask was OFF. Anyone who saw this fight saw your real face. Exposure should rise.');
    }
    return { rep, notes };
}

/** The block handed to the bot so it narrates exactly what the dice decided. */
export function narrationBlock(fight, st, result) {
    const P = fight.player, E = fight.enemy;
    const rounds = fight.pending.map(e => `Round ${e.round} - ${e.action}: ${e.lines.join(' ')}`).join('\n');
    const status = fight.over
        ? `FIGHT OVER: ${({ won: 'the player won', lost: 'the player lost', fled: 'the player escaped', talked: 'ended by talking', enemy_fled: 'the enemy fled' })[fight.outcome]}.`
        : `FIGHT CONTINUES. Stop the reply at the next moment the player must choose. Do not resolve further blows.`;
    const lines = [
        `[TG FIGHT - ALREADY RESOLVED BY DICE. Narrate these exact events as vivid prose. Do not change who hit, who missed, or the damage. Do not add extra attacks.]`,
        `${st.name || 'The player'} (${st.race}${st.kagune?.type && st.race !== 'Human' ? ', ' + st.kagune.type : ''}${st.ccg?.quinque ? ', quinque ' + st.ccg.quinque : ''}) vs ${E.name} (${E.race}, threat ${E.threat}${E.type ? ', ' + E.type : ''}).`,
        rounds,
        `Player HP ${P.hp}/${P.maxHp} (${hpWord(P.hp, P.maxHp)}). ${E.name} HP ${E.hp}/${E.maxHp} (${hpWord(E.hp, E.maxHp)}).`,
        status,
    ];
    if (fight.over && result) {
        if (result.rep) lines.push(`Reputation ${result.rep > 0 ? '+' : ''}${result.rep}.`);
        lines.push(...result.notes);
        if (fight.outcome === 'won') lines.push('The enemy is down, not necessarily dead. Ask what the player does with them (finish, spare, feed, call it in). Neither side is right; show the cost.');
        lines.push('Update the WORLD STATE panel: Condition from the wounds above, Hunger, Reputation, and remove the Encounter line.');
    } else lines.push('Keep the Encounter line on the panel while the fight lasts.');
    return lines.join('\n');
}

export function hpWord(hp, max) {
    const r = hp / max;
    if (hp <= 0) return 'down';
    if (r > 0.85) return 'unhurt';
    if (r > 0.6) return 'bruised';
    if (r > 0.35) return 'wounded';
    if (r > 0.15) return 'badly wounded';
    return 'barely standing';
}

/** The compact state block injected every turn so the bot keeps the numbers straight. */
export function stateBlock(st) {
    const ri = repInfo(st.rep || 0, repTrack(st.race, st.side));
    const out = [`[TG TRACKER - player state. Mirror these on the WORLD STATE panel.]`];
    out.push(`Race: ${st.race}. Hunger: ${hungerStage(st.hunger, st.race)}.`);
    out.push(`Reputation: ${st.rep || 0} | ${ri.title} (${ri.label}). ${ri.effect}`);
    if (st.race !== 'Human') {
        const m = masksIn(st.inventory);
        out.push(st.mask ? `Mask: On (${st.maskName || (m[0] && m[0].name) || 'mask'}). Face hidden; witnesses cannot identify the player.` : `Mask: Off. The player's face is visible.${m.length ? '' : ' They own no mask.'}`);
    }
    if (st.inventory?.length) out.push(`Inventory: ${st.inventory.map(i => i.name).join(', ')}.`);
    if (st.fight && !st.fight.over) out.push(`FIGHT IN PROGRESS with ${st.fight.enemy.name} (threat ${st.fight.enemy.threat}). The tracker's dice resolve every blow. Do not resolve the fight yourself. If the player tries to walk away or do something else, the fight is still on: describe the danger and stop. Keep the Encounter line.`);
    return out.join('\n');
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
export function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, Number.isFinite(+v) ? +v : lo)); }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); }
function titleCase(s) { return s.split(' ').map(cap).join(' '); }
function same(a, b) { return String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }

export function defaultState() {
    return {
        name: '', race: 'Human', side: '', role: '', hunger: 20, rep: 0, hp: null,
        mask: false, maskName: '', inventory: [], kagune: {}, ccg: {}, exposure: '', condition: '',
        fight: null, encounter: null, history: [], lastMesId: -1, lastEnded: null,
    };
}

/** Apply a parsed panel to the state. Returns a list of change notes. */
export function applyPanel(st, rows) {
    const notes = [];
    if (rows.character) {
        const c = parseCharacter(rows.character);
        if (c.race && c.race !== st.race) { notes.push(`Race: ${st.race} -> ${c.race}`); st.race = c.race; if (c.race === 'Human') st.mask = false; }
        if (c.name) st.name = c.name;
        st.side = c.side || st.side; st.role = c.role || st.role;
    }
    // A full panel only prints lines that apply, so a missing line means it no longer applies.
    const full = !!rows.character;
    if (rows.kagune) st.kagune = parseKagune(rows.kagune); else if (full) st.kagune = {};
    if (rows.ccg) st.ccg = parseCCG(rows.ccg); else if (full) st.ccg = {};
    if (full && !rows.exposure) st.exposure = '';
    if (full && !rows.condition) st.condition = '';
    if (rows.hunger) {
        const word = rows.hunger.split('|')[0].trim();
        st.hunger = hungerFromStage(word, st.race, st.hunger);
    }
    const repVal = parseReputation(rows.reputation);
    if (repVal != null && repVal !== st.rep) { notes.push(`Reputation ${st.rep} -> ${repVal}`); st.rep = repVal; }
    if (rows.gear || rows.inventory) st.inventory = syncInventory(st.inventory, parseGear(rows.gear || rows.inventory));
    if (rows.exposure) {
        st.exposure = rows.exposure.replace(/\|\s*Mask:.*$/i, '').trim();
        const mk = rows.exposure.match(/Mask:\s*(On|Off)/i);
        if (mk && st.race !== 'Human') st.mask = mk[1].toLowerCase() === 'on' && masksIn(st.inventory).length > 0;
    }
    if (rows.mask && st.race !== 'Human') st.mask = /^on/i.test(rows.mask) && masksIn(st.inventory).length > 0;
    if (rows.condition) st.condition = rows.condition;
    if (rows.encounter) { const e = parseEncounter(rows.encounter); if (e) st.encounter = e; }
    else if (!st.fight) st.encounter = null;
    if (st.mask && !masksIn(st.inventory).length) { st.mask = false; notes.push('Mask removed: none left in inventory.'); }
    return notes;
}

/* ------------------------------------------------------------------ */
/* Fight detection from story prose (fallback when no Encounter line)  */
/* ------------------------------------------------------------------ */

// An attack aimed at the player, or the player attacking someone.
const ATTACK_AT_YOU = /\b(lunges?|lunged|strikes?|struck|attacks?|attacked|charges?|charged|swings?|swung|slashes|slashed|pounces?|pounced|leaps?|leapt|lashes|lashed|stabs?|stabbed|rushes|rushed|comes|came|hurtles|lunging|striking|slashing|charging)\b[^.!?\n]{0,40}\b(at|for|toward|towards|into)\s+(you|your)\b/i;
const KAGUNE_OUT = /\b(kagune|ukaku|koukaku|rinkaku|bikaku|quinque)\b[^.!?\n]{0,50}\b(erupts?|bursts?|unfurls?|tears|lashes|splits|flares?|spears?|whips?|snaps?|swings?|drives?|comes)\b/i;
const YOU_ATTACK = /^\s*\*?\s*(i|you)\s+(attack|lunge at|strike|charge|jump|pounce on|release my kagune|unleash|go for)\b/i;
const FIGHT_CONTEXT = /\b(ghoul|kagune|kakugan|quinque|investigator|dove|mask(ed)?|ccg|claws?|teeth|blood)\b/i;

/**
 * Looks at the newest assistant prose (and optionally the player's last message) for a fight starting.
 * Returns an encounter object, or null. Conservative: needs an attack aimed at the player (or the player
 * attacking) plus Tokyo Ghoul fight vocabulary in the same message.
 */
export function detectFight(prose, rows, userText = '') {
    const text = String(prose || '').replace(/###\s*WORLD STATE\s*###[\s\S]*?(\n\s*\*\*\*|$)/gi, ' ');
    if (!FIGHT_CONTEXT.test(text)) return null;
    const enemyStarts = ATTACK_AT_YOU.test(text) || (KAGUNE_OUT.test(text) && /\byou\b/i.test(text));
    const playerStarts = YOU_ATTACK.test(String(userText || ''));
    if (!enemyStarts && !playerStarts) return null;
    const cast = String(rows?.cast || '').split(/\s*[,;]\s*/).map(s => s.trim()).filter(Boolean);
    const name = cast[0] || guessFoe(text) || 'Unknown attacker';
    const type = (text.match(/\b(Ukaku|Koukaku|Rinkaku|Bikaku)\b/i) || [])[1];
    const race = /\b(quinque|investigator|dove|ccg)\b/i.test(text) && !/\bkagune\b/i.test(text) ? 'Investigator' : 'Ghoul';
    const rated = text.match(/\b(SSS|SS|S|A|B|C)[- ](?:rated|rank|class)\b/i) || text.match(/\brated\s+(SSS|SS|S|A|B|C)\b/i);
    return { name, race, threat: rated ? rated[1].toUpperCase() : (race === 'Investigator' ? 'B' : 'C'), type: type ? type.charAt(0).toUpperCase() + type.slice(1).toLowerCase() : null, stance: playerStarts && !enemyStarts ? 'Target' : 'Hostile', detected: true };
}
function guessFoe(text) {
    const m = text.match(/\b(?:the|a|an)\s+((?:masked\s+)?(?:ghoul|investigator|man|woman|figure|stranger)(?:\s+in\s+(?:a|the)\s+[a-z]+\s+mask)?)\b/i);
    return m ? m[1] : null;
}
