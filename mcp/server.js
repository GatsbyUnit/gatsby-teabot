#!/usr/bin/env node
// MCP server for the Gatsby tea bot: lets an AI agent read the rotas and make changes through the bot's web API,
// the same calls the tea page and the Gatsby Rotas site make, instead of driving a browser. It acts as the person
// whose personal tea-page code it is given (TEABOT_TOKEN): it may do exactly what they may do on the site, and the
// bot logs every change under their name. No dependencies (Node 18 or later); speaks MCP over stdio.
//
//   claude mcp add -s user gatsby-teabot -e TEABOT_TOKEN=<your code> -- node /path/to/gatsby-teabot/mcp/server.js
//
// The code is the t=… part of your personal tea-page link. Keep it to yourself: whoever has it can act as you. If it
// leaks, the tea tsar clears your cell in column D of the identity sheet and you get a new one.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');

const API = process.env.TEABOT_API || 'https://script.google.com/macros/s/AKfycbxjB4wiJ-jluRobucTdMruvxRofOwb1TXVIxgIe_vnPr06t2gg3hybxrV8Rmfp9Ufmx/exec';
const TOKEN = String(process.env.TEABOT_TOKEN || '').trim();
const FRESH_MS = 60e3;

// ---------- the bot's web API ----------

// Now and then Google never delivers the bot's answer to one call (the bot was done in seconds; asking again
// works). Calls that only read are asked again after READ_PATIENCE_MS, twice. Changes are sent once: when their
// answer does not come, say that the change may well have gone through.
const READS = new Set(['api_site_bundle', 'api_state', 'api_rotas', 'api_site_access']);
const READ_PATIENCE_MS = Number(process.env.TEABOT_READ_PATIENCE_MS) || 15e3;
const WRITE_PATIENCE_MS = 390e3; // planning a rota can take minutes; Apps Script stops a call after six

async function api(fn, ...args) {
  const read = READS.has(fn);
  let r, text;
  for (let attempt = 1; ; attempt++) {
    try {
      r = await fetch(API, { method: 'POST', body: JSON.stringify({ fn, args }), redirect: 'follow', signal: AbortSignal.timeout(read ? READ_PATIENCE_MS : WRITE_PATIENCE_MS) });
      text = await r.text();
      break;
    } catch (err) {
      if (read && attempt < 3) continue;
      const why = err.name === 'TimeoutError' ? 'no answer' : err.message;
      throw new Error(read ? `The tea bot did not answer (asked three times; ${why}). Try again in a minute.`
        : `The tea bot did not answer (${why}). The change may well have gone through: check (schedule, my_tea_page) before trying again.`);
    }
  }
  let res;
  try { res = JSON.parse(text); } catch { throw new Error(`The tea bot did not answer properly (HTTP ${r.status}).`); }
  if (!res.ok) throw new Error(String(res.error || 'The tea bot refused.').replace(/^(Exception|Error): /, ''));
  return res.result;
}

let bundle = null, bundleAt = 0;
async function data(fresh) {
  if (!TOKEN) throw new Error('TEABOT_TOKEN is not set: give the server your personal tea-page code.');
  if (fresh || !bundle || Date.now() - bundleAt > FRESH_MS) {
    const b = await api('api_site_bundle', '', TOKEN);
    if (!b) throw new Error('The tea bot does not know this code (TEABOT_TOKEN). Get a new link from the tea page.');
    bundle = b; bundleAt = Date.now();
  }
  return bundle;
}
const changed = () => { bundle = null; };

// ---------- helpers ----------

const norm = (id) => String(id || '').replace(/-/g, '').toLowerCase();
// cancelled titles, also misspelt; same pattern as the bot's is_cancelled_title (Schedule.js)
const CANCELLED_TITLE_RE = /\bcan?c+[ae]?l+(?:e?d|ation|ing)?\b|\bcalled\s+off\b|\bno\s+(?:tnjc|mljc|csnjc|jc|talk|research\s+talk|tea|seminar|journal\s+club)\b/i;
const londonDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(d);
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// a person given by id or name -> id
function personId(b, who) {
  const people = b.data.people;
  if (/^[0-9a-f-]{32,36}$/i.test(String(who)) && people.some((p) => p.id === norm(who))) return norm(who);
  const q = String(who || '').trim().toLowerCase();
  const exact = people.filter((p) => p.name.toLowerCase() === q);
  const pick = (list) => (list.filter((p) => p.active).length === 1 ? list.filter((p) => p.active) : list);
  let hits = pick(exact);
  if (!hits.length) hits = pick(people.filter((p) => p.name.toLowerCase().includes(q)));
  if (hits.length === 1) return hits[0].id;
  throw new Error(hits.length ? `"${who}" could mean ${hits.slice(0, 8).map((p) => p.name).join(', ')}: give the full name or the id.` : `Nobody called "${who}".`);
}
const names = (b, ids) => ids.map((id) => b.data.people.find((p) => p.id === id)?.name || id);

// ---------- talk slides (apps-script/automation/Slides.js) ----------

