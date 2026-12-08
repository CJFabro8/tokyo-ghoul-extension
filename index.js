// Tokyo Ghoul Tracker — SillyTavern extension (UI layer)
// Game logic lives in core.js. This file owns: SillyTavern wiring, persistence, prompt injection, and the interface.

import * as TG from './core.js';

const KEY = 'tokyo_ghoul_tracker';
const PROMPT_STATE = 'tg_tracker_state';
const PROMPT_FIGHT = 'tg_tracker_fight';
const IN_PROMPT = 0, IN_CHAT = 1;

const ST = () => globalThis.SillyTavern.getContext();

/* =====================================================================
   Settings and per-chat state
   ===================================================================== */

function settings() {
    const c = ST();
    c.extensionSettings[KEY] ??= {};
    const s = c.extensionSettings[KEY];
    s.enabled ??= true; s.autoFight ??= true; s.opacity ??= 0.92; s.injectState ??= true; s.autoNarrate ??= false;
    s.open ??= true; s.collapsed ??= false; s.pos ??= { x: null, y: null }; s.tab ??= 'overview';
    if (!['overview', 'inventory', 'combat', 'journal'].includes(s.tab)) s.tab = 'overview';
    if (s.opacity < 0.6) s.opacity = 0.92;
    return s;
}
function saveSettings() { ST().saveSettingsDebounced(); }

function state() {
    const c = ST();
    if (!c.chatMetadata) return TG.defaultState();
    c.chatMetadata[KEY] ??= TG.defaultState();
    const st = c.chatMetadata[KEY];
    const d = TG.defaultState();
    for (const k of Object.keys(d)) if (st[k] === undefined) st[k] = d[k];
    return st;
}
function saveState() {
    const c = ST();
    (c.saveMetadataDebounced || c.saveMetadata || (() => {}))();
    pushStatePrompt();
}

// Interface-only state: never saved, survives re-renders.
const ui = { view: 'main', drafts: {}, item: '', lastHp: null, lastEnemyHp: null, logOpen: false };

/* =====================================================================
   Prompt injection
   ===================================================================== */

function setPrompt(key, text, pos, depth, scan) {
    const c = ST();
    if (typeof c.setExtensionPrompt !== 'function') return false;
    c.setExtensionPrompt(key, text, pos, depth, scan);
    return true;
}
function pushStatePrompt() {
    const s = settings();
    if (!s.enabled || !s.injectState || !ST().chatId) { setPrompt(PROMPT_STATE, '', IN_PROMPT, 0, false); return; }
    setPrompt(PROMPT_STATE, TG.stateBlock(state()), IN_CHAT, 4, false);
}
let fightPromptArmed = false;
function armFightPrompt(text) { fightPromptArmed = setPrompt(PROMPT_FIGHT, text, IN_CHAT, 0, true); }
function clearFightPrompt() { setPrompt(PROMPT_FIGHT, '', IN_CHAT, 0, false); fightPromptArmed = false; }

/* =====================================================================
   Reading the WORLD STATE panel
   ===================================================================== */

function scanChat({ detect = true } = {}) {
    const c = ST(), st = state();
    const chat = c.chat || [];
    let i = chat.length - 1;
    while (i >= 0 && (chat[i].is_user || chat[i].is_system)) i--;
    if (i < 0) return false;
    const m = chat[i];
    const key = i + ':' + (m.swipe_id || 0) + ':' + hash(m.mes);
    if (st.lastPanelKey === key) return false;
    st.lastPanelKey = key;
    const rows = TG.lastPanel(m.mes);
    const notes = rows ? TG.applyPanel(st, rows) : [];
    let started = false;
    if (st.fight && rows?.encounter && st.encounter) syncFoeFromStory(st.encounter);
    if (detect && settings().autoFight && !st.fight) {
        const userMsg = [...chat.slice(0, i)].reverse().find(x => x.is_user)?.mes || '';
        const enc = (rows && rows.encounter && st.encounter) || TG.detectFight(m.mes, rows || {}, userMsg);
        if (enc && !recentlyEnded(enc.name, i)) {
            if (!rows?.encounter) enc.detected = true;
            startAuto(enc, i);
            started = true;
        }
    }
    if (!started && st.encounter && !st.fight && st.encounter.key !== key) {
        st.encounter.key = key;
        const s = settings(); s.tab = 'combat'; s.open = true; s.collapsed = false;
        queueToast('Encounter: ' + st.encounter.name, 'alert');
    } else if (!started && notes.length) queueToast(notes.join(' · '));
    saveState();
    return true;
}
function recentlyEnded(name, idx) {
    const le = state().lastEnded;
    return !!le && String(le.name).toLowerCase() === String(name).toLowerCase() && idx <= le.at + 2;
}
function markEnded(name) {
    const st = state();
    st.lastEnded = { name, at: (ST().chat || []).length };
}
function startAuto(enc, idx) {
    const st = state(), s = settings();
    const who = /target|prey|stalk|wary/i.test(enc.stance || '') ? 'player' : 'enemy';
    st.fight = TG.startFight(st, enc, who);
    st.fight.auto = true; st.fight.detected = !!enc.detected; st.fight.startedAt = idx;
    st.encounter = enc;
    s.tab = 'combat'; s.open = true; s.collapsed = false; ui.view = 'main';
    ui.lastHp = null; ui.lastEnemyHp = null;
    queueToast(`Fight started: ${enc.name}${who === 'enemy' ? ' strikes first' : ''}.`, 'alert');
}
function hash(s) { let h = 0; s = String(s); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h.toString(36); }

/* =====================================================================
   Story hand-off and combat flow
   ===================================================================== */

function sendToStory(text) {
    const ta = document.getElementById('send_textarea');
    const button = document.getElementById('send_but');
    if (!ta || !button) { toast('Could not find the chat input.', 'alert'); return; }
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    button.click();
}

const OUTCOME = { won: 'Victory', lost: 'Defeat', fled: 'Escaped', talked: 'Talked down', enemy_fled: 'Enemy fled' };

