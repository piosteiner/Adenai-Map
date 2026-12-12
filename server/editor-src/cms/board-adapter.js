// The campaign as a board's content (piogino-board's adapter; the board itself: views/boards.js). Everything comes from
// what the CMS has already loaded (store.js: characters, locations, glossary) and the minutes (/api/protocols, read
// once per open board). The board only reads: a line drawn on it changes nothing in the data.
//
// Cards (BoardEntry.ref):
//   character/<id>                 a character; its timeline row (`lane`) is its name
//   stop/<character id>/<movement> one stop of a character's journey (movementHistory), from its date to the next
//                                  stop's — in the character's row, so a timeline's "from cards" gives one row per NPC
//   place/<name>                   a location of the map
//   session/<id>                   a session of the minutes, at its in-game dates, in the row "Party"
//   term/<id>                      a glossary term
// In-game dates "5663-08-20" are years with their part of the year for the timelines: 5663 + 7/12 + 19/365.
import { store, characterById, characterByName, locationByName, termById, termByName, labelOf } from './store';
import { api } from './api';
import { fold } from './dom';

export const PARTY_LANE = 'Party';
const TYPE_LABEL = { character: 'Character', stop: 'Journey stop', place: 'Place', session: 'Session', term: 'Glossary' };
const TYPE_COLOR = { character: '#8a4fc7', stop: '#b07fe0', place: '#2f8a73', session: '#c48a12', term: '#8a6d3b' };
const DAY = 1 / 365;

// ---------- in-game dates ----------
const YMD = /^(-?\d{1,6})-(\d{1,2})-(\d{1,2})$/;
/** "5663-08-20" → 5663.65 (the start of that day; endOfDay: its end) */
export function yearOf(s, endOfDay = false) {
    const m = YMD.exec(String(s || '').trim());
    if (!m) return null;
    return Number(m[1]) + (Number(m[2]) - 1) / 12 + (Number(m[3]) - 1 + (endOfDay ? 1 : 0)) / 365;
}
/** the other way, for labels of estimated dates */
function dateOfYear(v) {
    const y = Math.floor(v + 1e-9);
    const month = Math.min(12, Math.floor((v - y) * 12 + 1e-9) + 1);
    const day = Math.min(30, Math.max(1, Math.round((v - y - (month - 1) / 12) * 365) + 1));
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
const span = (a, b) => (a && b && a !== b ? `${a} – ${b}` : a || b || '');
const httpOnly = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null);
const cmsUrl = (path) => `/v2/#/${path}`;

// ---------- [[links]] in texts ----------
const LINK = /\[\[([^[\]|\n]+?)(?:\|[^[\]\n]+?)?\]\]/g;
/** the refs a text links to (characters, places, terms), in order, once each */
function linksIn(...texts) {
    const out = new Set();
    for (const t of texts) {
        for (const m of String(t || '').matchAll(LINK)) {
            const name = m[1].split('#')[0].trim();
            const c = characterByName(name);
            if (c) { out.add(`character/${c.id}`); continue; }
            const l = locationByName(name);
            if (l) { out.add(`place/${l.properties.name}`); continue; }
            const term = termByName(name);
            if (term) out.add(`term/${term.id}`);
        }
    }
    return [...out];
}