const SLIDE_DIR_TYPE = { Research: 'Research Talk', Tea: 'Tea Talk', MLJC: 'MLJC', TNJC: 'TNJC', External: 'External Seminar' };
const home = (p) => String(p || '').replace(/^~(?=\/|$)/, os.homedir());

// the bot's slides with their talks: matched by the slot they were saved for, else by kind and day (as the site does)
function slidesList(b, a = {}) {
  const sched = b.data.schedule;
  const q = String(a.query || '').toLowerCase();
  const who = a.person ? personId(b, a.person) : '';
  return (b.slides || []).map((f) => {
    const s = (f.slot && sched.find((x) => x.id === f.slot)) || (!f.slot && sched.find((x) => x.type === (SLIDE_DIR_TYPE[f.dir] || f.type) && x.start.slice(0, 10) === f.date));
    const speakers = s ? (s.guest ? [s.guest] : names(b, s.presenter)) : [f.who].filter(Boolean);
    return { id: f.id, file: f.name, date: f.date, type: s?.type || f.type, speakers, title: s?.title || '', slot_id: s?.id || '', size_kb: Math.round(f.size / 1024), _presenters: s?.presenter || [] };
  }).filter((x) => (!who || x._presenters.includes(who)) && (!a.type || x.type.toLowerCase() === String(a.type).toLowerCase())
    && (!a.from || x.date >= a.from) && (!a.to || x.date <= a.to)
    && (!q || [x.file, x.title, ...x.speakers].join(' ').toLowerCase().includes(q)))
    .map(({ _presenters, ...x }) => x);
}

// a call that only reads, asked again when its answer is lost (the slides come in 4 MB pieces)
async function again(fn, ...args) {
  for (let i = 1; ; i++) {
    try { return await api(fn, ...args); } catch (err) { if (i === 3 || !/did not answer/.test(err.message)) throw err; }
  }
}

async function downloadSlides(f, dir) {
  const target = path.join(dir, path.basename(f.file));
  const parts = [];
  let offset = 0, size = Infinity;
  while (offset < size) {
    const r = await again('api_site_slides', '', TOKEN, f.id, offset);
    size = r.size;
    if (!r.data) break;
    const buf = Buffer.from(r.data, 'base64');
    parts.push(buf);
    offset += buf.length;
  }
  if (offset !== size) throw new Error(`${f.file} came incomplete; try again.`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, Buffer.concat(parts));
  return target;
}

function slotOut(b, s) {
  return { id: s.id, type: s.type, title: s.title, start: s.start, end: s.end, presenter: names(b, s.presenter), tea: names(b, s.tea),
    guest: s.guest || undefined, description: s.description || undefined, csnjc: s.csnjc || undefined, water_filter: s.water_filter || undefined };
}

// the site's page blocks -> readable lines, each with its block id (for edit_page)
function pageText(blocks, depth = 0) {
  const rt = (r) => (r || []).map((x) => (x.href ? `[${x.text}](${x.href})` : x.page ? `[${x.text}](/${x.page})` : x.text)).join('');
  return (blocks || []).flatMap((b) => {
    const pad = '  '.repeat(depth);
    let line = `${pad}[${b.id}] ${b.type}`;
    if (b.rt) line += `: ${rt(b.rt)}`;
    else if (b.view) line += `: (${b.view} view)`;
    else if (b.type === 'page') line += `: ${b.title || b.page}`;
    else if (b.url) line += `: ${b.url}`;
    const rows = (b.rows || []).map((r) => `${pad}  [${r.id}] row: ${(r.cells || []).map(rt).join(' | ')}`);
    return [line, ...rows, ...pageText(b.children, depth + 1)];
  });
}