function narrate(extra) {
    const st = state(), f = st.fight;
    if (!f || !f.pending.length) return;
    armFightPrompt(TG.narrationBlock(f, st, f.over ? f.result : null));
    const last = f.pending[f.pending.length - 1];
    const msg = (extra && extra.trim()) || (f.over
        ? `*[Fight with ${f.enemy.name}: ${OUTCOME[f.outcome].toLowerCase()}${f.choice ? ', ' + f.choice : ''}]*`
        : `*[Fight, round ${last.round}: ${last.action}]*`);
    f.narrated = (f.narrated || 0) + f.pending.length;
    f.pending = [];
    ui.drafts.narrate = ''; ui.drafts.say = '';
    if (f.over && f.choiceMade) {
        st.history.unshift(summary(f)); st.history = st.history.slice(0, 30);
        markEnded(f.enemy.name);
        st.fight = null; st.encounter = null; ui.logOpen = false;
    }
    saveState(); render();
    sendToStory(msg);
}
function summary(f) {
    return { vs: f.enemy.name, race: f.enemy.race, threat: f.enemy.threat, outcome: f.outcome, rounds: f.round, rep: f.result?.rep || 0, choice: f.choice || '' };
}
function beginFight(enc, who) {
    const st = state();
    st.fight = TG.startFight(st, enc, who);
    st.encounter = enc;
    settings().tab = 'combat';
    ui.lastHp = null; ui.lastEnemyHp = null;
    saveState(); render();
    if (settings().autoNarrate) narrate();
}
function act(action, opts = {}) {
    const st = state(), f = st.fight;
    if (!f || f.over) return;
    ui.lastHp = f.player.hp; ui.lastEnemyHp = f.enemy.hp;
    TG.playRound(f, st, action, opts);
    if (f.over) finishFight();
    saveState(); render();
    if (settings().autoNarrate && !f.over) narrate(opts.say);
}
function finishFight() {
    const st = state(), f = st.fight;
    f.result = TG.fightResult(f, st);
    st.rep = (st.rep || 0) + f.result.rep;
    st.hunger = TG.clamp(st.hunger + (st.race === 'Human' ? 3 : 8), 0, 100);
    if (f.outcome !== 'won') f.choiceMade = true;
    queueToast(`${OUTCOME[f.outcome]}. Reputation ${signed(f.result.rep)}.`, f.outcome === 'lost' ? 'alert' : '');
}
function afterChoice(choice) {
    const st = state(), f = st.fight;
    if (!f) return;
    f.choice = choice; f.choiceMade = true;
    if (choice === 'feed') {
        const ghoulMeat = f.enemy.race === 'Ghoul' || f.enemy.race === 'Half-Ghoul';
        st.hunger = TG.clamp(st.hunger - (ghoulMeat ? 40 : 65), 0, 100);
        f.result.notes.push(ghoulMeat ? 'The player feeds on the ghoul. Ghoul flesh fills less and tastes wrong; cannibalism has a cost (see Kakuja).' : 'The player feeds. Hunger eases. Someone will find what is left, or notice who is missing.');
    }
    if (choice === 'spare') f.result.notes.push('The player spares them. A spared enemy remembers.');
    if (choice === 'finish') f.result.notes.push('The player finishes them. Show the weight of it.');
    if (choice === 'report') f.result.notes.push('The player calls it in to the CCG.');
    if (choice === 'leave') f.result.notes.push('The player leaves them where they fell.');
    f.pending.push({ round: f.round, action: 'Aftermath: ' + choice, lines: [] });
    saveState(); render();
}
// The story (never the player) can correct the opponent while a fight is live.
function syncFoeFromStory(enc) {
    const f = state().fight;
    if (!f || f.over) return false;
    const E = f.enemy;
    if (E.threat === enc.threat && E.race === enc.race && (E.type || null) === (enc.type || null)) { f.detected = false; return false; }
    const ratio = E.maxHp ? E.hp / E.maxHp : 1;
    const fresh = TG.enemyFrom({ name: f.detected ? enc.name : E.name, race: enc.race, threat: enc.threat, type: enc.type, stance: E.stance });
    fresh.hp = Math.max(1, Math.round(fresh.maxHp * ratio));
    fresh.rc = Math.min(fresh.maxRc, E.rc);
    f.enemy = fresh; f.detected = false;
    queueToast(`The story identifies your opponent: ${fresh.name}, threat ${fresh.threat}.`);
    return true;
}
function abandonFight() {
    const st = state();
    if (!st.fight) return;
    markEnded(st.fight.enemy.name);
    st.fight = null; st.encounter = null; clearFightPrompt();
    saveState(); render(); toast('Fight cancelled. Nothing was sent to the story.');
}

/* =====================================================================
   Icon system: one stroke style on a 24px grid, rendered at 12–18px
   ===================================================================== */

const P = {
    overview: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
    inventory: '<path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
    combat: '<path d="M4 4l9 9M20 4l-9 9M14.5 17.5l3 3M9.5 17.5l-3 3M12.5 15.5l4-4M11.5 15.5l-4-4"/>',
    journal: '<path d="M6 4h10l2 2v14H6z"/><path d="M9 9h6M9 13h6M9 17h4"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    collapse: '<path d="M6 14l6-6 6 6"/>',
    expand: '<path d="M6 10l6 6 6-6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    back: '<path d="M14 6l-6 6 6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>',
    send: '<path d="M4 12l16-8-6 16-2.5-6.5L4 12z"/>',
    heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    rc: '<path d="M12 3c3 4.2 5 7 5 10a5 5 0 0 1-10 0c0-3 2-5.8 5-10z"/>',
    hunger: '<path d="M7 4v6a2 2 0 0 0 4 0V4M9 10v10M16 4c-1.7 1.3-2.5 3.5-2.5 6.5H16V20"/>',
    rep: '<circle cx="12" cy="9" r="5"/><path d="M9 13.5L8 21l4-2 4 2-1-7.5"/>',
    mask: '<path d="M4 6c4-1.6 12-1.6 16 0 0 7-3.4 13-8 13S4 13 4 6z"/><path d="M6.8 10.6c1.2-1.4 3-1.4 4.2 0-1.2 1-3 1-4.2 0zM13 10.6c1.2-1.4 3-1.4 4.2 0-1.2 1-3 1-4.2 0z" fill="currentColor"/><path d="M10 15.5h4"/>',
    strike: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    special: '<path d="M13 3L5 13h6l-1 8 8-10h-6l1-8z"/>',
    guard: '<path d="M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6l7-3z"/>',
    evade: '<path d="M4 17c4 0 5-10 9-10h7M16 4l4 3-4 3M4 7h3"/>',
    regen: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/>',
    item: '<path d="M4 8l8-4 8 4v8l-8 4-8-4V8z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
    talk: '<path d="M5 5h14v10H10l-5 4V5z"/>',
    flee: '<path d="M10 4h8v16h-8M3 12h11M10 8l4 4-4 4"/>',
    alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17v.5"/>',
    eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
    body: '<circle cx="12" cy="5" r="2"/><path d="M12 8v7M8 11h8M9 21l3-6 3 6"/>',
    check: '<path d="M5 12l5 5 9-10"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    link: '<path d="M10 14l4-4M8 12l-2 2a3 3 0 0 0 4 4l2-2M16 12l2-2a3 3 0 0 0-4-4l-2 2"/>',
};
function icon(name, size = 16, cls = '') {
    const span = document.createElement('span');
    span.className = 'tg-ico' + (cls ? ' ' + cls : '');
    span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
    return span;
}

// Race portraits: filled art in the same palette.
const PORTRAIT = {
    Human: `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="#1a1a1d"/><circle cx="32" cy="25" r="10" fill="#7d7b78"/><path d="M12 64c2-14 10-21 20-21s18 7 20 21" fill="#7d7b78"/></svg>`,
    Ghoul: `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="#0d0b0c"/><path d="M6 32c8-11 17-16 26-16s18 5 26 16c-8 11-17 16-26 16S14 43 6 32z" fill="#000"/><path d="M14 30c4-1.5 7 0 10 1M50 30c-4-1.5-7 0-10 1M17 37c3 0 6-1.6 8-2.6M47 37c-3 0-6-1.6-8-2.6" stroke="#6e0f1d" stroke-width="1.2" fill="none"/><circle cx="32" cy="32" r="8.5" fill="#b0182d"/><circle cx="32" cy="32" r="3.2" fill="#000"/></svg>`,
    'Half-Ghoul': `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><clipPath id="tgcl"><rect width="32" height="64"/></clipPath><clipPath id="tgcr"><rect x="32" width="32" height="64"/></clipPath></defs><rect width="64" height="64" fill="#121114"/><g clip-path="url(#tgcl)"><path d="M6 32c8-11 17-16 26-16s18 5 26 16c-8 11-17 16-26 16S14 43 6 32z" fill="#cfcac3"/><circle cx="32" cy="32" r="8.5" fill="#46484d"/></g><g clip-path="url(#tgcr)"><path d="M6 32c8-11 17-16 26-16s18 5 26 16c-8 11-17 16-26 16S14 43 6 32z" fill="#000"/><path d="M50 30c-4-1.5-7 0-10 1M47 37c-3 0-6-1.6-8-2.6" stroke="#6e0f1d" stroke-width="1.2" fill="none"/><circle cx="32" cy="32" r="8.5" fill="#b0182d"/></g><circle cx="32" cy="32" r="3.2" fill="#000"/></svg>`,
    Investigator: `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" fill="#1a1a1d"/><circle cx="32" cy="24" r="9" fill="#8e8c88"/><path d="M12 64c2-14 10-21 20-21s18 7 20 21" fill="#38383e"/><path d="M28 43l4 9 4-9" fill="#cfcac3"/></svg>`,
};
function portrait(race, size = 'md') {
    const d = document.createElement('div');
    d.className = `tg-portrait tg-portrait--${size}`;
    d.dataset.race = race;
    d.innerHTML = PORTRAIT[race] || PORTRAIT.Human;
    return d;
}