// ---------- the campaign, indexed once per open board ----------
export async function createAdenaiAdapter() {
    let sessions = [];
    try { sessions = (await api('/api/protocols')).sessions || []; } catch { /* the minutes unavailable: no sessions */ }
    sessions = sessions.map((s) => (s.draft?.values ? { ...s, ...s.draft.values } : s)) // the GM's working copy
        .filter((s) => s.number !== '' && s.number !== undefined)
        .sort((a, b) => Number(a.number) - Number(b.number));
    const sessionDates = datesOfSessions(sessions);
    const sessionLinks = new Map(sessions.map((s) => {
        const places = (s.places || []).map((p) => locationByName(p)).filter(Boolean).map((l) => `place/${l.properties.name}`);
        return [s.id, { places: new Set(places), mentions: linksIn(s.content) }];
    }));
    const journeys = new Map(); // character id → its stops (entries), in order

    // ----- journeys -----
    function journeyOf(c) {
        if (journeys.has(c.id)) return journeys.get(c.id);
        const moves = (Array.isArray(c.movementHistory) ? c.movementHistory : [])
            .map((m, i) => ({ m, i, at: yearOf(m.dateStart || m.date) }))
            .filter((x) => x.at !== null && x.m.location)
            .sort((a, b) => a.at - b.at || (a.m.movement_nr ?? a.i) - (b.m.movement_nr ?? b.i));
        const stops = moves.map((x, n) => {
            const next = moves[n + 1];
            const own = x.m.dateStart || x.m.date;
            let end;
            let endLabel = '';
            if (next) { end = next.at; endLabel = next.m.dateStart || next.m.date; }
            else {
                const last = x.m.dateEnd || (c.currentLocation?.location === x.m.location ? c.currentLocation?.dateEnd : null);
                end = yearOf(last, true) ?? yearOf(own, true);
                endLabel = last || '';
            }
            if (!(end > x.at)) end = x.at + DAY;
            const kind = labelOf('movementTypes', x.m.type) || x.m.type || '';
            return {
                ref: `stop/${c.id}/${x.m.id || x.i}`, type: 'stop', title: `${c.name} in ${x.m.location}`,
                subtitle: [kind, next ? span(own, endLabel) : `${own}${endLabel && endLabel !== own ? ` – ${endLabel}` : ' –'}`].filter(Boolean).join(' · '),
                image: null, url: cmsUrl(`characters/${encodeURIComponent(c.id)}`), start: x.at, end, lane: c.name,
                _character: c.id, _place: locationByName(x.m.location) ? `place/${locationByName(x.m.location).properties.name}` : null,
                _kind: kind, _n: n,
            };
        });
        journeys.set(c.id, stops);
        return stops;
    }
    const clean = ({ _character, _place, _kind, _n, ...e }) => e;
    const stopByRef = (ref) => {
        const [, cid, ...rest] = ref.split('/');
        const c = characterById(cid);
        return c ? journeyOf(c).find((s) => s.ref === `stop/${cid}/${rest.join('/')}`) || null : null;
    };
    /** where the character was at a moment: the stop that began last before it (the last one lasts) */
    const stopAt = (c, t) => {
        let found = null;
        for (const s of journeyOf(c)) if (s.start <= t + 1e-9) found = s;
        return found;
    };

    // ----- entries -----
    function characterEntry(c) {
        const stops = journeyOf(c);
        return {
            ref: `character/${c.id}`, type: 'character', title: c.name,
            subtitle: [c.title, c.faction, labelOf('characterStatus', c.status)].filter(Boolean).join(' · ') || null,
            image: httpOnly(c.image || c.images?.[0]), url: cmsUrl(`characters/${encodeURIComponent(c.id)}`), lane: c.name,
            ...(stops.length ? { start: stops[0].start, end: stops[stops.length - 1].end } : {}),
        };
    }
    function placeEntry(f) {
        const p = f.properties || {};
        return {
            ref: `place/${p.name}`, type: 'place', title: p.name,
            subtitle: [labelOf('locationRegions', p.region), labelOf('locationTypes', p.type)].filter(Boolean).join(' · ') || null,
            image: httpOnly(p.image || p.images?.[0]), url: cmsUrl(`locations/${encodeURIComponent(p.name)}`),
        };
    }
    function sessionEntry(s) {
        const d = sessionDates.get(s.id);
        const when = d ? (d.estimated ? `in-game ≈ ${span(dateOfYear(d.start), dateOfYear(d.end - DAY))} (not recorded)` : `in-game ${span(s.ingameStart, s.ingameEnd)}`) : 'in-game date not recorded';
        return {
            ref: `session/${s.id}`, type: 'session', title: `Session ${s.number}${s.title ? `: ${s.title}` : ''}`,
            subtitle: [when, s.date ? `played ${s.date}` : ''].filter(Boolean).join(' · '),
            image: null, url: cmsUrl(`protocols/${encodeURIComponent(s.id)}`), lane: PARTY_LANE,
            ...(d ? { start: d.start, end: d.end } : { start: null, end: null }),
        };
    }
    function termEntry(t) {
        return {
            ref: `term/${t.id}`, type: 'term', title: t.name, subtitle: [t.category, (t.aliases || []).join(', ')].filter(Boolean).join(' · ') || null,
            image: httpOnly(t.image || t.images?.[0]), url: cmsUrl(`glossary/${encodeURIComponent(t.id)}`),
        };
    }
    const sessionById = (id) => sessions.find((s) => s.id === id);
    /** a ref → its entry as it is now, or null */
    function entryOf(ref) {
        const [kind, ...rest] = String(ref).split('/');
        const key = rest.join('/');
        if (kind === 'character') { const c = characterById(key); return c ? characterEntry(c) : null; }
        if (kind === 'place') { const l = locationByName(key); return l ? placeEntry(l) : null; }
        if (kind === 'session') { const s = sessionById(key); return s ? sessionEntry(s) : null; }
        if (kind === 'term') { const t = termById(key); return t ? termEntry(t) : null; }
        if (kind === 'stop') { const s = stopByRef(ref); return s ? clean(s) : null; }
        return null;
    }
    const item = (label, entry, extra = {}) => ({ label, direction: 'out', entry, ...extra });
    const itemsOf = (refs, label) => refs.map((r) => entryOf(r)).filter(Boolean).map((e) => item(label, e));
    const textsOf = (ref) => {
        const [kind, ...rest] = ref.split('/');
        const key = rest.join('/');
        if (kind === 'character') { const c = characterById(key); return c ? [c.description, c.notes] : []; }
        if (kind === 'place') { const l = locationByName(key); return l ? [l.properties.description] : []; }
        if (kind === 'term') { const t = termById(key); return t ? [t.description] : []; }
        return [];
    };
    /** characters, places and terms whose texts link to ref, and sessions that mention it */
    const mentionedIn = (ref) => [
        ...store.characters.map((c) => `character/${c.id}`), ...store.locations.map((f) => `place/${f.properties?.name}`), ...store.terms.map((t) => `term/${t.id}`),
    ].filter((r) => r !== ref && linksIn(...textsOf(r)).includes(ref));
    const sessionsMentioning = (ref) => sessions.filter((s) => { const l = sessionLinks.get(s.id); return l.mentions.includes(ref) || l.places.has(ref); });

    // ----- related groups -----
    function journeyGroup(c) {
        const stops = journeyOf(c);
        if (!stops.length) return null;
        const links = stops.map((s, i) => (i === 0
            ? { from: `character/${c.id}`, to: s.ref, label: 'journey', dash: 'dashed' }
            : { from: stops[i - 1].ref, to: s.ref, label: s._kind }));
        return {
            label: `Journey (${stops.length} stop${stops.length === 1 ? '' : 's'})`, layout: 'chain', links,
            note: 'In order below the character, each stop joined to the next. On a timeline they share the character\'s row.',
            items: stops.map((s, i) => ({ label: `${i + 1}. ${s._kind || 'stop'}`, direction: 'out', row: 1, order: i, link: false, entry: clean(s) })),
        };
    }
    function whereEveryoneWas(s) {
        const d = sessionDates.get(s.id);
        if (!d) return null;
        const t = d.start;
        const items = store.characters.map((c) => ({ c, stop: stopAt(c, t) })).filter((x) => x.stop)
            .sort((a, b) => a.c.name.localeCompare(b.c.name, 'de'))
            .map(({ c, stop }) => item(`${c.name}: ${t < stop.end ? 'there then' : 'last known'}`, clean(stop), { link: false }));
        if (!items.length) return null;
        return { label: 'Where everyone was', items, layout: 'grid', note: `Each character's journey stop at the session's in-game date${d.estimated ? ' (estimated)' : ''}. Add a timeline (L) and "from cards": one row per character.` };
    }

    async function related(entry) {
        const [kind, ...rest] = String(entry.ref).split('/');
        const key = rest.join('/');
        const groups = [];
        const push = (label, items, extra = {}) => { if (items.length) groups.push({ label, items, ...extra }); };
        if (kind === 'character') {
            const c = characterById(key);
            if (!c) return [];
            const j = journeyGroup(c);
            if (j) groups.push(j);
            const places = [];
            const origin = locationByName(c.placeOfOrigin);
            if (origin) places.push(item('from', placeEntry(origin)));
            const now = locationByName(c.computedCurrentLocation || c.currentLocation?.location);
            if (now) places.push(item('now in', placeEntry(now)));
            const seen = new Set(places.map((p) => p.entry.ref));
            for (const s of journeyOf(c)) if (s._place && !seen.has(s._place)) { seen.add(s._place); places.push(item('visited', entryOf(s._place))); }
            push('Places', places);
            push('Sessions that mention them', sessionsMentioning(entry.ref).map((s) => item('mentioned in', sessionEntry(s), { direction: 'in' })), { layout: 'grid' });
            push('Linked in their description', itemsOf(linksIn(c.description, c.notes).filter((r) => r !== entry.ref), 'mentions'));
            push('Mentioned by', itemsOf(mentionedIn(entry.ref), 'mentioned by').map((i) => ({ ...i, direction: 'in' })));
        } else if (kind === 'stop') {
            const s = stopByRef(entry.ref);
            if (!s) return [];
            const c = characterById(s._character);
            push('Character', [item('journey of', characterEntry(c), { direction: 'in' })]);
            if (s._place) push('Place', [item('at', entryOf(s._place))]);
            push('Sessions meanwhile', sessions.filter((x) => { const d = sessionDates.get(x.id); return d && d.start < s.end && d.end > s.start; })
                .map((x) => item('meanwhile', sessionEntry(x), { link: false })), { layout: 'grid', note: 'The party\'s sessions while they were there (by in-game date).' });
        } else if (kind === 'session') {
            const s = sessionById(key);
            if (!s) return [];
            const l = sessionLinks.get(s.id);
            const places = [...l.places, ...l.mentions.filter((r) => r.startsWith('place/') && !l.places.has(r))];
            push('Characters met', itemsOf(l.mentions.filter((r) => r.startsWith('character/')), 'mentions'));
            push('Places', places.map((r) => entryOf(r)).filter(Boolean).map((e) => item(l.places.has(e.ref) ? 'at' : 'mentions', e)));
            push('Glossary', itemsOf(l.mentions.filter((r) => r.startsWith('term/')), 'mentions'));
            const w = whereEveryoneWas(s);
            if (w) groups.push(w);
            const i = sessions.indexOf(s);
            const around = [sessions[i - 1], sessions[i + 1]].filter(Boolean);
            push('Before and after', around.map((x) => item(x === sessions[i - 1] ? 'before' : 'after', sessionEntry(x), { direction: x === sessions[i - 1] ? 'in' : 'out' })));
        } else if (kind === 'place') {
            const f = locationByName(key);
            if (!f) return [];
            const name = fold(f.properties.name);
            const from = store.characters.filter((c) => fold(c.placeOfOrigin) === name);
            const now = store.characters.filter((c) => fold(c.computedCurrentLocation || c.currentLocation?.location) === name);
            const passed = store.characters.filter((c) => !now.includes(c) && journeyOf(c).some((s) => s._place === entry.ref));
            push('Characters', [
                ...from.map((c) => item('from here', characterEntry(c), { direction: 'in' })),
                ...now.filter((c) => !from.includes(c)).map((c) => item('now here', characterEntry(c), { direction: 'in' })),
                ...passed.filter((c) => !from.includes(c)).map((c) => item('passed through', characterEntry(c), { direction: 'in' })),
            ], { layout: 'grid' });
            push('Sessions here', sessionsMentioning(entry.ref).map((s) => item(sessionLinks.get(s.id).places.has(entry.ref) ? 'took place here' : 'mentions', sessionEntry(s), { direction: 'in' })), { layout: 'grid' });
            push('Linked in its description', itemsOf(linksIn(f.properties.description).filter((r) => r !== entry.ref), 'mentions'));
            push('Mentioned by', itemsOf(mentionedIn(entry.ref), 'mentioned by').map((i) => ({ ...i, direction: 'in' })));
        } else if (kind === 'term') {
            const t = termById(key);
            if (!t) return [];
            push('Linked in its description', itemsOf(linksIn(t.description).filter((r) => r !== entry.ref), 'mentions'));
            push('Mentioned by', itemsOf(mentionedIn(entry.ref), 'mentioned by').map((i) => ({ ...i, direction: 'in' })));
            push('Sessions that mention it', sessionsMentioning(entry.ref).map((s) => item('mentioned in', sessionEntry(s), { direction: 'in' })), { layout: 'grid' });
        }
        return groups;
    }

    // ----- the lines among cards already on the board ("Connect the cards") -----
    function links(entries) {
        const on = new Set(entries.map((e) => e.ref));
        const out = new Map();
        const put = (from, to, label, extra = {}) => { if (from !== to && on.has(from) && on.has(to) && !out.has(`${from}|${to}`)) out.set(`${from}|${to}`, { from, to, label, ...extra }); };
        for (const ref of on) {
            const [kind, ...rest] = ref.split('/');
            const key = rest.join('/');
            if (kind === 'character') {
                const c = characterById(key);
                if (!c) continue;
                const origin = locationByName(c.placeOfOrigin);
                if (origin) put(ref, `place/${origin.properties.name}`, 'from');
                const now = locationByName(c.computedCurrentLocation || c.currentLocation?.location);
                if (now) put(ref, `place/${now.properties.name}`, 'now in');
                for (const r of linksIn(c.description, c.notes)) put(ref, r, 'mentions', { dash: 'dotted' });
            } else if (kind === 'stop') {
                const s = stopByRef(ref);
                if (!s) continue;
                const stops = journeyOf(characterById(s._character));
                // joined to the stop before it on the board, else to the character
                const prev = stops.slice(0, s._n).reverse().find((x) => on.has(x.ref));
                if (prev) put(prev.ref, ref, s._kind);
                else put(`character/${s._character}`, ref, 'journey', { dash: 'dashed' });
                if (s._place) put(ref, s._place, 'at', { dash: 'dotted', arrow: false });
            } else if (kind === 'session') {
                const l = sessionLinks.get(key);
                if (!l) continue;
                for (const p of l.places) put(ref, p, 'at');
                for (const r of l.mentions) put(ref, r, 'mentions', { dash: 'dotted' });
            } else if (kind === 'place') {
                const f = locationByName(key);
                if (f) for (const r of linksIn(f.properties.description)) put(ref, r, 'mentions', { dash: 'dotted' });
            } else if (kind === 'term') {
                const t = termById(key);
                if (t) for (const r of linksIn(t.description)) put(ref, r, 'mentions', { dash: 'dotted' });
            }
        }
        return [...out.values()];
    }

    // ----- search -----
    const all = () => [
        ...store.characters.map(characterEntry), ...store.locations.map(placeEntry),
        ...sessions.map(sessionEntry), ...store.terms.map(termEntry),
    ];
    const docOf = (e) => ({ name: e.title, aliases: [], fields: [{ label: '', text: e.subtitle || '', weight: 2 }, { label: '', text: TYPE_LABEL[e.type], weight: 1 }] });

    return {
        searchPlaceholder: 'Search characters, places, sessions, glossary…',
        addLabel: 'Add characters, places, sessions…',
        async search(q) {
            if (!q.trim()) return [];
            return window.AdenaiSearch.rank(all(), q, docOf, { limit: 30 }).map((r) => r.item);
        },
        related,
        async links(entries) { return links(entries); },
        async dates(entries) {
            return Object.fromEntries(entries.map((e) => {
                const fresh = entryOf(e.ref);
                return [e.ref, { start: fresh?.start ?? null, end: fresh?.end ?? null }];
            }));
        },
        async refresh(entries) { return entries.map((e) => entryOf(e.ref)).filter(Boolean); },
        typeLabel: (t) => TYPE_LABEL[t] || t,
        typeColor: (t) => TYPE_COLOR[t] || '#888',
    };
}

/** The sessions' in-game dates: as recorded; a session without them lies between its neighbours that have them (the
 *  sessions in between share that stretch evenly, marked estimated); after the last recorded one: a day after it. */
function datesOfSessions(sessions) {
    const out = new Map();
    const known = sessions.map((s) => {
        const a = yearOf(s.ingameStart) ?? yearOf(s.ingameEnd);
        if (a === null) return null;
        const b = yearOf(s.ingameEnd || s.ingameStart, true);
        return { start: a, end: Math.max(b, a + DAY) };
    });
    for (let i = 0; i < sessions.length; i++) {
        if (known[i]) { out.set(sessions[i].id, known[i]); continue; }
        let p = i - 1;
        while (p >= 0 && !known[p]) p--;
        if (p < 0) continue; // before the first recorded date: no date
        let n = i + 1;
        while (n < sessions.length && !known[n]) n++;
        const from = known[p].end;
        const k = n - p - 1; // sessions in the gap
        const to = n < sessions.length && known[n].start > from ? known[n].start : from + k * DAY;
        const step = (to - from) / k;
        const j = i - p - 1;
        out.set(sessions[i].id, { start: from + j * step, end: from + (j + 1) * step, estimated: true });
    }
    return out;
}