// A picture file -> the small square the site shows (160px) and a copy of at most 1600px, as data addresses. Uses
// macOS's sips or ImageMagick, whichever is there.
function has(cmd) { try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } }
function photoVersions(file) {
  if (!fs.existsSync(file)) throw new Error(`No file ${file}.`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teabot-photo-'));
  const small = path.join(dir, 'small.jpg'), full = path.join(dir, 'full.jpg');
  try {
    const im = has('magick') ? 'magick' : has('convert') ? 'convert' : null;
    if (im) {
      execFileSync(im, [file, '-auto-orient', '-resize', '160x160^', '-gravity', 'center', '-extent', '160x160', '-quality', '82', small]);
      execFileSync(im, [file, '-auto-orient', '-resize', '1600x1600>', '-quality', '88', full]);
    } else if (has('sips')) {
      const dims = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]).toString();
      const w = +dims.match(/pixelWidth: (\d+)/)[1], h = +dims.match(/pixelHeight: (\d+)/)[1];
      const tmp = path.join(dir, 'tmp.jpg');
      execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', w < h ? '--resampleWidth' : '--resampleHeight', '160', file, '--out', tmp], { stdio: 'ignore' });
      execFileSync('sips', ['-c', '160', '160', tmp, '--out', small], { stdio: 'ignore' });
      execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', ...(Math.max(w, h) > 1600 ? ['-Z', '1600'] : []), file, '--out', full], { stdio: 'ignore' });
    } else {
      throw new Error('Making the small copy needs ImageMagick or macOS; change the photo on the Gatsby Rotas site instead.');
    }
    const uri = (f) => 'data:image/jpeg;base64,' + fs.readFileSync(f).toString('base64');
    return { small: uri(small), full: uri(full) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const str = { type: 'string' }, bool = { type: 'boolean' }, strs = { type: 'array', items: { type: 'string' } };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

// ---------- tools ----------

const TOOLS = [
  { name: 'whoami', description: 'Everyone: who the server acts as, and what they may do. Everyone can read the rotas and look after their own duties (swaps, talk titles, away dates, photo, email); tsars can also edit slots, people, rota rules and pages.',
    inputSchema: obj({}), run: async () => { const b = await data(true); const r = b.me || {}; const me = b.data.people.find((p) => p.id === r.person);
      const can = ['read the rotas, people, rota rules and pages', 'look after your own duties: can\'t make it (the bot hands it on), swaps, taking over a colleague\'s slot, talk titles, cancelling, away dates', 'change your own photo and email'];
      if (r.slots?.length) can.push('edit the slots of ' + r.slots.join(', ') + ', and cancel their talks and just teas (cancel_slot: the people on them are emailed)');
      if (r.people?.includes('all')) can.push('edit and add people, with their emails'); else if (r.people?.length) can.push('tick or untick ' + r.people.join(', ') + ' on people');
      if (r.pages) can.push('edit the site\'s pages');
      if (r.rules) can.push('edit the rota rules');
      if (r.access) can.push('decide who else may use the site (site_access: readers and unit admins)');
      return { name: me?.name, id: r.person, tea_tsar: !!r.tea_tsar, unit_admin: !!r.unit_admin, can }; } },
  { name: 'my_tea_page', description: "Everyone: your own tea page: your upcoming duties (with each slot's id), swap requests to you and from you (only ones made before swaps went through at once), away dates, and the organiser tools you have (rotas you can plan, with the next dates to plan).",
    inputSchema: obj({}), run: async () => { const s = await api('api_state', TOKEN); const who = Object.fromEntries((s.people || []).map((p) => [p.id, p.name]));
      (s.duties || []).forEach((d) => { d.usual = (d.usual || []).map((id) => who[id] || id); });  // who usually does this duty: the people to ask for a swap
      delete s.people; delete s.badge; return s; } },
  { name: 'schedule', description: 'Everyone: slots of the rotas (research and tea talks, MLJC, TNJC, coffee, just/leaving tea, external seminars), with presenters and tea people by name. Defaults: from today, 90 days ahead.',
    inputSchema: obj({ from: { ...str, description: 'YYYY-MM-DD' }, to: { ...str, description: 'YYYY-MM-DD' }, type: { ...str, description: 'e.g. TNJC, MLJC, Research Talk, Tea Talk, Coffee Cleaning' },
      person: { ...str, description: 'name or id: only their slots' }, query: { ...str, description: 'text to find in titles, descriptions or guest names' } }),
    run: async (a) => { const b = await data(); const from = a.from || londonDay(), to = a.to || addDays(from, 90);
      const who = a.person ? personId(b, a.person) : null, q = String(a.query || '').toLowerCase();
      return b.data.schedule.filter((s) => s.start.slice(0, 10) >= from && s.start.slice(0, 10) <= to && (!a.type || s.type.toLowerCase() === a.type.toLowerCase())
        && (!who || s.presenter.includes(who) || s.tea.includes(who)) && (!q || [s.title, s.description, s.guest].join(' ').toLowerCase().includes(q))).map((s) => slotOut(b, s)); } },
  { name: 'people', description: 'Everyone: people on the rotas: position, which rotas they are on (TNJC, CSNJC, MLJC, Coffee), what they are exempt from (newcomer: the exemptions the rota rules still take off; the others stay), weekdays they are never available (unavailable), when they joined. Active only unless include_inactive.',
    inputSchema: obj({ include_inactive: bool, rota: { ...str, description: 'TNJC, CSNJC, MLJC or Coffee' }, query: { ...str, description: 'part of a name' } }),
    run: async (a) => { const b = await data(); const q = String(a.query || '').toLowerCase();
      return b.data.people.filter((p) => (a.include_inactive || p.active) && (!a.rota || p.rotas.includes(a.rota)) && (!q || p.name.toLowerCase().includes(q))); } },
  { name: 'rota_rules', description: 'Everyone: when newcomers join each duty, by position (the "You are added to the rota when" table), with the choices allowed.',
    inputSchema: obj({}), run: async () => { const b = await data(); return { rules: b.data.rota_rules, choices: b.data.options.rules }; } },
  { name: 'rotas_overview', description: 'Organisers: everyone active on the rotas you organise, the rotas they can be scheduled for, their upcoming slots and whether an email is registered.',
    inputSchema: obj({}), run: async () => api('api_rotas', TOKEN) },
  { name: 'list_pages', description: 'Everyone: the pages of the Gatsby Rotas site (guides and toolbox), by slug.',
    inputSchema: obj({}), run: async () => { const b = await data(); return Object.values(b.pages).map((p) => ({ slug: p.slug, title: p.title, saved: p.saved, by: p.by })); } },
  { name: 'read_page', description: 'Everyone: one page of the site as text, one line per block with its id (to use with edit_page).',
    inputSchema: obj({ slug: str }, ['slug']), run: async (a) => { const b = await data(); const p = b.pages[a.slug];
      if (!p) throw new Error(`No page "${a.slug}". Pages: ${Object.keys(b.pages).join(', ')}`); return `# ${p.title}\n\n` + pageText(p.blocks).join('\n'); } },

  { name: 'save_slot', description: 'Tsars: add a slot (no id) or change one (id: only the fields given change). Dates in London time: start "YYYY-MM-DDTHH:mm" (or "YYYY-MM-DD" for a week-long coffee duty, with end the last day). People by name or id. Organisers change their own rota, the tea tsar all. The calendar follows within the hour. To block a date, add a slot titled "Cancelled: <reason>" with nobody on it.',
    inputSchema: obj({ id: str, type: str, title: str, start: str, end: str, presenter: strs, tea: strs, guest: { ...str, description: 'guest speaker (presenter then stays empty)' },
      description: str, csnjc: bool, water_filter: bool }),
    run: async (a) => { const b = await data(true); let slot = {};
      if (a.id) { const s = b.data.schedule.find((x) => x.id === norm(a.id)); if (!s) throw new Error('No such slot (or it is more than 400 days old).');
        slot = { ...s, start: s.start.length > 10 ? s.start.slice(0, 16) : s.start, end: s.end ? (s.end.length > 10 ? s.end.slice(0, 16) : s.end) : null }; }
      for (const k of ['type', 'title', 'start', 'end', 'guest', 'description', 'csnjc', 'water_filter']) if (a[k] !== undefined) slot[k] = a[k];
      for (const k of ['presenter', 'tea']) if (a[k] !== undefined) slot[k] = a[k].map((w) => personId(b, w));
      slot.presenter ||= []; slot.tea ||= [];
      const saved = await api('api_site_save_slot', TOKEN, slot); changed(); return slotOut(b, saved); } },
  { name: 'cancel_slot', description: 'Tsars: cancel an upcoming talk or just tea of your rota (the presenter asked, or it can\'t happen). The slot stays, titled "Cancelled", without its presenter, who keeps their turn; the calendar shows it as cancelled. By default only the talk is cancelled and tea goes ahead ("just tea"); keep_tea false cancels the tea too (the tea people come off and keep their turn). A just tea slot always loses its tea people. Email: by default everyone on the slot gets one email with the reason; email lists only those to tell, [] tells nobody on it (the organiser is then told, unless that is you). A "Cancelled" title set with save_slot tells nobody, so it is refused for slots with people on them.',
    inputSchema: obj({ id: str, reason: { ...str, description: 'goes into the email, e.g. "Alex can\'t make it, so it is just tea this week"' },
      keep_tea: { ...bool, description: 'talks: true (default) = just tea, only the talk is cancelled; false = the tea is cancelled too' },
      email: { ...strs, description: 'only with announce none: names or ids of the people on the slot to email; leave out to email all of them, [] for none' },
      announce: { type: 'string', enum: ['reason', 'neutral', 'none'], description: 'confirmed slots: reason (default) = one email to the group (unit-wide list, or the TNJC/CSNJC/MLJC list) with the reason, signed with your title; neutral = without the reason (it goes to the organiser alone); none = no announcement, only the email option' } }, ['id', 'reason']),
    run: async (a) => { const b = await data(); const options = {};
      if (a.keep_tea !== undefined) options.keep_tea = a.keep_tea;
      if (a.email !== undefined) options.email = a.email.map((w) => personId(b, w));
      if (a.announce !== undefined) options.announce = a.announce;
      const r = await api('api_site_cancel_slot', TOKEN, norm(a.id), a.reason, options); changed();
      return { slot: slotOut(b, r.slot), emailed: r.emailed, no_address: r.no_address, announced: r.announced || undefined }; } },
  { name: 'remove_slot', description: 'Tsars: remove a slot that is not needed (bank holiday, closure) together with its calendar event. Nobody but invited guests is told: to tell the people on duty, use cancel_slot instead.',
    inputSchema: obj({ id: str }, ['id']), run: async (a) => { const r = await api('api_site_delete_slot', TOKEN, norm(a.id)); changed(); return r; } },
  { name: 'save_person', description: 'Tsars and unit admins: add a person (tea tsar or unit admin, no id) or change one (id or name: only the fields given change). Organisers can only tick or untick their own rota; the tea tsar and unit admins everything, including the registered email. Newcomers: give position and joined, and leave them exempt from all three duties: the bot adds them when the rota rules say. An exemption added to someone already on the rotas stays, and the bot hands the slots they hold for it to the next person in line (both emailed); the answer lists them (handed_on) and those still theirs (still_holds). active=false takes someone off the rotas (leavers); the answer then lists the slots they still hold.',
    inputSchema: obj({ id: { ...str, description: 'id or name' }, name: str, position: str, active: bool, rotas: { ...strs, description: 'all rotas they are on: TNJC, CSNJC, MLJC, Coffee' },
      excluded: { ...strs, description: 'exempt from: research, tea_talk, tea' }, joined: { ...str, description: 'YYYY-MM-DD' }, email: { ...str, description: 'new registered address (tea tsar, unit admins)' },
      cluster_id: { ...str, description: 'SWC cluster username, for the cluster\'s awaydate tool (tea tsar, unit admins)' },
      unavailable: { ...strs, description: 'weekdays they are never available, every week (Mon, Tue, Wed, Thu, Fri; [] clears): like away dates on those days, for talks and tea (not coffee weeks); the answer\'s weekday_note says what happens to their slots then (tea tsar, unit admins)' } }),
    run: async (a) => { const b = await data(true); let p = { rotas: [], excluded: [], active: true };
      if (a.id) { const id = personId(b, a.id); p = { ...b.data.people.find((x) => x.id === id) }; }
      const was = p.active;
      for (const k of ['name', 'position', 'active', 'rotas', 'excluded', 'joined', 'email', 'cluster_id', 'unavailable']) if (a[k] !== undefined) p[k] = a[k];
      const saved = await api('api_site_save_person', TOKEN, p); changed();
      if (p.id && was && p.active === false) {
        const today = londonDay();
        saved.still_holds = b.data.schedule.filter((s) => s.start.slice(0, 10) >= today && !CANCELLED_TITLE_RE.test(s.title) && (s.presenter.includes(p.id) || s.tea.includes(p.id))).map((s) => slotOut(b, s));
      }
      return saved; } },
  { name: 'remove_from_tea_system', description: 'Tea tsar and unit admins: take someone who has left the Unit out of the tea system for good, as their own "Leave the tea system" link would: inactive, registered email and tea-page link cleared (no more emails from the bot or the reminders), swap requests dropped. Nobody is emailed unless they still hold slots (then the tea tsar, organisers in cc). Undo: active=true and their email again with save_person.',
    inputSchema: obj({ id: { ...str, description: 'id or name' } }, ['id']),
    run: async (a) => { const b = await data(true); const r = await api('api_site_leave', TOKEN, personId(b, a.id)); changed(); return r; } },
  { name: 'put_on_rota', description: 'Tsars and unit admins: put several people on a rota and/or take them off at once (TNJC, CSNJC, MLJC or Coffee). People by name or id. Organisers only their own rota.',
    inputSchema: obj({ rota: str, add: strs, remove: strs }, ['rota']),
    run: async (a) => { const b = await data(true);
      const r = await api('api_site_set_rota', TOKEN, a.rota, (a.add || []).map((w) => personId(b, w)), (a.remove || []).map((w) => personId(b, w))); changed();
      return r.map((p) => ({ name: p.name, rotas: p.rotas })); } },
  { name: 'site_access', description: 'Tsars and unit admins: who else may use the Gatsby Rotas site besides the people on the rotas: readers (read only, e.g. for a newsletter) and unit admins (change every rota\'s slots and people, and this list).',
    inputSchema: obj({}), run: async () => api('api_site_access', TOKEN) },
  { name: 'save_site_access', description: 'Tsars and unit admins: add someone to the site access list (name, email, role Reader or Unit admin; notify=true emails them a link that signs them in), or change an entry (id from site_access). Someone on the rotas can only be a unit admin: they read the site already. Only the tea tsar and the unit admins make, change or remove unit admins; rota organisers keep the readers.',
    inputSchema: obj({ id: str, name: str, email: str, role: { ...str, description: 'Reader or Unit admin' }, notify: bool }, ['name', 'email', 'role']),
    run: async (a) => api('api_site_save_access', TOKEN, a) },
  { name: 'remove_site_access', description: 'Tsars and unit admins: take someone off the site access list (id from site_access); someone not on the rotas is signed out at once.',
    inputSchema: obj({ id: str }, ['id']), run: async (a) => api('api_site_remove_access', TOKEN, a.id) },
  { name: 'save_rota_rule', description: 'Tea tsar: change when newcomers of a position join a duty. Values from rota_rules choices.',
    inputSchema: obj({ id: str, research: str, tea_talk: str, tea: str }, ['id']),
    run: async (a) => { const rule = { id: norm(a.id) }; for (const k of ['research', 'tea_talk', 'tea']) if (a[k] !== undefined) rule[k] = a[k];
      const r = await api('api_site_save_rule', TOKEN, rule); changed(); return r; } },
  { name: 'edit_page', description: 'Tsars: change a page of the site, with ops applied in order: {op:"update", id, rt} new text for a block; {op:"insert", tmp, parent, after, type, rt} a new block (type p, h1, h2, h3, ul, ol, todo, toggle, quote) under parent (the page slug or a block id) after block `after` (or first); {op:"move", id, parent, after} any block (views and columns too) to another place, after block `after` (or first); {op:"delete", id}; {op:"cells", id, cells:[rt,…]} a table row; {op:"title", title}. rt is rich text: [{text, b?, i?, s?, u?, code?, color?, href?}]. Read the page first for the block ids.',
    inputSchema: obj({ slug: str, ops: { type: 'array', items: { type: 'object' } } }, ['slug', 'ops']),
    run: async (a) => { const p = await api('api_site_edit_page', TOKEN, a.slug, a.ops); changed(); return `# ${p.title}\n\n` + pageText(p.blocks).join('\n'); } },

  { name: 'set_talk_title', description: 'Everyone: set the title and description (abstract, paper link, speaker bio) of any upcoming talk, not only your own (the calendar and the reminder emails show them). Not for tentative or cancelled slots. slot_id from schedule or my_tea_page.',
    inputSchema: obj({ slot_id: str, title: str, description: str }, ['slot_id', 'title']),
    run: async (a) => { const r = await api('api_title', TOKEN, norm(a.slot_id), a.title, a.description || ''); changed(); return r; } },
  { name: 'ask_swap', description: 'Everyone: hand one of your duties to someone (my_tea_page lists who usually does it). Agree it with them first: it goes through at once, and you both get an email with a link to undo it.',
    inputSchema: obj({ slot_id: str, duty: { type: 'string', enum: ['presenter', 'tea'] }, to: { ...str, description: 'name or id' } }, ['slot_id', 'duty', 'to']),
    run: async (a) => { const b = await data(); const r = await api('api_swap', TOKEN, norm(a.slot_id), a.duty, personId(b, a.to)); changed(); return r; } },
  { name: 'take_over', description: 'Everyone: take over a colleague\'s duty (slot_id from schedule). Agree it with them first: it goes through at once, and you both get an email with a link to undo it. from: whose duty, when several people are on it.',
    inputSchema: obj({ slot_id: str, duty: { type: 'string', enum: ['presenter', 'tea'] }, from: { ...str, description: 'name or id; optional when one person is on that duty' } }, ['slot_id', 'duty']),
    run: async (a) => { const b = await data(); const slot = b.data.schedule.find((s) => norm(s.id) === norm(a.slot_id)); if (!slot) throw new Error('Unknown slot.');
      const on = a.duty === 'tea' ? slot.tea : slot.presenter; const from = a.from ? personId(b, a.from) : on.length === 1 ? on[0] : null;
      if (!from) throw new Error(on.length ? 'Several people are on that duty; say whose with from.' : 'Nobody is on that duty.');
      const r = await api('api_take_over', TOKEN, norm(a.slot_id), a.duty, from); changed(); return r; } },
  { name: 'sign_off_cancellation', description: 'Tsars: sign off (approve true: cancel and announce) or turn down (it goes ahead) a member\'s tentative cancellation of a slot of your rota (code from my_tea_page, "to_sign"). Confirm with the user first.',
    inputSchema: obj({ code: str, approve: bool }, ['code', 'approve']), run: async (a) => { const r = await api('api_answer_cancellation', a.code, a.approve); changed(); return r; } },
  { name: 'withdraw_cancellation', description: 'Everyone: withdraw your own tentative cancellation before it is signed off (code from my_tea_page, a duty\'s "cancel_pending").',
    inputSchema: obj({ code: str }, ['code']), run: async (a) => { const r = await api('api_withdraw_cancellation', TOKEN, a.code); changed(); return r; } },
  { name: 'answer_swap', description: 'Everyone: accept or decline an old swap request made to you (code from my_tea_page, "incoming").',
    inputSchema: obj({ code: str, accept: bool }, ['code', 'accept']), run: async (a) => { const r = await api('api_answer_swap_mine', TOKEN, a.code, a.accept); changed(); return r; } },
  { name: 'withdraw_swap', description: 'Everyone: withdraw a swap request you made (code from my_tea_page, a duty\'s "pending").',
    inputSchema: obj({ code: str }, ['code']), run: async (a) => { const r = await api('api_withdraw_swap', TOKEN, a.code); changed(); return r; } },
  { name: 'cant_make_it', description: "Everyone: the normal way out of one of your duties: the bot hands it to the next free person in line (fair rules, away dates) and emails you both; you keep your turn, and your email has an undo link. Until 12 days before a talk, 3 days before tea or coffee duty; closer than that, swap (ask_swap) after agreeing it with a colleague. my_tea_page shows can_hand_on per duty.",
    inputSchema: obj({ slot_id: str, duty: { type: 'string', enum: ['presenter', 'tea'] } }, ['slot_id', 'duty']),
    run: async (a) => { const r = await api('api_cant_make_it', TOKEN, norm(a.slot_id), a.duty); changed(); return r; } },
  { name: 'cancel_talk', description: 'Everyone: last resort when nobody can do it: asks to cancel your own upcoming talk (tea stays: just tea) or tea or coffee duty (nobody in your place; a just tea: cancelled). Tentative until the tsar of that rota signs it off (they get an email; until then you are on duty, and if they don\'t answer, it goes ahead); then it is announced. You keep your turn. Prefer cant_make_it or a swap. Confirm with the user first.',
    inputSchema: obj({ slot_id: str, reason: { ...str, description: 'why it cannot go ahead and nobody can take over' }, duty: { type: 'string', enum: ['presenter', 'tea'], description: 'default presenter' },
      announce: { type: 'string', enum: ['reason', 'neutral'], description: 'a confirmed slot\'s cancellation is announced to the people it affects (a talk: the group list): reason (default) includes the reason, what they could have done instead and how they knew in advance; neutral (only for a genuinely private reason: health, family) only says it is cancelled and by whom; the reason goes to the tsar alone. Default reason.' } }, ['slot_id', 'reason']),
    run: async (a) => { const r = await api('api_cancel', TOKEN, norm(a.slot_id), a.reason, a.duty || 'presenter', a.announce || 'reason'); changed(); return r; } },
  { name: 'add_away', description: 'Everyone: add dates you are away (you will not be scheduled then).',
    inputSchema: obj({ from: { ...str, description: 'YYYY-MM-DD' }, to: { ...str, description: 'YYYY-MM-DD' }, reason: str }, ['from', 'to']),
    run: async (a) => api('api_add_away', TOKEN, a.from, a.to, a.reason || '') },
  { name: 'set_unavailable_days', description: 'Everyone: weekdays you are never available, every week (e.g. a clinic on Monday afternoons): Mon, Tue, Wed, Thu, Fri; [] clears. The bot then treats those days like away dates (no talks or tea then; coffee weeks aside). Replaces what was set.',
    inputSchema: obj({ days: strs }, ['days']), run: async (a) => api('api_set_unavailable', TOKEN, a.days) },
  { name: 'remove_away', description: 'Everyone: remove away dates (row number from my_tea_page, "away").',
    inputSchema: obj({ row: { type: 'number' } }, ['row']), run: async (a) => api('api_remove_away', TOKEN, a.row) },
  { name: 'set_photo', description: 'Everyone: change your photo on the site from a picture file on this computer (cut to a small square for the site; kept at up to 1600px in the bot\'s Drive), or remove it (no file). Tsars can do it for anyone (person).',
    inputSchema: obj({ file: { ...str, description: 'path to a JPEG, PNG or HEIC; leave out to remove the photo' }, person: { ...str, description: 'name or id; yourself if left out' } }),
    run: async (a) => { const b = await data(); const id = a.person ? personId(b, a.person) : b.me?.person;
      const v = a.file ? photoVersions(a.file.replace(/^~(?=\/)/, os.homedir())) : { small: '', full: null };
      await api('api_site_save_photo', TOKEN, id, v.small, v.full); return a.file ? 'Photo saved.' : 'Photo removed.'; } },
  { name: 'slides', description: 'Members: the talk slides the bot keeps (on the site under each talk and in Past talks), newest first, with their talk. Filters: person (a speaker, name or id), type (Research Talk, Tea Talk, MLJC, TNJC, External Seminar), from/to (YYYY-MM-DD), query (title, speaker or file name).',
    inputSchema: obj({ person: str, type: str, from: str, to: str, query: str }),
    run: async (a) => slidesList(await data(), a) },
  { name: 'past_talks', description: 'Members: every talk since 2004 (research and tea talks, journal clubs, external seminars, leaving teas), newest first, with speakers and whether slides are kept. Filters: person (a speaker, name or id), type, from/to (YYYY-MM-DD), query (title or speaker); at most 200 (limit).',
    inputSchema: obj({ person: str, type: str, from: str, to: str, query: str, limit: { type: 'number' } }),
    run: async (a) => {
      const b = await data();
      const older = (await again('api_site_talks', '', TOKEN)) || [];
      const today = londonDay(), who = a.person ? personId(b, a.person) : '', q = String(a.query || '').toLowerCase();
      const talkTypes = ['Research Talk', 'Tea Talk', 'External Seminar', 'Leaving Tea', 'MLJC', 'TNJC'];
      const recent = b.data.schedule.filter((s) => talkTypes.includes(s.type) && s.start.slice(0, 10) < today && !CANCELLED_TITLE_RE.test(s.title));
      const slides = slidesList(b);
      return [...recent.reverse(), ...older].filter((s) => (!who || s.presenter.includes(who)) && (!a.type || s.type.toLowerCase() === String(a.type).toLowerCase())
        && (!a.from || s.start.slice(0, 10) >= a.from) && (!a.to || s.start.slice(0, 10) <= a.to)
        && (!q || [s.title, s.guest, ...names(b, s.presenter)].join(' ').toLowerCase().includes(q)))
        .slice(0, Math.min(Number(a.limit) || 50, 200))
        .map((s) => ({ date: s.start.slice(0, 10), type: s.type, title: s.title, speakers: s.guest ? [s.guest] : names(b, s.presenter), slot_id: s.id,
          slides: slides.filter((f) => f.slot_id === s.id || (!f.slot_id && f.date === s.start.slice(0, 10) && f.type === s.type)).map((f) => f.id) })); } },
  { name: 'download_slides', description: 'Members: save talk slides as PDFs on this computer: one (id from slides), or every one matching the slides filters (all: true for the whole archive). Into dir (default ~/Downloads/Gatsby talk slides), named as on the cluster (YYYY-MM-DD_Name.pdf); a file of that name and size already there is skipped.',
    inputSchema: obj({ id: str, all: bool, person: str, type: str, from: str, to: str, query: str, dir: str }),
    run: async (a) => {
      const b = await data();
      const list = a.id ? slidesList(b).filter((x) => x.id === a.id) : slidesList(b, a);
      if (!list.length) throw new Error(a.id ? 'No slides with that id.' : 'No slides match.');
      if (!a.id && !a.all && !(a.person || a.type || a.from || a.to || a.query)) throw new Error(`That would be all ${list.length} files: say all: true, or filter.`);
      const dir = home(a.dir || '~/Downloads/Gatsby talk slides');
      const saved = [], skipped = [];
      for (const f of list) {
        const target = path.join(dir, path.basename(f.file));
        if (fs.existsSync(target) && Math.round(fs.statSync(target).size / 1024) === f.size_kb) { skipped.push(f.file); continue; }
        saved.push(await downloadSlides(f, dir));
      }
      return { dir, saved: saved.length, skipped_same: skipped.length, files: saved.map((x) => path.basename(x)) }; } },
  { name: 'upload_slides', description: 'A talk\'s speakers (its rota\'s tsars; anyone for a guest\'s talk): add the slides of a talk from a PDF on this computer, any size. Replaces the talk\'s earlier slides (with several speakers: only your own part). slot_id from schedule or my_tea_page. The cluster copy follows within the hour.',
    inputSchema: obj({ slot_id: str, file: { ...str, description: 'path to the PDF' } }, ['slot_id', 'file']),
    run: async (a) => {
      const file = home(a.file);
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 1024).indexOf('%PDF') < 0) throw new Error('That is not a PDF. Slides are PDF only (File → Export → PDF).');
      const start = await api('api_slides_start', TOKEN, norm(a.slot_id), buf.length);
      let last = null;
      for (let offset = 0; offset < buf.length; offset += start.chunk) last = await api('api_slides_chunk', TOKEN, start.code, offset, buf.subarray(offset, offset + start.chunk).toString('base64'));
      changed();
      return last.message || 'Saved.'; } },
  { name: 'remove_slides', description: 'A talk\'s speakers, its rota\'s tsars: take the talk\'s slides off the site; the cluster copy goes within the hour.',
    inputSchema: obj({ slot_id: str }, ['slot_id']), run: async (a) => { const r = await api('api_slides_remove', TOKEN, norm(a.slot_id)); changed(); return r; } },
  { name: 'set_my_cluster_id', description: 'Everyone: your username on the SWC cluster (before @ssh.swc.ucl.ac.uk), so that the cluster\'s awaydate tool finds you. Empty clears it.',
    inputSchema: obj({ cluster_id: str }, ['cluster_id']), run: async (a) => { const r = await api('api_set_cluster_id', TOKEN, a.cluster_id); changed(); return r; } },
  { name: 'set_cluster_ids', description: 'Tea tsar and unit admins: fill in several people\'s SWC cluster IDs at once, e.g. matched from the SWC directory: ids [{person: name or id, cluster_id}]. Only people without one get it (nobody\'s own entry is overwritten) and no ID goes to two people; the answer says what was set and what was skipped.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'object' } } }, ['ids']),
    run: async (a) => { const b = await data(); const r = await api('api_site_set_cluster_ids', TOKEN, a.ids.map((x) => ({ id: personId(b, x.person || x.id), cluster_id: x.cluster_id }))); changed(); return r; } },
  { name: 'change_my_email', description: 'Everyone: change the address the bot emails you at. The bot sends a confirmation link to the new address first.',
    inputSchema: obj({ email: str }, ['email']), run: async (a) => api('api_change_email', TOKEN, a.email) },
  { name: 'leave_tea_system', description: 'Everyone: leave the tea system for good, for someone no longer a member of the Unit: you are marked inactive, the bot stops emailing you, and the tea tsar and organisers hear about slots you still hold. Only the tea tsar can undo it.',
    inputSchema: obj({ i_have_left_the_unit: { type: 'boolean', description: 'must be true' } }, ['i_have_left_the_unit']),
    run: async (a) => { if (a.i_have_left_the_unit !== true) throw new Error('Only for someone who has left the Unit.'); return api('api_leave', TOKEN); } },

];

// ---------- MCP over stdio (JSON-RPC 2.0, one message per line) ----------

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (initialized, cancelled) need no answer
  try {
    if (method === 'initialize') {
      return send({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'gatsby-teabot', version: '1.0.0' },
        instructions: 'The Gatsby Unit tea and talk rotas (the Gatsby Rotas site and the tea bot). Acts as one person; changes are logged under their name and the calendar follows within the hour.' } });
    }
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return send({ id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
      try {
        const out = await tool.run(params.arguments || {});
        return send({ id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] } });
      } catch (err) {
        return send({ id, result: { content: [{ type: 'text', text: err.message }], isError: true } });
      }
    }
    send({ id, error: { code: -32601, message: `Unknown method ${method}` } });
  } catch (err) {
    send({ id, error: { code: -32603, message: err.message } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg);
  }
});