/* =====================================================================
   Component toolkit
   ===================================================================== */

function h(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'html') n.innerHTML = v;
        else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) n.style.setProperty(sk, sv);
        else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false && kid !== '') n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return n;
}
const capFirst = s => s.charAt(0).toUpperCase() + s.slice(1);
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n);

/** Button. variant: primary | secondary | ghost | danger. size: sm | md. */
function btn(label, onclick, { variant = 'secondary', ic, size = 'md', title, disabled, cls = '' } = {}) {
    return h('button', { type: 'button', class: `tg-btn tg-btn--${variant} tg-btn--${size}${label ? '' : ' tg-btn--icon'} ${cls}`.trim(), onclick, title, disabled: disabled || null, 'aria-label': title || label || null },
        ic ? icon(ic, size === 'sm' ? 14 : 16) : null, label ? h('span', { class: 'tg-btn__label' }, label) : null);
}
function iconBtn(ic, onclick, title, cls = '') {
    return h('button', { type: 'button', class: 'tg-iconbtn' + (cls ? ' ' + cls : ''), onclick, title, 'aria-label': title }, icon(ic, 16));
}
function card(title, opts = {}, ...body) {
    return h('section', { class: 'tg-card' + (opts.cls ? ' ' + opts.cls : '') },
        title ? h('header', { class: 'tg-card__head' }, opts.ic ? icon(opts.ic, 14, 'tg-card__ic') : null, h('h3', { class: 'tg-card__title' }, title), opts.aside ? h('div', { class: 'tg-card__aside' }, opts.aside) : null) : null,
        ...body);
}
function meter(value, max, { tone = 'neutral', label, size = 'md', segments, flash } = {}) {
    const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
    const m = h('div', { class: `tg-meter tg-meter--${tone} tg-meter--${size}${flash ? ' is-hit' : ''}`, role: 'meter', 'aria-valuenow': value, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-label': label || null },
        h('div', { class: 'tg-meter__fill', style: { width: pct + '%' } }));
    if (segments) for (let i = 1; i < segments; i++) m.append(h('i', { class: 'tg-meter__tick', style: { left: (i / segments * 100) + '%' } }));
    return m;
}
function kv(label, value, wide) { return h('div', { class: 'tg-kv' + (wide ? ' tg-kv--wide' : '') }, h('dt', {}, label), h('dd', {}, value ?? '—')); }
function chip(text, tone = 'neutral', ic) { return h('span', { class: `tg-chip tg-chip--${tone}` }, ic ? icon(ic, 12) : null, text); }
function segmented(options, value, onchange, { label } = {}) {
    return h('div', { class: 'tg-seg', role: 'radiogroup', 'aria-label': label || null },
        ...options.map(([v, text, title]) => h('button', {
            type: 'button', role: 'radio', 'aria-checked': String(v === value), class: 'tg-seg__opt' + (v === value ? ' is-on' : ''), title: title || null,
            onclick: () => onchange(v),
        }, text)));
}
function toggle(checked, onchange, label, hint) {
    const input = h('input', { type: 'checkbox', class: 'tg-switch__input', role: 'switch', checked: checked || null, onchange: e => onchange(e.target.checked) });
    return h('label', { class: 'tg-switch' },
        h('span', { class: 'tg-switch__text' }, h('span', { class: 'tg-switch__label' }, label), hint ? h('span', { class: 'tg-switch__hint' }, hint) : null),
        input, h('span', { class: 'tg-switch__track', 'aria-hidden': 'true' }, h('span', { class: 'tg-switch__thumb' })));
}
function textInput(key, placeholder, { onEnter } = {}) {
    const i = h('input', { type: 'text', class: 'tg-input', placeholder, value: ui.drafts[key] || '', 'aria-label': placeholder, autocomplete: 'off', 'data-key': key });
    i.addEventListener('input', () => { ui.drafts[key] = i.value; });
    if (onEnter) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); onEnter(i.value); } });
    return i;
}
function empty(ic, title, text) {
    return h('div', { class: 'tg-empty' }, icon(ic, 20, 'tg-empty__ic'), h('div', { class: 'tg-empty__title' }, title), text ? h('div', { class: 'tg-empty__text' }, text) : null);
}

let toastTimer = null, toastQueued = null;
function queueToast(text, tone) { toastQueued = [text, tone]; }
function toast(text, tone = '') {
    const t = document.getElementById('tg-toast'); if (!t) return;
    t.className = 'tg-toast is-show' + (tone ? ' tg-toast--' + tone : '');
    t.textContent = text;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('is-show'), 3200);
}

/* =====================================================================
   Derived view data
   ===================================================================== */

const HUNGER_TONE = { Sated: 'calm', Fed: 'calm', Peckish: 'warn', Hungry: 'warn', Starving: 'danger', Frenzy: 'frenzy' };
const EXPOSURE = ['Clean', 'Whispered', 'Noticed', 'Profiled', 'Hunted'];

function profile(st) {
    const ps = TG.playerStats(st);
    const f = st.fight;
    const track = TG.repTrack(st.race, st.side);
    return {
        ps, track,
        hp: f ? f.player.hp : (st.hp ?? ps.hp), maxHp: f ? f.player.maxHp : ps.hp,
        rc: f ? f.player.rc : ps.rc, maxRc: f ? f.player.maxRc : ps.rc,
        rep: TG.repInfo(st.rep || 0, track), stage: TG.hungerStage(st.hunger, st.race),
        hungerFx: TG.hungerEffects(st.hunger, st.race), isGhoul: st.race !== 'Human', isCCG: track === 'ccg',
    };
}
const specialName = st => st.race === 'Human' ? 'Quinque' : 'Kagune';

/* =====================================================================
   Shell
   ===================================================================== */

let root, launcher;

function render() {
    if (!root) return;
    const s = settings(), st = state();
    const chatOpen = !!ST().chatId;
    root.style.setProperty('--tg-alpha', s.opacity);
    root.hidden = !(s.enabled && s.open && chatOpen);
    launcher.hidden = !(s.enabled && chatOpen) || !root.hidden;
    launcher.replaceChildren(portrait(st.race, 'sm'));
    launcher.classList.toggle('is-alert', !!st.encounter && !st.fight);
    launcher.title = 'Open Tokyo Ghoul Tracker';
    launcher.setAttribute('aria-label', launcher.title);
    if (root.hidden) return;

    // Keep scroll and focus across re-renders.
    const prevScroll = root.querySelector('.tg-content')?.scrollTop || 0;
    const focusKey = document.activeElement?.dataset?.key;
    placePanel();
    const pr = profile(st);
    root.classList.toggle('is-collapsed', !!s.collapsed && ui.view !== 'settings');
    root.dataset.race = st.race;

    const parts = [appBar(s)];
    if (ui.view === 'settings') parts.push(settingsView(s));
    else {
        parts.push(identity(st, pr, s.collapsed));
        if (!s.collapsed) {
            parts.push(nav(st, s));
            const content = h('div', { class: 'tg-content', role: 'tabpanel' });
            if (s.tab === 'overview') content.append(overviewTab(st, pr));
            if (s.tab === 'inventory') content.append(inventoryTab(st, pr));
            if (s.tab === 'combat') content.append(combatTab(st, pr));
            if (s.tab === 'journal') content.append(journalTab(st));
            parts.push(content);
        }
    }
    parts.push(h('div', { id: 'tg-toast', class: 'tg-toast', role: 'status', 'aria-live': 'polite' }));
    root.replaceChildren(...parts);
    const sc = root.querySelector('.tg-content');
    if (sc) sc.scrollTop = prevScroll;
    const log = root.querySelector('.tg-log__list');
    if (log) log.scrollTop = log.scrollHeight;
    if (focusKey) { const el = root.querySelector(`[data-key="${focusKey}"]`); if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); } }
    if (toastQueued) { const [t, tone] = toastQueued; toastQueued = null; toast(t, tone); }
}

function placePanel() {
    const s = settings();
    if (window.innerWidth <= 640 || s.pos.x == null) { root.style.left = ''; root.style.top = ''; root.style.right = ''; return; }
    const x = Math.max(8, Math.min(window.innerWidth - 120, s.pos.x));
    const y = Math.max(8, Math.min(window.innerHeight - 60, s.pos.y));
    root.style.left = x + 'px'; root.style.top = y + 'px'; root.style.right = 'auto';
}

function appBar(s) {
    const settingsMode = ui.view === 'settings';
    return h('header', { class: 'tg-appbar', 'data-drag': '' },
        settingsMode
            ? iconBtn('back', () => { ui.view = 'main'; render(); }, 'Back')
            : h('span', { class: 'tg-brand', 'aria-hidden': 'true' }),
        h('div', { class: 'tg-appbar__title' }, settingsMode ? 'Settings' : h('span', {}, 'Tokyo Ghoul', h('span', { class: 'tg-appbar__sub' }, 'Tracker'))),
        h('div', { class: 'tg-appbar__actions' },
            settingsMode ? null : iconBtn('settings', () => { ui.view = 'settings'; render(); }, 'Settings'),
            settingsMode ? null : iconBtn(s.collapsed ? 'expand' : 'collapse', () => { s.collapsed = !s.collapsed; saveSettings(); render(); }, s.collapsed ? 'Expand panel' : 'Collapse panel'),
            iconBtn('close', () => { s.open = false; ui.view = 'main'; saveSettings(); render(); }, 'Hide panel')));
}

function identity(st, pr, compact) {
    const masks = TG.masksIn(st.inventory);
    const roleBits = [st.side || (pr.isCCG ? 'CCG' : 'Unaffiliated'), st.role].filter(Boolean);
    const maskCtl = pr.isGhoul ? h('button', {
        type: 'button', class: 'tg-mask' + (st.mask ? ' is-on' : ''), role: 'switch', 'aria-checked': String(!!st.mask),
        disabled: !masks.length || null, 'aria-label': 'Mask',
        title: masks.length ? (st.mask ? `Wearing: ${st.maskName}. Click to take it off.` : `Put on: ${(masks.find(m => m.name === st.maskName) || masks[0]).name}`) : 'You need a mask in your inventory first.',
        onclick: () => {
            if (!masks.length) return;
            st.mask = !st.mask;
            if (st.mask) st.maskName = (masks.find(m => m.name === st.maskName) || masks[0]).name;
            queueToast(st.mask ? `Mask on: ${st.maskName}` : 'Mask off. Your face is visible.');
            saveState(); render();
        },
    }, icon('mask', 14), h('span', { class: 'tg-mask__state' }, st.mask ? 'Mask on' : 'Mask off')) : null;

    return h('section', { class: 'tg-identity' + (compact ? ' is-compact' : '') },
        h('div', { class: 'tg-identity__row' },
            portrait(st.race, compact ? 'sm' : 'md'),
            h('div', { class: 'tg-identity__text' },
                h('div', { class: 'tg-identity__name' }, st.name || 'Unnamed'),
                h('div', { class: 'tg-identity__meta' },
                    h('span', { class: 'tg-race tg-race--' + st.race.toLowerCase().replace(/[^a-z]/g, '') }, st.race),
                    h('span', { class: 'tg-identity__bit' }, roleBits[0])),
                roleBits[1] && !compact ? h('div', { class: 'tg-identity__role' }, roleBits[1]) : null),
            maskCtl),
        h('div', { class: 'tg-vitals' },
            vital('heart', 'HP', pr.hp, pr.maxHp, meter(pr.hp, pr.maxHp, { tone: 'blood', size: 'sm', label: 'Health' })),
            vital('rc', pr.isGhoul ? 'RC' : 'Stamina', pr.rc, pr.maxRc, meter(pr.rc, pr.maxRc, { tone: 'rc', size: 'sm', label: 'RC' })),
            vital('hunger', 'Hunger', pr.stage, null, meter(st.hunger, 100, { tone: HUNGER_TONE[pr.stage], size: 'sm', label: 'Hunger' }), 'is-' + HUNGER_TONE[pr.stage])));
}
function vital(ic, label, value, max, m, cls = '') {
    return h('div', { class: 'tg-vital' + (cls ? ' ' + cls : '') },
        h('div', { class: 'tg-vital__top' }, icon(ic, 12, 'tg-vital__ic'), h('span', { class: 'tg-vital__label' }, label),
            h('span', { class: 'tg-vital__value' }, String(value), max != null ? h('small', {}, '/' + max) : null)),
        m);
}

function nav(st, s) {
    const tabs = [['overview', 'Overview'], ['inventory', 'Inventory'], ['combat', 'Combat'], ['journal', 'Journal']];
    return h('nav', { class: 'tg-nav', role: 'tablist', 'aria-label': 'Sections' }, ...tabs.map(([id, label]) => {
        const badge = id === 'combat' && (st.fight ? h('span', { class: 'tg-nav__dot is-live', title: 'Fight in progress' }) : st.encounter ? h('span', { class: 'tg-nav__dot is-alert', title: 'Encounter' }) : null);
        return h('button', { type: 'button', role: 'tab', 'aria-selected': String(s.tab === id), class: 'tg-nav__tab' + (s.tab === id ? ' is-on' : ''), onclick: () => { s.tab = id; saveSettings(); render(); } },
            icon(id, 15), h('span', { class: 'tg-nav__label' }, label), badge);
    }));
}

/* =====================================================================
   Overview: character dashboard
   ===================================================================== */

function overviewTab(st, pr) {
    const wrap = h('div', { class: 'tg-stack' });
    if (st.encounter && !st.fight) wrap.append(encounterBanner(st));
    if (st.fight) wrap.append(fightBanner(st));
    wrap.append(reputationCard(st, pr), hungerCard(st, pr), combatProfileCard(st, pr), conditionCard(st, pr));
    return wrap;
}
function encounterBanner(st) {
    const e = st.encounter;
    return h('button', { type: 'button', class: 'tg-banner', onclick: () => { settings().tab = 'combat'; saveSettings(); render(); } },
        icon('alert', 16, 'tg-banner__ic'), h('span', { class: 'tg-banner__text' }, h('strong', {}, 'Encounter'), h('span', {}, `${e.name} · Threat ${e.threat}`)), h('span', { class: 'tg-banner__go' }, 'Respond'));
}
function fightBanner(st) {
    const f = st.fight;
    return h('button', { type: 'button', class: 'tg-banner tg-banner--live', onclick: () => { settings().tab = 'combat'; saveSettings(); render(); } },
        icon('combat', 16, 'tg-banner__ic'), h('span', { class: 'tg-banner__text' }, h('strong', {}, f.over ? OUTCOME[f.outcome] : 'In combat'), h('span', {}, `${f.enemy.name} · ${f.round === 0 ? 'Opening' : 'Round ' + f.round}`)), h('span', { class: 'tg-banner__go' }, 'Return'));
}

function reputationCard(st, pr) {
    const r = pr.rep;
    const tone = { ghoul: 'blood', ccg: 'dove', civilian: 'ash' }[pr.track];
    return card(r.label, {
        ic: 'rep', cls: 'tg-rep tg-rep--' + pr.track,
    },
        h('div', { class: 'tg-rep__main' },
            h('div', { class: 'tg-rep__num' }, String(st.rep || 0)),
            h('div', { class: 'tg-rep__titles' },
                h('div', { class: 'tg-rep__title' }, r.title),
                h('div', { class: 'tg-rep__next' }, r.next ? `${r.next.at - (st.rep || 0)} to ${r.next.title}` : 'Highest tier reached'))),
        meter(r.pct, 100, { tone, size: 'sm', label: 'Progress to next tier' }),
        h('p', { class: 'tg-note' }, r.effect));
}

function hungerCard(st, pr) {
    const table = TG.hungerTable(st.race);
    const idx = table.findIndex(([n]) => n === pr.stage);
    const scale = h('ol', { class: 'tg-scale tg-scale--' + table.length, 'aria-label': 'Hunger stages' },
        ...table.map(([name], i) => h('li', { class: 'tg-scale__step' + (i === idx ? ' is-on is-' + HUNGER_TONE[name] : i < idx ? ' is-past' : '') }, h('i', {}), h('span', {}, name))));
    const fx = pr.hungerFx;
    const effects = [];
    if (fx.atk) effects.push(chip(`ATK ${signed(fx.atk)}`, fx.atk > 0 ? 'blood' : 'warn'));
    if (fx.def) effects.push(chip(`DEF ${signed(fx.def)}`, 'warn'));
    if (pr.isGhoul) effects.push(chip(`Healing ×${fx.regen}`, fx.regen >= 1 ? 'calm' : fx.regen > 0 ? 'warn' : 'danger'));
    if (fx.stamina) effects.push(chip(`RC ${signed(fx.stamina)} per round`, fx.stamina > 0 ? 'calm' : 'warn'));
    if (fx.control) effects.push(chip(`${Math.round(fx.control * 100)}% lose control`, 'danger'));
    if (!effects.length) effects.push(chip('No effects', 'neutral'));
    return card('Hunger', { ic: 'hunger', aside: h('span', { class: 'tg-card__meta' }, pr.isGhoul ? 'Ghoul physiology' : 'Human') },
        scale,
        h('div', { class: 'tg-chips' }, ...effects),
        fx.note ? h('p', { class: 'tg-note' }, capFirst(fx.note.replace(/^[A-Za-z]+:\s*/, ''))) : null,
        h('p', { class: 'tg-card__src' }, 'Set by the Hunger line in the story.'));
}

function combatProfileCard(st, pr) {
    const ps = pr.ps;
    const specs = [];
    if (pr.isGhoul) specs.push(spec('Kagune', st.kagune?.type ? typeTag(st.kagune.type) : 'Unknown'), spec('Control', st.kagune?.stage || '—'), spec('RC level', st.kagune?.rc || '—'));
    if (pr.isCCG || st.ccg?.rank) specs.push(spec('Rank', (st.ccg?.rank || '—').replace(' Investigator', '')), spec('Quinque', st.ccg?.quinque || 'None issued', true));
    if (!pr.isGhoul && !pr.isCCG) specs.push(spec('Training', 'Civilian'), spec('Weapon', 'None'), spec('Kagune', 'None'));
    specs.push(spec('Attack', '+' + ps.atk, false, true), spec('Defence', ps.def, false, true), spec('Max HP', ps.hp, false, true));
    return card('Combat profile', { ic: 'combat' }, h('dl', { class: 'tg-specs' }, ...specs));
}
function spec(label, value, wide, num) {
    return h('div', { class: 'tg-spec' + (wide ? ' tg-spec--wide' : '') + (num ? ' tg-spec--num' : '') }, h('dt', {}, label), h('dd', {}, value));
}
function stat(label, value) { return h('div', { class: 'tg-stat' }, h('span', { class: 'tg-stat__v' }, String(value)), h('span', { class: 'tg-stat__l' }, label)); }
function typeTag(type) { return h('span', { class: 'tg-type tg-type--' + String(type).toLowerCase() }, h('i', {}), type); }

function conditionCard(st, pr) {
    const expLevel = EXPOSURE.findIndex(l => (st.exposure || '').toLowerCase().startsWith(l.toLowerCase()));
    const expDetail = (st.exposure || '').replace(/^[A-Za-z]+\s*-\s*/, '');
    const m = (st.condition || '').match(/^(.*?)\s*-\s*(Raw|Treated|Regenerating|Permanent)\s*$/i);
    const injury = m ? m[1] : st.condition;
    const tag = m ? m[2] : null;
    const items = [];
    items.push(h('div', { class: 'tg-cond' },
        h('div', { class: 'tg-cond__label' }, 'Injuries'),
        injury ? h('div', { class: 'tg-cond__value' }, h('span', {}, injury), tag ? chip(tag, { raw: 'danger', treated: 'warn', regenerating: 'calm', permanent: 'neutral' }[tag.toLowerCase()]) : null)
            : h('div', { class: 'tg-cond__value is-muted' }, 'None')));
    if (pr.isGhoul || st.exposure) {
        items.push(h('div', { class: 'tg-cond' },
            h('div', { class: 'tg-cond__label' }, 'Exposure'),
            h('div', { class: 'tg-cond__value' },
                h('span', { class: 'tg-pips', role: 'img', 'aria-label': `Exposure level ${expLevel + 1} of 5` }, ...EXPOSURE.map((l, i) => h('i', { class: 'tg-pip' + (i <= expLevel ? (i >= 3 ? ' is-hot' : ' is-on') : '') }))),
                h('span', {}, expLevel >= 0 ? EXPOSURE[expLevel] : 'Unknown')),
            expDetail && expLevel >= 0 ? h('div', { class: 'tg-cond__detail' }, expDetail) : null));
    }
    return card('Condition', { ic: 'body' }, ...items);
}

/* =====================================================================
   Inventory
   ===================================================================== */

function itemKind(item) {
    if (item.mask || TG.isMask(item.name)) return 'mask';
    if (TG.itemEffect(item.name)) return 'consumable';
    return 'item';
}
function inventoryTab(st, pr) {
    const wrap = h('div', { class: 'tg-stack' });
    const groups = { mask: [], consumable: [], item: [] };
    for (const it of st.inventory) groups[itemKind(it)].push(it);
    const meta = { mask: ['Masks', 'mask'], consumable: ['Consumables', 'item'], item: ['Belongings', 'inventory'] };

    if (!st.inventory.length) {
        wrap.append(empty('inventory', 'Nothing carried', 'Items appear here from the Gear line in the story.'));
        return wrap;
    }
    if (pr.isGhoul && !groups.mask.length) wrap.append(h('div', { class: 'tg-callout' }, icon('mask', 14), h('span', {}, 'No mask. The mask switch unlocks once you own one.')));
    for (const kind of ['mask', 'consumable', 'item']) {
        if (!groups[kind].length) continue;
        wrap.append(card(meta[kind][0], { ic: meta[kind][1], cls: 'tg-card--list', aside: h('span', { class: 'tg-card__meta' }, String(groups[kind].length)) },
            h('ul', { class: 'tg-list' }, ...groups[kind].map(item => itemRow(st, item, kind)))));
    }
    wrap.append(h('p', { class: 'tg-note tg-note--center' }, 'Your inventory follows the Gear line in the story. Gain or lose items by playing.'));
    return wrap;
}
function itemRow(st, item, kind) {
    const eff = TG.itemEffect(item.name);
    const effText = eff ? [eff.heal && `+${eff.heal} HP`, eff.hunger && 'Eases hunger', eff.stamina && `+${eff.stamina} RC`].filter(Boolean).join(' · ') : '';
    const worn = kind === 'mask' && st.mask && st.maskName === item.name;
    const wrongRace = eff?.races && !eff.races.includes(st.race);
    return h('li', { class: 'tg-list__row' },
        h('span', { class: 'tg-list__ic tg-list__ic--' + kind }, icon(kind === 'mask' ? 'mask' : kind === 'consumable' ? 'item' : 'inventory', 14)),
        h('div', { class: 'tg-list__text' },
            h('div', { class: 'tg-list__title' }, item.name),
            h('div', { class: 'tg-list__sub' }, [wrongRace ? 'Not usable by you' : effText, 'From story'].filter(Boolean).join(' · '))),
        worn ? chip('Worn', 'blood') : null,
        null);
}

/* =====================================================================
   Combat
   ===================================================================== */

const THREAT_LABEL = t => t === 'Civilian' ? 'Civ' : t;
const GOOD_OUTCOMES = ['won', 'talked', 'enemy_fled'];

function combatTab(st, pr) {
    const f = st.fight;
    if (!f) return combatIdle(st);
    const wrap = h('div', { class: 'tg-stack tg-battle' });
    const E = f.enemy, Pl = f.player;
    const playerHit = ui.lastHp != null && Pl.hp < ui.lastHp;
    const enemyHit = ui.lastEnemyHp != null && E.hp < ui.lastEnemyHp;
    ui.lastHp = null; ui.lastEnemyHp = null;

    wrap.append(h('div', { class: 'tg-battle__bar' },
        h('span', { class: 'tg-battle__round' }, f.round === 0 ? 'Opening' : `Round ${f.round}`),
        f.over ? chip(OUTCOME[f.outcome], GOOD_OUTCOMES.includes(f.outcome) ? 'calm' : 'danger') : chip('Live', 'blood'),
        h('span', { class: 'tg-spacer' }),
        f.detected && f.round === 0 && !f.over ? btn('Not a fight', abandonFight, { variant: 'ghost', size: 'sm', title: 'The tracker misread the story. Cancel without sending anything.' }) : null));
    if (f.detected && !f.over) wrap.append(h('p', { class: 'tg-note' }, 'Opponent read from the story text. If the story\'s next panel gives an Encounter line, its threat and kind replace this guess.'));

    const playerType = pr.isGhoul ? st.kagune?.type : (st.ccg?.quinque ? 'Quinque' : null);
    wrap.append(h('div', { class: 'tg-versus' },
        combatant({ name: st.name || 'You', race: st.race, resource: pr.isGhoul ? 'RC' : 'STA', sub: playerType || st.race, hp: Pl.hp, maxHp: Pl.maxHp, rc: Pl.rc, maxRc: Pl.maxRc, side: 'player', hit: playerHit, statusTags: playerStatus(f) }),
        h('div', { class: 'tg-versus__vs', 'aria-hidden': 'true' }, 'VS'),
        combatant({ name: E.name, resource: (E.race === 'Ghoul' || E.race === 'Half-Ghoul') ? 'RC' : 'STA', race: E.race === 'Investigator' ? 'Investigator' : E.race, sub: E.type || E.race, hp: E.hp, maxHp: E.maxHp, rc: E.rc, maxRc: E.maxRc, side: 'enemy', hit: enemyHit, threat: E.threat, statusTags: E.guard ? ['Guarding'] : [] })));

    const mu = TG.matchup(pr.ps.special && pr.ps.special !== 'Quinque' ? pr.ps.special : null, E.type);
    if (mu && !f.over) wrap.append(h('div', { class: 'tg-matchup is-' + (mu > 0 ? 'good' : 'bad') }, icon(mu > 0 ? 'check' : 'alert', 13), mu > 0 ? `Your ${pr.ps.special} has the edge over ${E.type}.` : `${E.type} resists your ${pr.ps.special}.`));

    if (!f.over) wrap.append(actionPanel(st, f));
    else if (!f.choiceMade) wrap.append(aftermath(st, f, pr));
    if (f.pending.length) wrap.append(narrateBar(f));
    if (f.over && f.result) wrap.append(resultCard(f));
    wrap.append(combatLog(f));
    return wrap;
}
function playerStatus(f) {
    const t = [];
    if (f.player.edge) t.push(`+${f.player.edge} next attack`);
    return t;
}

function combatant({ name, race, sub, hp, maxHp, rc, maxRc, side, hit, threat, statusTags = [], resource = 'RC' }) {
    return h('div', { class: `tg-fighter tg-fighter--${side}${hp <= 0 ? ' is-down' : ''}` },
        h('div', { class: 'tg-fighter__head' },
            portrait(race, 'sm'),
            h('div', { class: 'tg-fighter__id' }, h('div', { class: 'tg-fighter__name', title: name }, name), h('div', { class: 'tg-fighter__sub' }, sub))),
        h('div', { class: 'tg-fighter__line' }, h('span', { class: 'tg-fighter__k' }, 'HP'), h('span', { class: 'tg-num' }, String(hp), h('small', {}, '/' + maxHp))),
        meter(hp, maxHp, { tone: side === 'player' ? 'blood' : 'steel', size: 'md', flash: hit, label: name + ' health' }),
        h('div', { class: 'tg-fighter__line' }, h('span', { class: 'tg-fighter__k' }, resource), h('span', { class: 'tg-num' }, String(rc), h('small', {}, '/' + maxRc))),
        meter(rc, maxRc, { tone: 'rc', size: 'xs', label: name + ' RC' }),
        h('div', { class: 'tg-fighter__foot' },
            h('span', { class: 'tg-fighter__state' }, TG.hpWord(hp, maxHp)),
            threat ? h('span', { class: 'tg-threat tg-threat--' + threat.toLowerCase(), title: 'Threat rating' }, THREAT_LABEL(threat)) : null,
            ...statusTags.map(t => h('span', { class: 'tg-fighter__tag' }, t))));
}

function classifyLine(t) {
    if (/^Critical! You|^You hit|^Your words land|^You break away|goes down|breaks and runs/.test(t)) return 'good';
    if (/hits you|Hunger takes over|You fall|cuts you off|isn't listening|goes wrong|strikes first/.test(t)) return 'bad';
    if (/miss/.test(t)) return 'miss';
    if (/^Your body knits|\+\d+ HP|^You use|^You set your guard|^You stay light|You saw it coming|You move first/.test(t)) return 'buff';
    return 'info';
}
function combatLog(f) {
    const entries = ui.logOpen ? f.log : f.log.slice(-3);
    const hidden = f.log.length - entries.length;
    return card('Combat log', {
        ic: 'journal', cls: 'tg-log',
        aside: f.log.length > 3 ? h('button', { type: 'button', class: 'tg-link', onclick: () => { ui.logOpen = !ui.logOpen; render(); } }, ui.logOpen ? 'Recent only' : `Show all ${f.log.length}`) : null,
    },
        hidden > 0 ? h('div', { class: 'tg-log__more' }, `${hidden} earlier round${hidden > 1 ? 's' : ''}`) : null,
        h('ol', { class: 'tg-log__list' }, ...entries.map(e => h('li', { class: 'tg-log__round' + (f.pending.includes(e) ? ' is-pending' : '') },
            h('div', { class: 'tg-log__head' },
                h('span', { class: 'tg-log__r' }, e.round === 0 ? 'Open' : 'R' + e.round),
                h('span', { class: 'tg-log__act' }, e.action),
                f.pending.includes(e) ? h('span', { class: 'tg-log__flag', title: 'Rolled, not yet sent to the story' }, 'Unsent') : null),
            e.lines.length ? h('ul', { class: 'tg-log__lines' }, ...e.lines.map(t => h('li', { class: 'tg-log__line is-' + classifyLine(t) }, t))) : null))));
}

const ACTION_GROUPS = [['Offense', ['strike', 'special']], ['Defense', ['guard', 'evade', 'regen']], ['Tactics', ['item', 'talk', 'flee']]];
const ACTION_COST = { special: '3 RC', guard: '+2 RC', regen: 'Hunger ↑', item: 'Uses item' };
const costLabel = (k, st) => st.race === 'Human' ? (ACTION_COST[k] || 'Free').replace('RC', 'STA') : (ACTION_COST[k] || 'Free');

function actionPanel(st, f) {
    const av = TG.availableActions(f, st);
    const usable = st.inventory.filter(i => { const e = TG.itemEffect(i.name); return e && (!e.races || e.races.includes(st.race)); });
    if (!usable.some(i => i.name === ui.item)) ui.item = usable[0]?.name || '';
    const groups = ACTION_GROUPS.map(([title, keys]) => h('div', { class: 'tg-actgroup' },
        h('div', { class: 'tg-actgroup__title' }, title),
        h('div', { class: 'tg-actgroup__grid', style: { '--cols': keys.length } }, ...keys.map(k => {
            const a = TG.ACTIONS[k];
            const label = k === 'special' ? specialName(st) : a.label;
            const ok = av[k].ok;
            return h('button', {
                type: 'button', class: `tg-action tg-action--${k}`, disabled: ok ? null : true,
                title: ok ? a.hint : av[k].why, 'aria-label': `${label}: ${ok ? a.hint : av[k].why}`,
                onclick: () => act(k, { item: ui.item, say: ui.drafts.say }),
            }, icon(k, 18, 'tg-action__ic'), h('span', { class: 'tg-action__label' }, label), h('span', { class: 'tg-action__cost' }, ok ? costLabel(k, st) : 'Locked'));
        }))));
    const panel = card('Choose an action', { ic: 'special', cls: 'tg-actions' }, ...groups);
    if (usable.length > 1) panel.append(h('div', { class: 'tg-itempick' }, h('span', { class: 'tg-field__label' }, 'Item to use'),
        h('div', { class: 'tg-chips' }, ...usable.map(i => h('button', { type: 'button', class: 'tg-chip tg-chip--pick' + (i.name === ui.item ? ' is-on' : ''), 'aria-pressed': String(i.name === ui.item), onclick: () => { ui.item = i.name; render(); } }, i.name)))));
    if (settings().autoNarrate) panel.append(textInput('say', 'What you say or do this round (optional)'));
    const locked = Object.entries(av).filter(([, v]) => !v.ok);
    if (locked.length) panel.append(h('ul', { class: 'tg-locked' }, ...locked.map(([k, v]) => h('li', {}, h('strong', {}, k === 'special' ? specialName(st) : TG.ACTIONS[k].label), ' ', v.why))));
    return panel;
}

function aftermath(st, f, pr) {
    const opts = [];
    if (pr.isGhoul) opts.push(['feed', 'Feed', 'hunger', 'Hunger drops sharply']);
    opts.push(['spare', 'Spare', 'guard', 'They will remember']);
    opts.push(['finish', 'Finish', 'strike', 'End it for good']);
    if (pr.isCCG) opts.push(['report', 'Call it in', 'talk', 'Hand them to the CCG']);
    opts.push(['leave', 'Leave', 'flee', 'Walk away']);
    return card('Enemy down', { ic: 'alert', cls: 'tg-aftermath', aside: h('span', { class: 'tg-card__meta' }, 'Choose what happens') },
        h('p', { class: 'tg-note' }, `${f.enemy.name} is at your mercy.`),
        h('div', { class: 'tg-choices' }, ...opts.map(([id, label, ic, hint]) => h('button', { type: 'button', class: 'tg-choice', onclick: () => afterChoice(id) },
            icon(ic, 16, 'tg-choice__ic'), h('span', { class: 'tg-choice__label' }, label), h('span', { class: 'tg-choice__hint' }, hint)))));
}

function resultCard(f) {
    const r = f.result;
    return card('Outcome', { ic: 'rep', cls: 'tg-result', aside: chip(`Reputation ${signed(r.rep)}`, r.rep > 0 ? 'blood' : 'neutral') },
        r.notes.length ? h('ul', { class: 'tg-bullets' }, ...r.notes.map(n => h('li', {}, n))) : h('p', { class: 'tg-note' }, 'No further consequences.'));
}

function narrateBar(f) {
    return h('section', { class: 'tg-narrate' },
        h('div', { class: 'tg-narrate__info' },
            h('span', { class: 'tg-narrate__count' }, String(f.pending.length)),
            h('span', {}, f.pending.length === 1 ? 'event ready for the story' : 'events ready for the story')),
        h('div', { class: 'tg-narrate__row' },
            textInput('narrate', 'Add your own line (optional)', { onEnter: v => narrate(v) }),
            btn('Send', () => narrate(ui.drafts.narrate), { variant: 'primary', ic: 'send', title: 'Send the rolled events to the story to narrate' })));
}

function combatIdle(st) {
    const wrap = h('div', { class: 'tg-stack' });
    if (st.encounter) {
        const e = st.encounter;
        const playerFirst = /target|prey|stalk|wary/i.test(e.stance);
        const who = playerFirst ? 'player' : 'enemy';
        wrap.append(h('section', { class: 'tg-encounter' },
            h('div', { class: 'tg-encounter__eyebrow' }, icon('alert', 13), 'Encounter'),
            h('div', { class: 'tg-encounter__body' },
                portrait(e.race === 'Investigator' ? 'Investigator' : e.race, 'lg'),
                h('div', { class: 'tg-encounter__info' },
                    h('div', { class: 'tg-encounter__name' }, e.name),
                    h('div', { class: 'tg-encounter__meta' }, [e.race, e.type].filter(Boolean).join(' · ')),
                    h('div', { class: 'tg-chips' },
                        h('span', { class: 'tg-threat tg-threat--' + e.threat.toLowerCase() }, 'Threat ' + e.threat),
                        chip(playerFirst ? 'You move first' : 'They move first', playerFirst ? 'calm' : 'danger')))),
            h('div', { class: 'tg-encounter__actions' },
                btn('Fight', () => beginFight(e, who), { variant: 'primary', ic: 'combat' }),
                btn('Talk', () => { beginFight(e, who); act('talk'); }, { variant: 'secondary', ic: 'talk' }),
                btn('Flee', () => { beginFight(e, who); act('flee'); }, { variant: 'secondary', ic: 'flee' }))));
    }
    else wrap.append(empty('combat', 'No fight', 'Fights begin on their own when the story shows one starting: an Encounter line on the panel, or an attack in the text.'));
    return wrap;
}
function field(label, control) { return h('div', { class: 'tg-field' }, h('span', { class: 'tg-field__label' }, label), control); }

/* =====================================================================
   Journal
   ===================================================================== */

function journalTab(st) {
    const wrap = h('div', { class: 'tg-stack' });
    const H = st.history;
    const wins = H.filter(r => GOOD_OUTCOMES.includes(r.outcome)).length;
    const losses = H.filter(r => r.outcome === 'lost').length;
    const repTotal = H.reduce((a, r) => a + (r.rep || 0), 0);
    wrap.append(h('div', { class: 'tg-summary' }, stat('Fights', H.length), stat('Won', wins), stat('Lost', losses), stat('Rep', signed(repTotal))));
    if (!H.length) { wrap.append(empty('journal', 'No fights recorded', 'Finished fights are logged here with their outcome and reputation change.')); return wrap; }
    wrap.append(card('Fight record', { ic: 'journal', cls: 'tg-card--list', aside: h('span', { class: 'tg-card__meta' }, 'Newest first') },
        h('ul', { class: 'tg-list' }, ...H.map(r => {
            const good = GOOD_OUTCOMES.includes(r.outcome);
            return h('li', { class: 'tg-list__row' },
                h('span', { class: 'tg-list__ic tg-list__ic--' + (good ? 'win' : 'loss') }, icon(r.outcome === 'lost' ? 'close' : r.outcome === 'fled' ? 'flee' : 'check', 14)),
                h('div', { class: 'tg-list__text' }, h('div', { class: 'tg-list__title' }, r.vs), h('div', { class: 'tg-list__sub' }, [OUTCOME[r.outcome], `${r.rounds} rounds`, r.choice && r.choice[0].toUpperCase() + r.choice.slice(1)].filter(Boolean).join(' · '))),
                h('span', { class: 'tg-threat tg-threat--' + String(r.threat).toLowerCase() }, THREAT_LABEL(r.threat)),
                h('span', { class: 'tg-num tg-list__end' + (r.rep > 0 ? ' is-pos' : r.rep < 0 ? ' is-neg' : '') }, signed(r.rep)));
        }))));
    return wrap;
}

/* =====================================================================
   Settings: in-panel view, plus a small drawer in SillyTavern's Extensions menu
   ===================================================================== */

function resetChatState() {
    const c = ST();
    c.chatMetadata[KEY] = TG.defaultState();
    clearFightPrompt(); saveState(); scanChat();
}
function settingsView(s) {
    const set = k => v => { s[k] = v; saveSettings(); pushStatePrompt(); syncDrawer(); };
    const pct = h('span', { class: 'tg-range__v' }, Math.round(s.opacity * 100) + '%');
    const op = h('input', { type: 'range', class: 'tg-range', min: '0.6', max: '1', step: '0.01', value: String(s.opacity), 'aria-label': 'Panel opacity' });
    op.addEventListener('input', () => { s.opacity = +op.value; root.style.setProperty('--tg-alpha', s.opacity); pct.textContent = Math.round(s.opacity * 100) + '%'; });
    op.addEventListener('change', () => saveSettings());
    let armed = false;
    const fighting = !!state().fight && !state().fight.over;
    const reset = btn('Reset this chat', null, { variant: 'danger', size: 'sm', ic: 'trash', disabled: fighting, title: fighting ? 'Not available during a fight' : null });
    const label = reset.querySelector('.tg-btn__label');
    reset.addEventListener('click', () => {
        if (!armed) { armed = true; label.textContent = 'Click again to confirm'; setTimeout(() => { armed = false; if (reset.isConnected) label.textContent = 'Reset this chat'; }, 3000); return; }
        resetChatState(); ui.view = 'main'; queueToast('Tracker reset for this chat.'); render();
    });
    return h('div', { class: 'tg-content' }, h('div', { class: 'tg-stack' },
        card('Story connection', { ic: 'link' },
            toggle(s.autoFight, set('autoFight'), 'Start fights automatically', 'A fight begins as soon as the story shows one starting: an Encounter line, or an attack in the text.'),
            toggle(s.injectState, set('injectState'), 'Share state with the story', 'Hunger, reputation, mask and inventory are sent with every message.'),
            toggle(s.autoNarrate, set('autoNarrate'), 'Narrate every round', 'Each combat round is sent the moment it is rolled.')),
        card('Appearance', { ic: 'eye' },
            h('div', { class: 'tg-field' }, h('span', { class: 'tg-field__label' }, 'Panel opacity', pct), op),
            h('div', { class: 'tg-card__foot' }, btn('Reset position', () => { s.pos = { x: null, y: null }; saveSettings(); queueToast('Panel moved back to its default place.'); render(); }, { variant: 'secondary', size: 'sm' }))),
        card('Data', { ic: 'journal' },
            h('p', { class: 'tg-note' }, 'Clears the fight record for this chat and re-reads everything from the latest WORLD STATE panel. Not available during a fight.'),
            h('div', { class: 'tg-card__foot' }, reset)),
        h('p', { class: 'tg-note tg-note--center' }, `Tokyo Ghoul Tracker ${TG.VERSION}`)));
}

let drawerEls = null;
function mountDrawer() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('tg-settings')) return;
    const s = settings();
    const mk = (label, key) => {
        const i = h('input', { type: 'checkbox' }); i.checked = !!s[key];
        i.addEventListener('change', () => { s[key] = i.checked; saveSettings(); pushStatePrompt(); render(); });
        return [h('label', { class: 'checkbox_label' }, i, h('span', {}, label)), i];
    };
    const [enabledL, enabledI] = mk('Enabled', 'enabled');
    const [afL, afI] = mk('Start fights automatically', 'autoFight');
    const [injL, injI] = mk('Share state with the story', 'injectState');
    const [autoL, autoI] = mk('Narrate every combat round', 'autoNarrate');
    drawerEls = { enabled: enabledI, autoFight: afI, injectState: injI, autoNarrate: autoI };
    host.append(h('div', { id: 'tg-settings', class: 'inline-drawer' },
        h('div', { class: 'inline-drawer-toggle inline-drawer-header' }, h('b', {}, 'Tokyo Ghoul Tracker'), h('div', { class: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' })),
        h('div', { class: 'inline-drawer-content' }, enabledL, afL, injL, autoL,
            h('div', { class: 'flex-container' },
                h('div', { class: 'menu_button', onclick: () => { s.open = true; s.collapsed = false; saveSettings(); render(); } }, 'Show panel'),
                h('div', { class: 'menu_button', onclick: () => { s.pos = { x: null, y: null }; s.open = true; saveSettings(); render(); } }, 'Reset position')),
            h('small', {}, 'Opacity and data options are in the panel, under the settings icon.'))));
}
function syncDrawer() {
    if (!drawerEls) return;
    const s = settings();
    for (const k of Object.keys(drawerEls)) drawerEls[k].checked = !!s[k];
}

/* =====================================================================
   Dragging (app bar only, desktop only)
   ===================================================================== */

function makeDraggable() {
    let sx, sy, ox, oy, dragging = false;
    const down = e => {
        if (window.innerWidth <= 640) return;
        if (!e.target.closest('[data-drag]') || e.target.closest('button')) return;
        const p = e.touches ? e.touches[0] : e;
        dragging = true; sx = p.clientX; sy = p.clientY;
        const r = root.getBoundingClientRect(); ox = r.left; oy = r.top;
        root.classList.add('is-dragging');
        e.preventDefault();
    };
    const move = e => {
        if (!dragging) return;
        const p = e.touches ? e.touches[0] : e;
        const x = Math.max(8, Math.min(window.innerWidth - 120, ox + p.clientX - sx));
        const y = Math.max(8, Math.min(window.innerHeight - 60, oy + p.clientY - sy));
        root.style.left = x + 'px'; root.style.top = y + 'px'; root.style.right = 'auto';
    };
    const up = () => {
        if (!dragging) return; dragging = false; root.classList.remove('is-dragging');
        const r = root.getBoundingClientRect(); settings().pos = { x: Math.round(r.left), y: Math.round(r.top) }; saveSettings();
    };
    root.addEventListener('mousedown', down); root.addEventListener('touchstart', down, { passive: false });
    window.addEventListener('mousemove', move); window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('mouseup', up); window.addEventListener('touchend', up);
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 120); });
}

/* =====================================================================
   Boot
   ===================================================================== */

function onChatChanged() { clearFightPrompt(); ui.view = 'main'; scanChat(); pushStatePrompt(); render(); }
function onMessage() { scanChat(); render(); }
function onReply() { const narrating = fightPromptArmed; if (fightPromptArmed) clearFightPrompt(); scanChat({ detect: !narrating }); render(); }

function init() {
    if (document.getElementById('tg-tracker')) return;
    root = h('aside', { id: 'tg-tracker', class: 'tg-app', 'aria-label': 'Tokyo Ghoul Tracker' });
    launcher = h('button', { type: 'button', id: 'tg-launcher', class: 'tg-launcher', onclick: () => { const s = settings(); s.open = !s.open; saveSettings(); render(); } });
    document.body.append(root, launcher);
    makeDraggable();
    mountDrawer();
    const c = ST(), ev = c.eventTypes || c.event_types || {};
    const on = (name, fn) => { if (ev[name]) c.eventSource.on(ev[name], fn); };
    on('CHAT_CHANGED', onChatChanged);
    on('MESSAGE_RECEIVED', onReply);
    on('MESSAGE_EDITED', onMessage);
    on('MESSAGE_SWIPED', onMessage);
    on('MESSAGE_DELETED', onMessage);
    on('MESSAGE_UPDATED', onMessage);
    on('GENERATION_STOPPED', () => { if (fightPromptArmed) clearFightPrompt(); });
    onChatChanged();
}

if (globalThis.SillyTavern && typeof document !== 'undefined') {
    const go = () => { try { init(); } catch (e) { console.error('[TG Tracker]', e); } };
    const c = ST(), ev = c.eventTypes || c.event_types || {};
    if (ev.APP_READY) c.eventSource.on(ev.APP_READY, go);
    if (document.readyState !== 'loading') setTimeout(go, 0); else document.addEventListener('DOMContentLoaded', go);
}
