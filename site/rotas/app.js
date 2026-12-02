// Gatsby Rotas: the unit's talk, tea and coffee rotas and the guides to them, at site/rotas/ next to the tea
// page. The tea bot (apps-script/automation/Site.js) keeps the pages and the rota data; tsars edit both here
// (edit.js). Nothing is shown that the bot hasn't just confirmed. No build step.
'use strict';

const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const CONFIG = {
  // the tea page's back end (apps-script/page); locally, the stand-in from gatsby-rotas/tools/dev_server.py
  api: LOCAL ? 'api' : 'https://script.google.com/macros/s/AKfycbxjB4wiJ-jluRobucTdMruvxRofOwb1TXVIxgIe_vnPr06t2gg3hybxrV8Rmfp9Ufmx/exec',
  teaPage: '../',
  rememberDays: 182,
  timeZone: 'Europe/London',
};

// the tabs at the top: the rotas (home page), then the guides; your tea page is top right (renderAccount)
const NAV = [
  { slug: 'home', label: 'Rotas' },
  { slug: 'tea-system', label: 'Tea System' },
  { slug: 'tnjc', label: 'TNJC' },
  { slug: 'mljc', label: 'MLJC' },
  { slug: 'coffee', label: 'Coffee' },
];

const TYPES = {
  'Research Talk': { cls: 'research', label: 'Research Talk', talk: true },
  'Tea Talk': { cls: 'tea-talk', label: 'Tea Talk', talk: true },
  'External Seminar': { cls: 'external', label: 'External Seminar', talk: true },
  'Leaving Tea': { cls: 'leaving', label: 'Leaving Tea', talk: true },
  'Just Tea': { cls: 'just-tea', label: 'Just Tea' },
  'MLJC': { cls: 'mljc', label: 'MLJC', talk: true },
  'TNJC': { cls: 'tnjc', label: 'TNJC', talk: true },
  'Coffee Cleaning': { cls: 'coffee', label: 'Coffee' },
};
// one emoji per kind of slot ("Tea": tea duty), the same in the bot's emails and on the tea page (tests/run.js checks)
const TYPE_EMOJI = {"Research Talk": "🧪", "Tea Talk": "🎤", "External Seminar": "🎓", "Leaving Tea": "👋", "Just Tea": "🫖", "MLJC": "🤖", "TNJC": "🧠", "CSNJC": "🧠", "Coffee Cleaning": "☕", "Tea": "🍵"};
const ROTA_EMOJI = { TNJC: TYPE_EMOJI.TNJC, CSNJC: TYPE_EMOJI.CSNJC, MLJC: TYPE_EMOJI.MLJC, Coffee: TYPE_EMOJI['Coffee Cleaning'] };
const UNIT_WIDE = ['Research Talk', 'Tea Talk', 'External Seminar', 'Leaving Tea', 'Just Tea'];

let params = new URLSearchParams(location.search); // again on each move between pages (show)
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function href(query = {}, hash = '') {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v && !(k === 'p' && v === 'home')) q.set(k, v);
  if (params.get('mode')) q.set('mode', params.get('mode'));
  const s = q.toString();
  return (s ? '?' + s : './') + (hash ? '#' + hash : '');
}
const pageHref = (slug, hash) => href({ p: slug }, hash);
const personHref = (id) => href({ person: id });
const slotHref = (id) => href({ slot: id });

// ---------- signing in ----------
// The bot hands out pages and data only for the unit key (PAGE_KEY) or a member's own token. A browser gets
// them from the emailed sign-in link (?signin=), a personal tea-page link (?t=), a general link (?k=), or the
// tea page's own memory of its visitor, and keeps them for six months. People on the site access list who are not
// on the rotas (readers, some unit admins) get their own code instead, without the key (member: false); they have
// no tea page.

const SESSION = 'gatsby-rotas';
const CACHE = 'gatsby-rotas-cache'; // where browsers used to keep pages and data; dropped
const TEA_PAGE_MEMORY = 'gatsby-tea-page';
const FRESH_MS = 60e3; // what the bot said is used for this long; then it is asked again before anything is shown

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private mode: this visit only */ } },
  raw(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  drop(...ks) { try { ks.forEach((k) => localStorage.removeItem(k)); } catch { /* nothing stored */ } },
};
let memorySession = null;

function session() {
  const s = store.get(SESSION) || memorySession;
  return s && (s.key || s.token) && Date.parse(s.until) > Date.now() ? s : null;
}

function remember({ key = '', token = '', person = '', name = '', member = true }) {
  memorySession = { key, token, person, name, member, until: new Date(Date.now() + CONFIG.rememberDays * 864e5).toISOString() };
  store.set(SESSION, memorySession);
  bundle = null;
  // one site: "My tea page" then opens this person's page without a code in the address
  if (token && member) { try { localStorage.setItem(TEA_PAGE_MEMORY, token); } catch { /* fine */ } }
}

// on the rotas (has a tea page); sessions from before the access list are all members'
const isMember = () => session()?.member !== false;

function forget() {
  memorySession = null;
  bundle = null;
  store.drop(SESSION);
}

class SignedOut extends Error {}

// Now and then Google never delivers the bot's answer to one call (the bot was done in seconds; asking again
// works). Calls that only read are asked again after READ_PATIENCE_MS, twice; changes are never sent twice.
const READS = new Set(['api_site_bundle', 'api_site_photos', 'api_site_people', 'api_site_access', 'api_page_icon', 'api_site_talks', 'api_site_slot']);
const READ_PATIENCE_MS = 15e3;
const SLOW_READS = new Set(['api_site_talks', 'api_site_photos']);   // the whole talk history; every photo (about a minute)

// each attempt also goes to the anonymous diagnostics (telemetry.js): the call's name, time and outcome
const track = (...a) => window.GatsbyTelemetry?.call(...a);

async function api(fn, ...args) {
  for (let attempt = 1; ; attempt++) {
    const stop = READS.has(fn) ? new AbortController() : null;
    const timer = stop && setTimeout(() => stop.abort(), SLOW_READS.has(fn) ? 60e3 : READ_PATIENCE_MS);   // these take longer when not cached
    const t0 = performance.now();
    let answered = false;
    try {
      const res = await fetch(CONFIG.api, { method: 'POST', body: JSON.stringify({ fn, args }), credentials: 'omit', redirect: 'follow', signal: stop?.signal });
      const out = await res.json().catch((err) => {
        if (stop?.signal.aborted) throw err;
        return { ok: false, error: `The server answered ${res.status}.` };
      });
      answered = true;
      track(fn, performance.now() - t0, out.ok ? 'ok' : 'error', attempt, out.error);
      if (!out.ok) throw new Error(out.error || 'Something went wrong.');
      return out.result;
    } catch (err) {
      if (!answered) track(fn, performance.now() - t0, stop?.signal.aborted ? (attempt === 3 ? 'gave up' : 'timeout') : 'network', attempt, err?.message);
      if (!stop?.signal.aborted) throw err;
      if (attempt === 3) throw new Error('the tea bot did not answer');
    } finally {
      clearTimeout(timer);
    }
  }
}

let bundle = null;
let bundleAt = 0; // when the bot was asked for it
let asking = null;
const fresh = () => bundle && Date.now() - bundleAt < FRESH_MS;
const editing = () => !!document.querySelector('.edit-form, article.editing');

// The pages and data, as the bot has them now: what it said in the last minute, or else its answer to a new
// question (the caller shows the bar: waitFor).
async function loadBundle() {
  return fresh() ? bundle : ask();
}

function ask() {
  return (asking ||= (async () => {
    const s = session();
    if (!s) throw new SignedOut();
    const at = Date.now();
    const b = await timed('api_site_bundle', s.key, s.token);
    if (!b) { forget(); throw new SignedOut(); }
    keep(b);
    bundleAt = at;
    if (b.me) await loadEditor();
    // the page doesn't wait for newer photos: people show with their initials until they come
    loadPhotos().then((newer) => newer && redraw()).catch(() => {});
    return b;
  })().finally(() => { asking = null; }));
}

const sig = (b) => JSON.stringify([b.pages, b.data.schedule, b.data.people, b.data.rota_rules, b.data.options, b.me, b.photos_version, b.slides]);

// While the page is in view the bot is asked again every minute and the page redrawn when anything changed.
// Coming back to the tab later, the page is hidden until the bot has answered.
async function recheck(wait) {
  if (!bundle || editing() || !session()) return;
  const before = sig(bundle);
  const job = async () => {
    await ask();
    if (sig(bundle) !== before || $('#main .load-error')) await redraw();
    footerMeta();
  };
  try {
    await (wait ? waitFor(job(), 'Checking for changes…', usual('api_site_bundle')) : job());
  } catch (err) {
    if (wait || err instanceof SignedOut) failed(err);
  }
}
setInterval(() => { if (document.visibilityState === 'visible' && !fresh() && !asking) recheck(false); }, 10e3);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && bundle && !fresh()) recheck(true); });

// after newer data or photos arrived: what is on screen again, unless someone is editing it
async function redraw() {
  if (editing()) return footerMeta();
  const y = window.scrollY;
  await route();
  window.scrollTo(0, y);
  renderAccount();
}

// the bot's answer, or a copy changed by an edit here (edit.js)
function keep(b) {
  bundle = b;
  data = null;
  return b;
}

function failed(err) {
  if (err instanceof SignedOut) return signInPage({ notice: 'Please sign in again.' });
  console.error(err);
  $('#main').innerHTML = `<p class="empty load-error">The rotas could not be loaded right now (${esc(err.message)}). Please try again in a minute.</p>`;
}

// ---------- waiting for the bot ----------
// While the bot is asked, the page is hidden behind a bar that fills over the time it usually takes: the
// middle of its last five answers on this browser.
const TIMES = 'gatsby-rotas-times';
const USUAL_MS = { api_site_bundle: 4000, api_site_sign_in: 3000, api_site_sign_in_token: 3000 };

function usual(fn) {
  const t = [...((store.get(TIMES) || {})[fn] || [])].sort((a, b) => a - b);
  return t.length ? t[t.length >> 1] : USUAL_MS[fn] || 3000;
}

async function timed(fn, ...args) {
  const t0 = performance.now();
  const out = await api(fn, ...args);
  const all = store.get(TIMES) || {};
  all[fn] = [...(all[fn] || []), Math.round(performance.now() - t0)].slice(-5);
  store.set(TIMES, all);
  return out;
}

let waiting = null;
async function waitFor(promise, label, ms) {
  if (waiting) { waiting.count++; } else {
    const el = document.createElement('div');
    el.className = 'waiting';
    el.setAttribute('role', 'status');
    const n = Math.max(1, Math.round(ms / 1000));
    el.innerHTML = `<p>${esc(label)}</p><div class="bar" aria-hidden="true"><span></span></div>
      <p class="eta">Usually about ${n} second${n === 1 ? '' : 's'}.</p>`;
    document.body.append(el);
    document.body.classList.add('is-waiting');
    const t0 = performance.now();
    const tick = () => {
      const t = performance.now() - t0;
      // 90% at the usual time, then ever slower
      $('.bar span', el).style.transform = `scaleX(${t < ms ? 0.9 * t / ms : 0.99 - 0.09 * Math.exp((ms - t) / ms)})`;
      if (t > 2 * ms + 1000) $('.eta', el).textContent = 'Taking longer than usual…';
    };
    tick();
    waiting = { el, count: 1, timer: setInterval(tick, 100) };
  }
  try {
    return await promise;
  } finally {
    if (!--waiting.count) {
      clearInterval(waiting.timer);
      waiting.el.remove();
      waiting = null;
      document.body.classList.remove('is-waiting');
    }
  }
}

// ---------- moving between pages ----------
// Links to other pages of the site open in place, so the bot's answer of the last minute is reused.

async function show(y = 0) {
  params = new URLSearchParams(location.search);
  renderNav(params.get('person') || params.get('slot') ? '' : params.get('p') || 'home');
  const job = async () => {
    await route();
    renderAccount();
  };
  try {
    await (fresh() ? job() : waitFor(job(), bundle ? 'Checking for changes…' : 'Getting the latest rotas…', usual('api_site_bundle')));
    if (!location.hash) window.scrollTo(0, y);
  } catch (err) {
    failed(err);
  }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target || a.hasAttribute('download')) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname !== location.pathname || (url.search === location.search && url.hash)) return;
  if (editing() || document.body.classList.contains('signed-out')) return; // the browser's own way (edit.js asks first)
  e.preventDefault();
  history.replaceState({ y: window.scrollY }, '');
  history.pushState({ y: 0 }, '', url);
  show().then(() => $('#main').focus({ preventScroll: true }));
});

window.addEventListener('popstate', (e) => {
  if (editing()) return location.reload();
  show(e.state?.y || 0);
});
history.scrollRestoration = 'manual';

// ---------- data ----------

let data = null;
let olderTalks = null, olderAsking = null;

// every talk before the site's own data, back to 2004 (asked for once, when needed)
function loadOlder() {
  if (olderTalks) return Promise.resolve(olderTalks);
  return (olderAsking ||= (async () => {
    const s = session();
    if (!s) throw new SignedOut();
    olderTalks = (await api('api_site_talks', s.key, s.token)) || [];
    data = null;
    return olderTalks;
  })().finally(() => { olderAsking = null; }));
}

function loadData() {
  if (data) return data;
  const d = bundle.data;
  const people = new Map(d.people.map((p) => [p.id, p]));
  // cancelled titles, also misspelt (canceled, cancelld, canclled, cancellation…), "called off", "No TNJC/talk/tea…"; same pattern as the bot's is_cancelled_title
  const CANCELLED_TITLE_RE = /\bcan?c+[ae]?l+(?:e?d|ation|ing)?\b|\bcalled\s+off\b|\bno\s+(?:tnjc|mljc|csnjc|jc|talk|research\s+talk|tea|seminar|journal\s+club)\b/i;
  const slot = (s) => ({
    ...s,
    startDate: new Date(s.start.length === 10 ? s.start + 'T00:00:00' : s.start),
    allDay: s.start.length === 10,
    tentative: /\[[^\]]*tentative\]/i.test(s.title),
    cancelled: CANCELLED_TITLE_RE.test(s.title),
    cleanTitle: s.title.replace(/\[[^\]]*tentative\]/ig, '').trim(),
  });
  const slots = d.schedule.filter((s) => TYPES[s.type]).map(slot).sort((a, b) => a.startDate - b.startDate);
  // talks before the site's own data, once asked for (Past talks, an old slot's page, a person's page): api_site_talks
  const older = (olderTalks || []).filter((s) => TYPES[s.type]).map((s) => slot({ end: null, description: '', water_filter: false, ...s, old: true }))
    .sort((a, b) => a.startDate - b.startDate);
  const pageIds = new Map(Object.values(bundle.pages).map((p) => [p.id, p.slug]));
  const blockPages = new Map();
  const walk = (blocks, slug) => (blocks || []).forEach((b) => { blockPages.set(b.id, slug); walk(b.children, slug); });
  Object.values(bundle.pages).forEach((p) => walk(p.blocks, p.slug));
  // talk slides (the bot's "Talk slides" folder, Slides.js): by slot, matched by the slot they were saved for, or (copied
  // from the cluster) by kind and day; those of talks before the site's data are in the past-talks list on their own
  const slidesBySlot = new Map();
  const slidesArchive = [];
  const byDay = new Map();
  for (const s of [...older, ...slots]) if (!s.cancelled) byDay.set(`${s.type}|${s.start.slice(0, 10)}`, byDay.get(`${s.type}|${s.start.slice(0, 10)}`) || s);
  const byId = new Map([...older, ...slots].map((s) => [s.id, s]));
  for (const f of bundle.slides || []) {
    const s = (f.slot && byId.get(f.slot)) || (!f.slot && byDay.get(`${f.type}|${f.date}`));
    if (s) slidesBySlot.set(s.id, [...(slidesBySlot.get(s.id) || []), f]);
    else slidesArchive.push(f);
  }
  return (data = { ...d, slots, older, peopleById: people, pageIds, blockPages, slidesBySlot, slidesArchive });
}

const can = {
  any: () => !!(bundle?.me && (bundle.me.pages || bundle.me.rules || bundle.me.people.length || bundle.me.slots.length)),
};

const fmt = (opts) => new Intl.DateTimeFormat('en-GB', { timeZone: CONFIG.timeZone, ...opts });
const F = {
  day: fmt({ weekday: 'short' }),
  date: fmt({ day: 'numeric', month: 'short' }),
  full: fmt({ weekday: 'long', day: 'numeric', month: 'long' }),
  time: fmt({ hour: '2-digit', minute: '2-digit', hour12: false }),
  month: fmt({ month: 'long', year: 'numeric' }),
  key: fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }),
  stamp: fmt({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }),
};
const dayKey = (d) => F.key.format(d).split('/').reverse().join('-'); // YYYY-MM-DD in London
const todayKey = () => dayKey(new Date());
// the year of a date outside this year (lists only show day and month): '' this year
const otherYear = (d) => { const y = dayKey(d).slice(0, 4); return y === todayKey().slice(0, 4) ? '' : y; };
function mondayOf(key) {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const keyDate = (key) => new Date(key + 'T12:00:00Z');

// ---------- page content ----------

// A page, person or block id written as an address ("/<id>", or the old Notion form) -> where it is on the site;
// an id the site does not know leaves the text unlinked.
function resolveHref(url) {
  const u = String(url || '');
  const ids = u.replace(/-/g, '').match(/[0-9a-f]{32}/g);
  if (!ids || !/^(\/|https?:\/\/([\w-]+\.)?notion\.(so|site))/.test(u)) return u;
  const anchor = (u.split('#')[1] || '').replace(/-/g, '');
  const id = u.includes('#') ? u.split('#')[0].replace(/-/g, '').match(/[0-9a-f]{32}/g)?.pop() : ids[ids.length - 1];
  return targetHref(id, /^[0-9a-f]{32}$/.test(anchor) ? anchor : '');
}

function targetHref(id, anchor = '') {
  const d = loadData();
  if (d.pageIds.has(id)) return pageHref(d.pageIds.get(id), anchor);
  if (d.blockPages.has(id)) return pageHref(d.blockPages.get(id), id);
  if (d.peopleById.has(id)) return personHref(id);
  return '';
}

const COLOURS = /^(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/;

function rich(rt) {
  return (rt || []).map((r) => {
    let h = esc(r.text).replace(/\n/g, '<br>');
    if (r.code) h = `<code>${h}</code>`;
    if (r.s) h = `<del>${h}</del>`;
    if (r.u) h = `<u>${h}</u>`;
    if (r.i) h = `<em>${h}</em>`;
    if (r.b) h = `<strong>${h}</strong>`;
    if (r.color && COLOURS.test(r.color)) h = `<span class="nc-${r.color}" data-color="${r.color}">${h}</span>`;
    if (r.page) {
      const to = targetHref(r.page);
      return to ? `<a href="${esc(to)}" data-page="${r.page}">${h}</a>` : h;
    }
    if (r.href) {
      const to = resolveHref(r.href);
      if (!to) return h;
      const external = /^(https?:|mailto:)/i.test(to) && !to.startsWith(location.origin + '/');
      return `<a href="${esc(to)}" data-href="${esc(r.href)}"${external ? ' target="_blank" rel="noopener"' : ''}>${h}</a>`;
    }
    return h;
  }).join('');
}

const plain = (rt) => (rt || []).map((r) => r.text).join('');

// The site's blocks (see Site.js: to_site_block) -> HTML. Every block keeps its id, for links to it
// and for the editor.
function renderBlocks(blocks) {
  let html = '';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'ul' || b.type === 'ol') {
      let items = '';
      for (; i < blocks.length && blocks[i].type === b.type; i++) items += renderBlock(blocks[i]);
      i--;
      html += `<${b.type}>${items}</${b.type}>`;
    } else {
      html += renderBlock(b);
    }
  }
  return html;
}

const HEADING = { h1: 'h2', h2: 'h3', h3: 'h4' };

function renderBlock(b) {
  const at = `id="${b.id}" data-id="${b.id}" data-type="${b.type}"${b.color && COLOURS.test(b.color) ? ` class="nc-${b.color} block-colour"` : ''}`;
  const kids = b.children?.length ? renderBlocks(b.children) : '';
  const text = rich(b.rt);
  switch (b.type) {
    case 'p': return `<p ${at}>${text}</p>${kids ? `<div class="indent">${kids}</div>` : ''}`;
    case 'h1': case 'h2': case 'h3':
      if (b.toggle) return toggle(b, at, `<span class="toggle-title t-${HEADING[b.type]}">${text}</span>`, kids);
      return `<${HEADING[b.type]} ${at}>${text}</${HEADING[b.type]}>`;
    case 'toggle': return toggle(b, at, `<span class="toggle-title">${text}</span>`, kids);
    case 'ul': case 'ol': return `<li ${at}><span class="li-text">${text}</span>${kids}</li>`;
    case 'todo': return `<div class="todo" ${at}><input type="checkbox" disabled${b.checked ? ' checked' : ''}><span class="li-text">${text}</span></div>${kids}`;
    case 'quote': return `<blockquote ${at}><p class="q-text">${text}</p>${kids}</blockquote>`;
    case 'callout': return `<aside class="callout" ${at}><span class="callout-icon" aria-hidden="true">${esc(b.icon || '💡')}</span><div><p class="q-text">${text}</p>${kids}</div></aside>`;
    case 'code': return `<pre ${at}><code>${esc(plain(b.rt))}</code></pre>`;
    case 'hr': return `<hr ${at}>`;
    case 'columns': return `<div class="columns" ${at}>${kids}</div>`;
    case 'column': return `<section class="column" ${at}>${kids}</section>`;
    case 'group': return kids;
    case 'table': {
      const rows = (b.rows || []).map((r, i) => {
        const tag = b.header && i === 0 ? 'th' : 'td';
        return `<tr data-row="${r.id}">${r.cells.map((c) => `<${tag}>${rich(c)}</${tag}>`).join('')}</tr>`;
      });
      const head = b.header && rows.length ? `<thead>${rows.shift()}</thead>` : '';
      return `<div class="table-wrap" ${at}><table>${head}<tbody>${rows.join('')}</tbody></table></div>`;
    }
    case 'image': return `<figure ${at}><img src="${esc(b.url)}" alt="${esc(plain(b.caption))}" loading="lazy">${b.caption?.length ? `<figcaption>${rich(b.caption)}</figcaption>` : ''}</figure>`;
    case 'bookmark': return `<p class="bookmark" ${at}><a href="${esc(b.url)}" target="_blank" rel="noopener">${b.caption?.length ? rich(b.caption) : esc(b.url)}</a></p>`;
    case 'page': {
      const page = Object.values(bundle.pages).find((p) => p.id === b.page);
      if (!page) return b.title ? `<p class="page-link" ${at}>${esc(b.title)}</p>` : '';
      return `<p class="page-link" ${at}><a href="${esc(pageHref(page.slug))}">${page.icon ? `<span aria-hidden="true">${esc(page.icon)}</span> ` : ''}${esc(page.title)}</a></p>`;
    }
    case 'view': return `<span class="anchor" id="v-${b.view}"></span><div class="view view-${b.view}" ${at} data-view="${b.view}"></div>`;
    default: return '';
  }
}

function toggle(b, at, summary, kids) {
  return `<details class="toggle" ${at}><summary>${summary}</summary><div class="toggle-body">${kids}</div></details>`;
}

// ---------- people ----------

function initials(name) {
  const words = String(name).replace(/\(.*?\)/g, '').trim().split(/\s+/);
  return [words[0], words.length > 1 && words[words.length - 1]].filter(Boolean).map((w) => Array.from(w)[0]).join('').toUpperCase();
}

// People's photos: the bot keeps them (api_site_photos), fetched again only when their version changes; until then
// (a removed photo stays gone) people show with their initials. 'none' or none at all: no photo.
const PHOTOS = 'gatsby-rotas-photos';
let photos = {};
let photosAsking = null;

// true when newer photos arrived (or, when the bot could not be asked, the ones from before)
function loadPhotos() {
  const version = bundle?.photos_version || '';
  const cached = store.get(PHOTOS);
  if (cached && cached.version === version) { photos = cached.photos || {}; return Promise.resolve(false); }
  photos = {};
  if (!version) return Promise.resolve(false);
  return (photosAsking ||= (async () => {
    const s = session();
    try {
      const got = await api('api_site_photos', s.key, s.token);
      if (got) { photos = got.photos || {}; store.set(PHOTOS, got); return true; }
    } catch { photos = cached?.photos || {}; return !!cached; }
    return false;
  })().finally(() => { photosAsking = null; }));
}

function photoOf(p) {
  const own = photos[p.id];
  if (own === 'none') return null;
  return own ? { src: own, alt: [] } : null;
}

// A person's photo in a round frame; without one (or when it fails to load), their initials.
function avatar(p, size = '') {
  const ph = photoOf(p);
  if (ph) return `<span class="avatar ${size}"><img src="${esc(ph.src)}" data-alt="${esc(ph.alt.join(' '))}" data-initials="${esc(initials(p.name))}" alt="" loading="lazy" decoding="async"></span>`;
  return `<span class="avatar avatar-mono ${size}" aria-hidden="true">${esc(initials(p.name))}</span>`;
}

document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.parentElement?.classList.contains('avatar')) return;
  const next = (img.dataset.alt || '').split(' ').filter(Boolean);
  if (next.length) { img.dataset.alt = next.slice(1).join(' '); img.src = next[0]; return; }
  const box = img.parentElement;
  box.classList.add('avatar-mono');
  box.textContent = img.dataset.initials || '';
}, true);

function personLinks(ids, d, faces = false) {
  return ids.map((id) => {
    const p = d.peopleById.get(id);
    if (!p) return '<span class="muted">someone</span>';
    return faces && photoOf(p) ? `<a class="face-link" href="${personHref(id)}">${avatar(p, 'avatar-xs')}${esc(p.name)}</a>`
      : `<a href="${personHref(id)}">${esc(p.name)}</a>`;
  }).join(', ');
}

// ---------- slots ----------

function badge(type) {
  const t = TYPES[type] || { cls: 'other', label: type };
  return `<span class="badge t-${t.cls}">${TYPE_EMOJI[type] ? `<span class="emoji" aria-hidden="true">${TYPE_EMOJI[type]}</span>` : ''}${esc(t.label)}</span>`;
}

function slotTitle(s) {
  if (s.cleanTitle) return esc(s.cleanTitle);
  if (s.type === 'Coffee Cleaning') return 'Coffee machine cleaning';
  if (s.type === 'Just Tea') return 'Tea, no talk';
  if (s.type === 'Leaving Tea') return 'Leaving tea';
  return s.startDate < Date.now() ? '<span class="tba">No title recorded</span>' : '<span class="tba">Title to be announced</span>';
}

function slotPeople(s, d) {
  const parts = [];
  if (s.type === 'Coffee Cleaning') {
    if (s.tea.length) parts.push(`<span class="role">On duty</span> ${personLinks(s.tea, d, true)}`);
    if (s.water_filter) parts.push('<span class="chip chip-water">Water filter week</span>');
    return parts.map((p) => `<span class="who">${p}</span>`).join('');
  }
  const leaving = s.type === 'Leaving Tea';   // a leaving tea's "presenter" / guest is the person leaving
  if (s.guest) parts.push(`<span class="role">${leaving ? 'Leaving' : 'Guest'}</span> ${esc(s.guest)}`);
  if (s.presenter.length) parts.push(`<span class="role">${leaving ? 'Leaving' : s.type === 'MLJC' || s.type === 'TNJC' ? 'Presenter' : 'Speaker'}</span> ${personLinks(s.presenter, d, true)}`);
  if (s.tea.length) parts.push(`<span class="role">${TYPE_EMOJI.Tea} Tea</span> ${personLinks(s.tea, d, true)}`);
  else if (leaving) parts.push(`<span class="role">${TYPE_EMOJI.Tea} Tea</span> everyone brings something`);
  return parts.map((p) => `<span class="who">${p}</span>`).join('');
}

const yearTag = (d) => { const y = otherYear(d); return y ? ` <span class="when-year">${y}</span>` : ''; };

function slotWhen(s) {
  if (s.allDay) {
    const endDate = s.end && s.end !== s.start ? new Date(s.end.slice(0, 10) + 'T00:00:00') : null;
    const sameMonth = endDate && endDate.getMonth() === s.startDate.getMonth();
    const range = !endDate ? F.date.format(s.startDate)
      : sameMonth ? `${s.startDate.getDate()}–${F.date.format(endDate)}` : `${F.date.format(s.startDate)} – ${F.date.format(endDate)}`;
    return `<span class="when-day">Week${yearTag(s.startDate)}</span><span class="when-date">${range}</span>`;
  }
  return `<span class="when-day">${F.day.format(s.startDate)}${yearTag(s.startDate)}</span><span class="when-date">${F.date.format(s.startDate)}</span><span class="when-time">${F.time.format(s.startDate)}</span>`;
}

const hooks = {}; // filled by edit.js for tsars

// ---------- talk slides ----------

const SLIDE_TYPES = new Set(['Research Talk', 'Tea Talk', 'MLJC', 'TNJC', 'External Seminar']);

function slidesChip(f, label = 'Slides') {
  return `<button type="button" class="chip chip-slides" data-slides="${esc(f.id)}" data-name="${esc(f.name)}" title="Open ${esc(f.name)} (${esc(window.GatsbySlides ? GatsbySlides.size(f.size) : '')})"><span aria-hidden="true">📄</span>${esc(label)}</button>`;
}

// who may add a talk's slides here (as the bot checks: Slides.js slides_may): its speakers ('mine'), the tsars of its
// rota ('tsar'), and anyone for a talk with nobody from the rotas presenting ('host')
function mayAddSlides(s) {
  if (!SLIDE_TYPES.has(s.type) || s.cancelled || s.tentative || !isMember() || s.startDate.getTime() > Date.now() + 864e5) return '';
  const me = session()?.person;
  if (me && s.presenter.includes(me)) return 'mine';
  if (bundle?.me?.slots?.includes(s.type)) return 'tsar';
  return s.presenter.length ? '' : 'host';
}

// full: the slot's own page (replace and remove there; elsewhere only the speaker sees "Add slides")
function slidesLine(s, d, full) {
  const files = d.slidesBySlot.get(s.id) || [];
  const may = mayAddSlides(s);
  const parts = files.map((f) => slidesChip(f, files.length > 1 ? f.name.replace(/^\d{4}-\d{2}-\d{2}_?/, '').replace(/\.pdf$/i, '').replace(/_/g, ' ') || 'Slides' : 'Slides'));
  if (may && (full || may === 'mine')) {
    parts.push(`<button type="button" class="link-button slides-add" data-add-slides="${s.id}">${files.length ? 'Replace slides' : 'Add slides (PDF)'}</button>`);
    if (files.length && full) parts.push(`<button type="button" class="link-button slides-add" data-remove-slides="${s.id}">Remove slides</button>`);
  }
  return parts.length ? `<div class="slot-files">${parts.join('')}<span class="slides-status" role="status"></span></div>` : '';
}

function sessionKeys() {
  const s = session();
  return { key: s?.key || '', token: s?.token || '' };
}

// an old talk's description, when its Details are opened
const descriptions = new Map();
document.addEventListener('toggle', async (e) => {
  const det = e.target;
  if (!det.matches?.('details[data-lazy-desc]') || !det.open || det.dataset.loaded) return;
  det.dataset.loaded = '1';
  const id = det.dataset.lazyDesc, p = det.querySelector('p');
  try {
    if (!descriptions.has(id)) { const k = sessionKeys(); descriptions.set(id, (await api('api_site_slot', k.key, k.token, id))?.description || ''); }
    p.className = '';
    p.innerHTML = linkify(descriptions.get(id)) || '<span class="muted">No details recorded.</span>';
  } catch (err) { p.textContent = err.message; delete det.dataset.loaded; }
}, true);

document.addEventListener('click', (e) => {
  const open = e.target.closest('[data-slides]');
  if (open) {
    e.preventDefault();
    window.GatsbySlides?.open({ exec: CONFIG.api, ...sessionKeys(), id: open.dataset.slides, name: open.dataset.name }).catch(() => {});
    return;
  }
  const add = e.target.closest('[data-add-slides]');
  if (add) return pickSlides(add);
  const remove = e.target.closest('[data-remove-slides]');
  if (remove) return removeSlides(remove);
});

function slidesStatus(button, text, error = false) {
  const out = button.parentElement.querySelector('.slides-status');
  if (!out) return;
  out.textContent = text;
  out.classList.toggle('error', error);
}

function pickSlides(button) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/pdf,.pdf';
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    button.disabled = true;
    try {
      const res = await GatsbySlides.upload({ exec: CONFIG.api, token: sessionKeys().token, slot: button.dataset.addSlides, file,
        progress: (f) => slidesStatus(button, `Uploading… ${Math.round(100 * f)}% of ${GatsbySlides.size(file.size)}`) });
      slidesStatus(button, res?.message || 'Saved.');
      await ask();
      await redraw();
    } catch (err) {
      button.disabled = false;
      slidesStatus(button, err instanceof TypeError ? 'Could not reach the tea bot. Please try again.' : err.message, true);
    }
  });
  input.click();
}

async function removeSlides(button) {
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Really remove the slides?';
    setTimeout(() => { delete button.dataset.sure; button.textContent = 'Remove slides'; }, 4000);
    return;
  }
  button.disabled = true;
  try {
    slidesStatus(button, await api('api_slides_remove', sessionKeys().token, button.dataset.removeSlides));
    await ask();
    await redraw();
  } catch (err) {
    button.disabled = false;
    slidesStatus(button, err.message, true);
  }
}

function slotItem(s, d, nextId, full = false) {
  const isNext = s.id === nextId;
  const today = dayKey(s.startDate) === todayKey();
  const me = session()?.person;
  const mine = me && (s.presenter.includes(me) || s.tea.includes(me));
  return `<li class="slot t-${TYPES[s.type].cls}${isNext ? ' is-next' : ''}${today ? ' is-today' : ''}" data-slot="${s.id}">
    <time class="slot-when" datetime="${esc(s.start)}">${slotWhen(s)}</time>
    <div class="slot-main">
      <div class="slot-head">${badge(s.type)}${s.csnjc ? `<span class="badge t-csnjc"><span class="emoji" aria-hidden="true">${TYPE_EMOJI.CSNJC}</span>CSNJC</span>` : ''}${s.tentative ? '<span class="chip chip-tentative">Tentative</span>' : ''}${mine ? '<span class="chip chip-you">You</span>' : ''}${isNext ? '<span class="green-light" title="Next up"></span><span class="next-label">Next up</span>' : ''}${hooks.slotButton ? hooks.slotButton(s) : ''}</div>
      <div class="slot-title">${slotTitle(s)}</div>
      <div class="slot-people">${slotPeople(s, d)}</div>
      ${slidesLine(s, d, full)}
      ${s.description ? `<details class="slot-desc"><summary>Details</summary><p>${linkify(s.description)}</p></details>`
        : s.d ? `<details class="slot-desc" data-lazy-desc="${s.id}"><summary>Details</summary><p class="muted">Getting the details…</p></details>` : ''}
    </div>
  </li>`;
}

function nextTalk(d) {
  const now = Date.now();
  return d.slots.find((s) => TYPES[s.type].talk && !s.allDay && !s.cancelled && s.startDate.getTime() + 30 * 60e3 > now);
}

function matches(s, q, d) {
  if (!q) return true;
  const names = [...s.presenter, ...s.tea].map((id) => d.peopleById.get(id)?.name || '');
  return [s.title, s.type, s.guest, s.description, ...names].join(' ').toLowerCase().includes(q);
}

// ---------- views ----------

const VIEWS = {
  'next-up': nextUpView,
  schedule: scheduleView,
  people: peopleView,
  'rota-rules': rotaRulesView,
  slot: slotView,
};

// "Next up": the next talk, and under it a timeline of the talks around now: the last few (with their slides) on the
// left, today, then the next one and those after it. Scrolls sideways; opens at today.
function nextUpView(el, d) {
  const next = nextTalk(d);
  const now = Date.now();
  const thisWeek = mondayOf(todayKey());
  const coffee = d.slots.find((s) => s.type === 'Coffee Cleaning' && mondayOf(s.start.slice(0, 10)) === thisWeek);
  const talks = d.slots.filter((s) => TYPES[s.type].talk && !s.allDay && !s.cancelled);
  const past = talks.filter((s) => s !== next && s.startDate.getTime() + 30 * 60e3 <= now).slice(-12);
  const soon = talks.filter((s) => s !== next && s.startDate.getTime() > now && !(next && s.startDate < next.startDate)).slice(0, 8);
  const you = yourDuties(d, now);
  if (!next && !past.length) { el.innerHTML = you ? `<div class="next-up no-next">${you}</div>` : ''; return; }
  let hero = '';
  if (next) {
    // Without a title yet, the speaker is the headline.
    const speaker = next.guest ? esc(next.guest) : personLinks(next.presenter, d);
    const headline = next.cleanTitle || !speaker ? slotTitle(next) : speaker;
    const subline = next.cleanTitle || !speaker ? slotPeople(next, d)
      : `<span class="tba">Title to be announced</span>${next.tea.length ? `<span class="who"><span class="role">Tea</span> ${personLinks(next.tea, d, true)}</span>` : ''}`;
    const portraits = next.guest ? '' : next.presenter.map((id) => d.peopleById.get(id)).filter((p) => p && photoOf(p))
      .map((p) => `<a href="${personHref(p.id)}" aria-hidden="true" tabindex="-1">${avatar(p, 'avatar-lg')}</a>`).join('');
    hero = `<div class="next-main">
        ${portraits ? `<div class="next-faces">${portraits}</div>` : ''}
        <p class="eyebrow"><span class="green-light"></span>Next up</p>
        <p class="next-when">${F.full.format(next.startDate)}, ${F.time.format(next.startDate)}</p>
        <p class="next-title">${headline}</p>
        <p class="next-meta">${badge(next.type)}${next.csnjc ? `<span class="badge t-csnjc"><span class="emoji" aria-hidden="true">${TYPE_EMOJI.CSNJC}</span>CSNJC</span>` : ''}${next.tentative ? '<span class="chip chip-tentative">Tentative</span>' : ''}</p>
        <p class="slot-people">${subline}</p>
        ${coffee ? `<p class="coffee-line"><span class="role">Coffee this week</span> ${personLinks(coffee.tea, d, true) || '—'}</p>` : ''}
      </div>`;
  }
  const item = (s, when) => {
    const files = d.slidesBySlot.get(s.id) || [];
    const who = s.guest ? esc(s.guest) : s.presenter.map((id) => esc(d.peopleById.get(id)?.name || '')).filter(Boolean).join(', ');
    const mine = when === 'past' && mayAddSlides(s) === 'mine' && !files.length;
    return `<li class="tl-item is-${when} t-${TYPES[s.type].cls}${files.length ? ' has-slides' : ''}">
      <span class="tl-dot" aria-hidden="true"></span>
      <a class="tl-link" href="${slotHref(s.id)}">
        <span class="tl-date">${F.day.format(s.startDate)} ${F.date.format(s.startDate)}${otherYear(s.startDate) ? ' ' + otherYear(s.startDate) : ''}</span>
        <span class="tl-kind"><span class="emoji" aria-hidden="true">${TYPE_EMOJI[s.csnjc ? 'CSNJC' : s.type] || ''}</span>${esc(TYPES[s.type].label)}</span>
        <span class="tl-who">${who || '&nbsp;'}</span>
        <span class="tl-title">${s.cleanTitle ? esc(s.cleanTitle) : `<span class="tba">${when === 'past' ? 'No title recorded' : 'Title to be announced'}</span>`}</span>
      </a>
      ${files.length ? `<div class="tl-files">${files.map((f) => slidesChip(f)).join('')}</div>`
        : mine ? `<div class="tl-files"><button type="button" class="link-button slides-add" data-add-slides="${s.id}">Add your slides</button><span class="slides-status" role="status"></span></div>` : ''}
    </li>`;
  };
  const track = [
    ...past.map((s) => item(s, 'past')),
    '<li class="tl-now" aria-label="Today"><span>Today</span></li>',
    ...(next ? [item(next, 'next')] : []),
    ...soon.map((s) => item(s, 'future')),
  ].join('');
  const withSlides = past.filter((s) => d.slidesBySlot.has(s.id)).length;
  el.innerHTML = `
    <div class="next-up${next ? '' : ' no-next'}">
      ${hero}
      ${you}
      <section class="timeline" aria-label="Talks before and after today">
        <div class="tl-head"><p class="eyebrow">Talks${withSlides ? ` · <span class="tl-count">📄 ${withSlides} with slides</span>` : ''}</p>
          <a class="tl-all" href="${href({ tab: 'past' }, 'v-schedule')}">All past talks and slides</a></div>
        <ol class="tl-track">${track}</ol>
      </section>
    </div>`;
  // open with today a quarter of the way across: a little of the past on its left, what comes next on its right
  requestAnimationFrame(() => {
    const t = $('.tl-track', el), mark = $('.tl-now', el);
    if (!t || !mark) return;
    // the track snaps to its talks as it scrolls: today gets a snap point of its own exactly there
    const quarter = t.clientWidth / 4 - mark.offsetWidth / 2;
    mark.style.scrollMarginLeft = `${Math.max(0, quarter - (parseFloat(getComputedStyle(t).scrollPaddingLeft) || 0))}px`;
    t.scrollLeft = Math.max(0, mark.offsetLeft - quarter);
  });
}

// For a signed-in member: their next few duties (each links to its slot), and the way to their tea page, where
// they swap, hand on, add titles and slides. '' for everyone else.
function yourDuties(d, now) {
  const me = isMember() && session()?.person;
  if (!me) return '';
  const today = todayKey();
  const mine = d.slots.filter((s) => (s.allDay ? (s.end || s.start).slice(0, 10) >= today : s.startDate.getTime() + 60 * 60e3 > now)
    && ((s.presenter.includes(me) && !s.cancelled) || s.tea.includes(me))).slice(0, 3);
  const what = (s) => {
    const cls = `t-${s.csnjc && s.type === 'TNJC' ? 'csnjc' : TYPES[s.type].cls}`;
    if (s.type === 'Coffee Cleaning') return `<span class="badge ${cls}"><span class="emoji" aria-hidden="true">${TYPE_EMOJI['Coffee Cleaning']}</span>Coffee week</span>`;
    if (s.presenter.includes(me)) return badge(s.type);
    if (s.type === 'Just Tea') return `<span class="badge ${cls}"><span class="emoji" aria-hidden="true">${TYPE_EMOJI['Just Tea']}</span>Tea</span>`;
    return `<span class="badge ${cls}"><span class="emoji" aria-hidden="true">${TYPE_EMOJI.Tea}</span>Tea at the ${esc(/^[A-Z]+$/.test(TYPES[s.type].label) ? TYPES[s.type].label : TYPES[s.type].label.toLowerCase())}</span>`;
  };
  const when = (s) => s.allDay ? `${F.date.format(s.startDate)}${s.end && s.end !== s.start ? `–${F.date.format(new Date(s.end.slice(0, 10) + 'T00:00:00'))}` : ''}`
    : `${F.day.format(s.startDate)} ${F.date.format(s.startDate)}${otherYear(s.startDate) ? ' ' + otherYear(s.startDate) : ''}, ${F.time.format(s.startDate)}`;
  const list = mine.map((s) => `<li><a href="${slotHref(s.id)}">${what(s)}<span class="you-when">${when(s)}</span>${s.tentative ? '<span class="chip chip-tentative">Tentative</span>' : ''}</a></li>`).join('');
  return `<section class="you" aria-label="Your duties">
      <p class="eyebrow">You</p>
      ${mine.length ? `<ul class="you-list">${list}</ul>` : '<p class="you-none">Nothing on your list at the moment.</p>'}
      <a class="you-manage" href="${esc(CONFIG.teaPage)}">${mine.length ? 'Swap, hand on, add a title or slides' : 'Away dates, slides and more'}: your tea page <span aria-hidden="true">→</span></a>
    </section>`;
}

const SCHEDULE_TABS = [
  { id: 'upcoming', label: 'Upcoming', filter: () => true },
  { id: 'past', label: 'Past talks', past: true },
  { id: 'calendar', label: 'Calendar', calendar: true },
  { id: 'talks', label: 'Research & Tea Talks', filter: (s) => UNIT_WIDE.includes(s.type) },
  { id: 'mljc', label: 'MLJC', filter: (s) => s.type === 'MLJC' },
  { id: 'tnjc', label: 'TNJC & CSNJC', filter: (s) => s.type === 'TNJC' },
  { id: 'coffee', label: 'Coffee', filter: (s) => s.type === 'Coffee Cleaning' },
];

function tabsHtml(tabs, active, name) {
  return `<div class="tabs" role="tablist" aria-label="${name}">${tabs.map((t) =>
    `<button type="button" role="tab" data-tab="${t.id}" aria-selected="${t.id === active}">${esc(t.label)}</button>`).join('')}</div>`;
}

function scheduleView(el) {
  const state = { tab: SCHEDULE_TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'upcoming', q: (params.get('q') || '').trim().toLowerCase(),
    kind: 'all', past: false, slidesOnly: false, month: todayKey().slice(0, 7) };
  el.innerHTML = `
    <div class="view-bar">${tabsHtml(SCHEDULE_TABS, state.tab, 'Schedule views')}
      <div class="view-tools">${hooks.scheduleBar ? hooks.scheduleBar() : ''}
        <label class="search"><span class="sr">Find</span><input type="search" placeholder="Find a name or title" autocomplete="off"></label></div>
    </div>
    <div class="view-body" aria-live="polite"></div>`;
  const body = $('.view-body', el);
  const draw = () => {
    const d = loadData();
    el.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === state.tab));
    const tab = SCHEDULE_TABS.find((t) => t.id === state.tab);
    body.innerHTML = tab.calendar ? calendarHtml(d, state) : tab.past ? pastTalksHtml(d, state) : listHtml(d, state, tab.filter);
    if (tab.past && !olderTalks) loadOlder().then(() => { if (state.tab === 'past') draw(); }).catch((err) => console.error(err));
  };
  // a year opened by hand: drawn then, and kept open
  body.addEventListener('toggle', (e) => {
    const det = e.target.closest?.('details.past-year');
    if (!det || e.target !== det) return;
    const y = det.dataset.year;
    if (det.open) {
      state.openYears?.add(y);
      const box = $('.past-year-body', det);
      if (!box.innerHTML) box.innerHTML = yearHtml(loadData(), state.byYear.get(y) || []);
    } else state.openYears?.delete(y);
  }, true);
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { state.tab = t.dataset.tab; state.past = false; draw(); return; }
    if (e.target.closest('[data-past]')) { state.past = !state.past; draw(); return; }
    if (e.target.closest('[data-slides-only]')) { state.slidesOnly = !state.slidesOnly; draw(); return; }
    const kind = e.target.closest('[data-kind]');
    if (kind) { state.kind = kind.dataset.kind; draw(); return; }
    const jump = e.target.closest('[data-year-jump]');
    if (jump) {
      e.preventDefault();
      const det = $(`#past-${jump.dataset.yearJump}`, el);
      if (det) { det.open = true; det.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      return;
    }
    const all = e.target.closest('[data-download-all]');
    if (all && !all.disabled) {
      all.disabled = true;
      GatsbySlides.downloadAll({ exec: CONFIG.api, ...sessionKeys(), files: state.download, name: `Gatsby talk slides ${todayKey()}.zip`, progress: (t) => slidesStatus(all, t) })
        .catch((err) => slidesStatus(all, err.message, true)).finally(() => { all.disabled = false; });
      return;
    }
    const nav = e.target.closest('[data-month]');
    if (nav) {
      const v = nav.dataset.month;
      if (v === 'today') state.month = todayKey().slice(0, 7);
      else {
        const [y, m] = state.month.split('-').map(Number);
        state.month = new Date(Date.UTC(y, m - 1 + Number(v), 1)).toISOString().slice(0, 7);
      }
      draw();
    }
  });
  $('input', el).value = params.get('q') || '';
  $('input', el).addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); draw(); });
  el.redraw = draw;
  draw();
}

function listHtml(d, state, filter) {
  const today = todayKey();
  const rows = d.slots.filter((s) => filter(s) && matches(s, state.q, d));
  const future = rows.filter((s) => (s.end && s.allDay ? s.end.slice(0, 10) : s.start.slice(0, 10)) >= today);
  const past = rows.filter((s) => !future.includes(s)).reverse();
  const next = nextTalk(d)?.id;
  const groups = new Map();
  for (const s of future) {
    const wk = mondayOf(s.start.slice(0, 10));
    if (!groups.has(wk)) groups.set(wk, []);
    groups.get(wk).push(s);
  }
  const thisWeek = mondayOf(today);
  let html = '';
  for (const [wk, slots] of groups) {
    const label = wk === thisWeek ? 'This week' : `Week of ${F.full.format(keyDate(wk)).replace(/^\w+ /, '')}`;
    html += `<section class="week"><h3 class="week-label">${label}</h3><ol class="slots">${slots.map((s) => slotItem(s, d, next)).join('')}</ol></section>`;
  }
  if (!future.length) html += `<p class="empty">${state.q ? 'Nothing upcoming matches.' : 'Nothing scheduled yet. Slots appear here once the organisers run the scheduler.'}</p>`;
  if (past.length) {
    html += `<button type="button" class="link-button" data-past aria-expanded="${state.past}">${state.past ? 'Hide' : 'Show'} past slots (${past.length})</button>`;
    if (state.past) html += `<ol class="slots slots-past">${past.map((s) => slotItem(s, d)).join('')}</ol>`;
  }
  return html;
}

// Past talks: every talk since 2004 (the site's data and, once fetched, the older ones), newest first, a section per
// year (opened on demand), months inside; kinds, search, "only with slides", and a zip of the slides listed.
const PAST_KINDS = [
  { id: 'all', label: 'All' },
  { id: 'research', label: 'Research talks', types: ['Research Talk'] },
  { id: 'tea', label: 'Tea talks', types: ['Tea Talk'] },
  { id: 'jc', label: 'Journal clubs', types: ['MLJC', 'TNJC'] },
  { id: 'external', label: 'External seminars', types: ['External Seminar'] },
  { id: 'leaving', label: 'Leaving teas', types: ['Leaving Tea'] },
];

function pastTalks(d, state) {
  const now = Date.now();
  const kind = PAST_KINDS.find((k) => k.id === state.kind) || PAST_KINDS[0];
  const all = [...d.older, ...d.slots.filter((s) => TYPES[s.type].talk && !s.allDay && !s.cancelled && s.startDate.getTime() + 30 * 60e3 <= now)];
  // a search finds the talk's title, kind, speakers or guest (not the tea people)
  const hit = (s) => !state.q || [s.title, TYPES[s.type].label, s.guest, s.description, ...s.presenter.map((id) => d.peopleById.get(id)?.name || '')].join(' ').toLowerCase().includes(state.q);
  const talks = all.filter((s) => (!kind.types || kind.types.includes(s.type)) && hit(s) && (!state.slidesOnly || d.slidesBySlot.has(s.id))).reverse();
  const loose = d.slidesArchive.filter((f) => (!kind.types || kind.types.includes(f.type)) && (!state.q || [f.who, f.type, f.name].join(' ').toLowerCase().includes(state.q)));
  return { all, talks, loose, filtered: kind.id !== 'all' || !!state.q || state.slidesOnly };
}

function yearHtml(d, list) {
  let html = '', month = '';
  for (const s of list) {
    const m = F.month.format(s.startDate);
    if (m !== month) { html += `${month ? '</ol>' : ''}<h4 class="week-label">${esc(m.replace(/ \d{4}$/, ''))}</h4><ol class="slots slots-past">`; month = m; }
    html += slotItem(s, d);
  }
  return html + (month ? '</ol>' : '');
}

function pastTalksHtml(d, state) {
  const { all, talks, loose, filtered } = pastTalks(d, state);
  state.download = [...talks.flatMap((s) => d.slidesBySlot.get(s.id) || []), ...loose];
  state.byYear = new Map();
  for (const s of talks) {
    const y = String(s.startDate.getFullYear());
    if (!state.byYear.has(y)) state.byYear.set(y, []);
    state.byYear.get(y).push(s);
  }
  const years = [...state.byYear.keys()];
  // opened: the years opened by hand, else the latest; everything when a search or filter leaves few
  if (!state.openYears) state.openYears = new Set(years.slice(0, 1));
  const openAll = filtered && talks.length <= 300;
  const bytes = state.download.reduce((n, f) => n + (f.size || 0), 0);
  const withSlides = all.filter((s) => d.slidesBySlot.has(s.id)).length + d.slidesArchive.length;
  const first = all.length ? all[0].startDate.getFullYear() : '';
  let html = `<div class="past-bar">${PAST_KINDS.map((k) => `<button type="button" class="chip chip-toggle" data-kind="${k.id}" aria-pressed="${(state.kind || 'all') === k.id}">${esc(k.label)}</button>`).join('')}
      <button type="button" class="chip chip-toggle" data-slides-only aria-pressed="${state.slidesOnly}">📄 Only with slides</button></div>
    <div class="past-bar"><span class="muted">${talks.length} talk${talks.length === 1 ? '' : 's'}${filtered ? ' found' : ''}${first ? ` since ${first}` : ''}${olderTalks ? '' : ' (getting the years before…)'} · ${withSlides} with slides.
      Speakers add theirs (<strong>PDF only</strong>, any file name: the bot renames them) on their tea page, or by replying to the bot's email after the talk.</span>
      ${state.download.length ? `<button type="button" class="chip chip-toggle" data-download-all>⬇ Download ${filtered ? 'these' : 'all'}: ${state.download.length} PDF${state.download.length === 1 ? '' : 's'}, ${GatsbySlides.size(bytes)} (zip)</button><span class="slides-status" role="status"></span>` : ''}</div>`;
  if (years.length > 1) html += `<nav class="year-jump" aria-label="Years">${years.map((y) => `<a href="#past-${y}" data-year-jump="${y}">${y}</a>`).join('')}</nav>`;
  for (const y of years) {
    const list = state.byYear.get(y), open = openAll || state.openYears.has(y);
    const n = list.filter((s) => d.slidesBySlot.has(s.id)).length;
    html += `<details class="past-year" id="past-${y}" data-year="${y}"${open ? ' open' : ''}><summary><span class="past-year-label">${y}</span>
      <span class="muted">${list.length} talk${list.length === 1 ? '' : 's'}${n ? ` · 📄 ${n}` : ''}</span></summary><div class="past-year-body">${open ? yearHtml(d, list) : ''}</div></details>`;
  }
  if (!talks.length) html += `<p class="empty">${filtered ? 'No past talk matches.' : olderTalks ? 'No past talks yet.' : 'Getting the past talks…'}</p>`;
  if (loose.length) {
    html += `<h3 class="week-label">Slides without a talk in the rota data</h3><ol class="slots slots-past">${loose.map((f) => `<li class="slot t-${(TYPES[f.type] || { cls: 'other' }).cls}">
      <time class="slot-when" datetime="${esc(f.date)}"><span class="when-day">${esc(f.date.slice(0, 4))}</span><span class="when-date">${F.date.format(keyDate(f.date))}</span></time>
      <div class="slot-main"><div class="slot-head">${badge(f.type)}</div><div class="slot-title">${esc(f.who) || '<span class="tba">Speaker not recorded</span>'}</div>
      <div class="slot-files">${slidesChip(f)}</div></div></li>`).join('')}</ol>`;
  }
  return html;
}

function calendarHtml(d, state) {
  const [y, m] = state.month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const start = new Date(first);
  start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
  const byDay = new Map();
  for (const s of d.slots) {
    if (!matches(s, state.q, d) || s.allDay) continue; // weekly coffee duty is in the Coffee tab
    const k = s.start.slice(0, 10);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(s);
  }
  const today = todayKey();
  const next = nextTalk(d)?.id;
  let cells = '';
  const day = new Date(start);
  do {
    for (let i = 0; i < 7; i++) {
      const k = day.toISOString().slice(0, 10);
      const slots = byDay.get(k) || [];
      const out = day.getUTCMonth() !== m - 1;
      cells += `<div class="cal-day${out ? ' is-out' : ''}${k === today ? ' is-today' : ''}${i > 4 ? ' is-weekend' : ''}${slots.length ? '' : ' is-empty'}">
        <span class="cal-num">${day.getUTCDate()}<span class="cal-wd"> ${F.day.format(keyDate(k))}</span></span>
        ${slots.map((s) => `<div class="cal-slot t-${TYPES[s.type].cls}${s.id === next ? ' is-next' : ''}" title="${esc(`${TYPES[s.type].label} · ${s.cleanTitle || 'title to be announced'}`)}">
          <span class="cal-time">${F.time.format(s.startDate)}</span> ${badge(s.type)}
          <span class="cal-title">${slotTitle(s)}</span>
          <span class="cal-who">${s.guest ? esc(s.guest) : personLinks(s.presenter, d)}${s.tea.length ? ` <span class="cal-tea">· tea ${personLinks(s.tea, d)}</span>` : ''}</span>
        </div>`).join('')}
      </div>`;
      day.setUTCDate(day.getUTCDate() + 1);
    }
  } while (day.getUTCMonth() === m - 1);
  return `<div class="cal-bar"><button type="button" data-month="-1" aria-label="Previous month">‹</button>
      <h3 class="cal-month">${F.month.format(new Date(Date.UTC(y, m - 1, 15)))}</h3>
      <button type="button" data-month="1" aria-label="Next month">›</button>
      <button type="button" class="link-button" data-month="today">Today</button></div>
    <div class="cal-head" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w, i) => `<span${i > 4 ? ' class="is-weekend"' : ''}>${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells}</div>`;
}

const PEOPLE_TABS = [
  { id: 'all', label: 'Everyone', filter: () => true },
  { id: 'MLJC', label: 'MLJC', filter: (p) => p.rotas.includes('MLJC') },
  { id: 'TNJC', label: 'TNJC', filter: (p) => p.rotas.includes('TNJC') },
  { id: 'CSNJC', label: 'CSNJC', filter: (p) => p.rotas.includes('CSNJC') },
  { id: 'Coffee', label: 'Coffee', filter: (p) => p.rotas.includes('Coffee') },
];
const EXCLUDED = { research: 'no research talks', tea_talk: 'no tea talks', tea: 'no tea' };
// "Included only for JCs / coffee" already says it; everyone else gets one chip per exemption.
const WEEKDAY_NAMES = { Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays' };
function exemptChips(p) {
  const days = (p.unavailable || []).length ? `<span class="chip">not on ${p.unavailable.map((d) => WEEKDAY_NAMES[d]).join(', ')}</span>` : '';
  if (p.excluded.length === 3) return /^Included only/.test(p.position || '') ? '' : '<span class="chip">no unit-wide duties</span>';
  return p.excluded.map((x) => `<span class="chip">${EXCLUDED[x]}</span>`).join('') + days;
}

function personCard(p) {
  return `<li class="person-card${p.active ? '' : ' is-inactive'}" data-person-card="${p.id}">
    ${avatar(p)}
    <span class="person-text">
      <a class="person-name" href="${personHref(p.id)}">${esc(p.name)}</a>
      <span class="person-pos">${esc(p.position || '')}${p.active ? '' : ' · not on the rotas'}</span>
      <span class="person-rotas">${p.rotas.map((r) => `<span class="badge t-${r.toLowerCase()}">${ROTA_EMOJI[r] ? `<span class="emoji" aria-hidden="true">${ROTA_EMOJI[r]}</span>` : ''}${r}</span>`).join('')}${exemptChips(p)}</span>
    </span>
    ${hooks.personButton ? hooks.personButton(p) : ''}
  </li>`;
}

function peopleView(el) {
  const state = { tab: 'all', q: '' };
  el.innerHTML = `
    <div class="view-bar">${tabsHtml(PEOPLE_TABS, state.tab, 'People views')}
      <div class="view-tools">${hooks.peopleBar ? hooks.peopleBar() : ''}
        <label class="search"><span class="sr">Find</span><input type="search" placeholder="Find someone" autocomplete="off"></label></div>
    </div>
    <div class="view-body"></div>`;
  const body = $('.view-body', el);
  const draw = () => {
    const d = loadData();
    // Inactive people only turn up when searched for, so tsars can bring someone back.
    const list = d.people.filter((p) => (p.active || (state.q && can.any())) && PEOPLE_TABS.find((t) => t.id === state.tab).filter(p)
      && (!state.q || p.name.toLowerCase().includes(state.q)))
      .sort((a, b) => (b.active - a.active) || (a.joined || '').localeCompare(b.joined || '') || a.name.localeCompare(b.name));
    el.querySelectorAll('[role=tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === state.tab));
    body.innerHTML = `<p class="count">${list.length} ${list.length === 1 ? 'person' : 'people'}</p>
      <ul class="people">${list.map(personCard).join('')}</ul>`;
  };
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) { state.tab = t.dataset.tab; draw(); }
  });
  $('input', el).addEventListener('input', (e) => { state.q = e.target.value.trim().toLowerCase(); draw(); });
  el.redraw = draw;
  draw();
}

function rotaRulesView(el) {
  const draw = () => {
    const d = loadData();
    const cell = (r, k) => {
      if (hooks.ruleCell) return hooks.ruleCell(r, k);
      const v = r[k] || '';
      const cls = /exempt/.test(v) ? 'rule-exempt' : /request|depends/.test(v) ? 'rule-ask' : 'rule-days';
      return `<span class="rule ${cls}">${esc(v)}</span>`;
    };
    el.innerHTML = `<div class="table-wrap"><table class="rules">
      <thead><tr><th>Position</th><th>Research talk</th><th>Tea talk</th><th>Tea</th></tr></thead>
      <tbody>${d.rota_rules.map((r) => `<tr data-rule="${r.id}"><th scope="row">${esc(r.position)}</th><td>${cell(r, 'research')}</td><td>${cell(r, 'tea_talk')}</td><td>${cell(r, 'tea')}</td></tr>`).join('')}</tbody>
    </table></div>`;
  };
  el.redraw = draw;
  draw();
}

// plain text from a text field: line breaks kept, addresses made into links
const linkify = (text) => esc(text).replace(/https?:\/\/[^\s<]+[^\s<.,;:)]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, '<br>');

function redrawViews() {
  data = null;
  document.querySelectorAll('[data-view]').forEach((v) => v.redraw?.());
}

// ---------- pages ----------

// top right: you. For members their photo and "My tea page" (where they swap, hand on, add titles and slides, set
// away dates); for someone on the access list without a tea page, just their name.
function renderAccount() {
  const el = $('#account');
  const s = session();
  const p = s?.person && bundle && (loadData().peopleById.get(s.person) || (!isMember() && { id: s.person, name: s.name || '' }));
  el.hidden = !p;
  if (!p) return;
  if (isMember()) el.href = CONFIG.teaPage; else el.removeAttribute('href');
  // a tsar's badge (the tea page's) on their portrait, top left
  const b = bundle.me?.badge;
  el.title = `Signed in as ${p.name}${b ? ` (${b.label})` : ''}${isMember() ? ': your tea page' : ''}`;
  const face = b ? `<span class="account-face">${avatar(p, 'avatar-xs')}<img class="account-royal" src="${esc(b.src)}" alt="${esc(b.label)}"></span>` : avatar(p, 'avatar-xs');
  el.innerHTML = `${face}<span class="account-name">${isMember() ? 'My tea page' : esc(p.name)}</span>`;
}

function renderNav(active) {
  $('#nav').innerHTML = NAV.map((n) =>
    `<li><a href="${pageHref(n.slug)}"${n.slug === active ? ' aria-current="page"' : ''}>${n.label}</a></li>`).join('');
}

async function renderPage(slug) {
  const main = $('#main');
  await loadBundle();
  const page = bundle.pages[slug] || (slug === 'home' && { id: '', slug, title: 'Gatsby Rotas', error: 'The pages could not be loaded.' });
  if (!page) return notFound();
  document.title = slug === 'home' ? 'Gatsby Rotas' : `${page.title || slug} · Gatsby Rotas`;
  main.className = `page page-${slug}`;
  // a page the bot cannot read: say so, and on the home page still show the rota views
  let blocks = page.error ? [] : page.blocks;
  if (page.error) {
    if (slug !== 'home') {
      main.innerHTML = `<article class="prose"><p class="empty">${esc(page.error)}</p></article>`;
      footerMeta();
      return;
    }
    blocks = [{ id: 'page-error', type: 'p', rt: [{ text: page.error, color: 'gray' }] }];
  }
  if (slug === 'home') {
    // "Next up" is the site's own; it goes above the first heading.
    const at = Math.max(0, blocks.findIndex((b) => /^h[123]$/.test(b.type)));
    blocks = [...blocks.slice(0, at), { id: 'next-up', type: 'view', view: 'next-up' }, ...blocks.slice(at)];
    // should a page edit ever drop a view, the site's own still appear
    const has = (v) => JSON.stringify(blocks).includes(`"view":"${v}"`);
    for (const [v, title] of [['rota-rules', 'You are added to the rota when'], ['schedule', 'Schedule'], ['people', 'People']]) {
      if (!has(v)) blocks.push({ id: v, type: 'h1', rt: [{ text: title }] }, { id: `${v}-view`, type: 'view', view: v });
    }
  }
  const head = slug === 'home' ? '' : `<header class="page-head"><p class="crumbs"><a href="${pageHref('home')}">Rotas</a></p>
    <h1 data-page-title>${page.icon ? `<span class="page-icon" aria-hidden="true">${esc(page.icon)}</span>` : ''}<span class="page-title">${esc(page.title || '')}</span></h1></header>`;
  main.innerHTML = `${head}<div class="page-tools">${hooks.pageTools ? hooks.pageTools(page) : ''}</div><article class="prose" data-page="${slug}">${renderBlocks(blocks)}</article>`;
  mountViews(main);
  footerMeta();
  openHash();
}

function mountViews(root) {
  const d = loadData();
  for (const v of root.querySelectorAll('[data-view]')) (VIEWS[v.dataset.view] || (() => {}))(v, d);
}

async function renderPerson(id) {
  const main = $('#main');
  main.className = 'page page-person';
  await loadBundle();
  const d = loadData();
  const p = d.peopleById.get(id);
  if (!p) return notFound();
  document.title = `${p.name} · Gatsby Rotas`;
  const mine = d.slots.filter((s) => s.presenter.includes(id) || s.tea.includes(id));
  const today = todayKey();
  const upcoming = mine.filter((s) => s.start.slice(0, 10) >= today);
  const pastAll = [...d.older.filter((s) => s.presenter.includes(id) || s.tea.includes(id)), ...mine.filter((s) => s.start.slice(0, 10) < today)];
  const past = pastAll.slice().reverse().slice(0, 12);
  const talksGiven = pastAll.filter((s) => s.presenter.includes(id) && TYPES[s.type].talk && !s.cancelled).length;
  if (!olderTalks) loadOlder().then(() => { if (params.get('person') === id) redraw(); }).catch(() => {});
  const facts = [
    p.position && `<div><dt>Position</dt><dd>${esc(p.position)}</dd></div>`,
    p.joined && `<div><dt>Joined</dt><dd>${esc(fmt({ month: 'long', year: 'numeric' }).format(new Date(p.joined + 'T12:00:00Z')))}</dd></div>`,
    `<div><dt>Rotas</dt><dd>${p.rotas.length ? p.rotas.map((r) => `<span class="badge t-${r.toLowerCase()}">${ROTA_EMOJI[r] ? `<span class="emoji" aria-hidden="true">${ROTA_EMOJI[r]}</span>` : ''}${r}</span>`).join('') : '<span class="muted">Unit-wide talks and tea only</span>'}</dd></div>`,
    p.excluded.length && `<div><dt>Exempt from</dt><dd>${p.excluded.map((x) => `<span class="chip">${EXCLUDED[x].replace(/^no /, '')}</span>`).join('')}</dd></div>`,
    (p.unavailable || []).length && `<div><dt>Never available on</dt><dd>${p.unavailable.map((d) => `<span class="chip">${WEEKDAY_NAMES[d]}</span>`).join('')}</dd></div>`,
    !p.active && '<div><dt>Status</dt><dd>No longer on the rotas</dd></div>',
  ].filter(Boolean).join('');
  const s = session();
  const teaLink = CONFIG.teaPage;
  main.innerHTML = `<header class="page-head person-head">${avatar(p, 'avatar-xl')}
      <div><p class="crumbs"><a href="${pageHref('home')}">Rotas</a> › <a href="${pageHref('home', 'v-people')}">People</a></p>
      <h1>${esc(p.name)}</h1></div>${hooks.personButton || hooks.debugButton ? `<div class="person-tools">${hooks.personButton ? hooks.personButton(p, true) : ''}${hooks.debugButton ? hooks.debugButton(p) : ''}</div>` : ''}</header>
    <article class="prose person-page">
      <dl class="facts">${facts}</dl>
      <h2>Upcoming</h2>
      ${upcoming.length ? `<ol class="slots">${upcoming.map((x) => slotItem(x, d, nextTalk(d)?.id)).join('')}</ol>` : '<p class="empty">Nothing scheduled.</p>'}
      ${isMember() ? `<p class="hint">Away, or need to swap? Use <a href="${esc(teaLink)}">${s?.person === id ? 'your' : 'the'} tea page</a>.</p>` : ''}
      ${past.length ? `<h2>Recently</h2><ol class="slots slots-past">${past.map((x) => slotItem(x, d)).join('')}</ol>` : ''}
      ${talksGiven ? `<p class="hint"><a href="${href({ tab: 'past', q: p.name }, 'v-schedule')}">All ${talksGiven} talk${talksGiven === 1 ? '' : 's'} by ${esc(p.name.split(' ')[0])}${olderTalks ? '' : ' so far'} in Past talks</a></p>` : ''}
    </article>`;
  footerMeta();
}

// One slot, the address the bot's emails link to (?slot=<id>): as on the schedule, its details open; tsars edit
// it here too (edit.js redraws the view).
async function renderSlot(id) {
  const main = $('#main');
  main.className = 'page page-slot';
  await loadBundle();
  const find = () => loadData().slots.find((x) => x.id === id) || loadData().older.find((x) => x.id === id);
  let s = find();
  if (!s && !olderTalks) { await waitFor(loadOlder(), 'Getting the past talks…', 6000); s = find(); }
  if (!s) return notFound();
  document.title = `${TYPES[s.type].label}, ${F.date.format(s.startDate)} · Gatsby Rotas`;
  main.innerHTML = `<header class="page-head"><p class="crumbs"><a href="${pageHref('home')}">Rotas</a> › <a href="${pageHref('home', 'v-schedule')}">Schedule</a></p>
      <h1>${esc(TYPES[s.type].label)}, ${esc(s.allDay ? `week of ${F.date.format(s.startDate)}` : F.full.format(s.startDate))}</h1></header>
    <article class="prose">
      <div class="view view-slot" data-view="slot" data-slot-id="${esc(id)}"></div>
      ${isMember() ? `<p class="hint">Away, or need to swap? Use <a href="${esc(CONFIG.teaPage)}">your tea page</a>.</p>` : ''}
    </article>`;
  mountViews(main);
  footerMeta();
}

function slotView(el, d) {
  const draw = () => {
    const dd = d || loadData();
    d = null;
    const s = dd.slots.find((x) => x.id === el.dataset.slotId) || dd.older.find((x) => x.id === el.dataset.slotId);
    el.innerHTML = s ? `<ol class="slots">${slotItem(s, dd, nextTalk(dd)?.id, true)}</ol>` : '<p class="empty">This slot has been removed.</p>';
    $('.slot-desc', el)?.setAttribute('open', '');
  };
  el.redraw = draw;
  draw();
}

function notFound() {
  const main = $('#main');
  main.className = 'page page-missing';
  main.innerHTML = `<article class="prose"><h1>Not found</h1><p>This page does not exist. Back to <a href="${pageHref('home')}">the rotas</a>.</p></article>`;
  document.title = 'Not found · Gatsby Rotas';
}

function footerMeta() {
  const el = $('#footer-meta');
  const s = session();
  const teaLink = CONFIG.teaPage;
  const who = !s ? '' : s.person && s.name ? (isMember() ? `Signed in as <a href="${personHref(s.person)}">${esc(s.name)}</a>` : `Signed in as ${esc(s.name)}`) : 'Signed in on this browser';
  el.innerHTML = [
    bundleAt && `Checked ${F.stamp.format(new Date(bundleAt))}`,
    (!s || isMember()) && `<a href="${esc(teaLink)}">Tea page</a>`,
    who, s && '<button type="button" class="link-button" data-sign-out>Sign out</button>',
    `<button type="button" class="link-button" data-report>Report an issue${bundle?.contact?.name ? ` (tea tsar ${esc(bundle.contact.name)})` : ''}</button>`,
    `<a href="${esc(PRIVACY_URL)}">Privacy</a>`,
    `<a href="${esc(REPO_URL)}" target="_blank" rel="noopener">GitHub</a>`,
  ].filter(Boolean).join('<span class="sep" aria-hidden="true">·</span>');
}

// "Report an issue": an email to the tea tsar (once signed in), or an issue on GitHub (public), with a link to
// the page it is about
const REPO_URL = 'https://github.com/GatsbyUnit/gatsby-teabot';
const ISSUES_URL = REPO_URL + '/issues/new';
const PRIVACY_URL = '../privacy.html';
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-report]')) return;
  const c = bundle?.contact;
  const keep = new URLSearchParams([...params].filter(([k]) => ['p', 'person', 'slot'].includes(k))).toString();
  const page = location.origin + location.pathname + (keep ? '?' + keep : '');
  const ask = '(What happened, and what did you expect?)';
  const first = c?.name ? c.name.split(' ')[0] : '';
  const mail = c && `mailto:${c.email}?subject=${encodeURIComponent('Gatsby Rotas: a problem')}&body=${encodeURIComponent(`Hi ${first || 'there'},\n\n${ask}\n\nPage: ${page}\n`)}`;
  const issue = `${ISSUES_URL}?body=${encodeURIComponent(`${ask}\n\nPage: ${page}\n`)}`;
  $('.report-dialog')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<dialog class="report-dialog" aria-labelledby="report-title">
    <h2 id="report-title">Report an issue</h2>
    <p>Something wrong or confusing on the rotas, the tea page or in the tea bot's emails? ${c ? `Tell the tea tsar${c.name ? `, ${esc(c.name)},` : ''} by email, or open` : 'Open'} an issue on GitHub (public, needs a GitHub account)${c ? '' : ', or tell the tea tsar on Slack'}.</p>
    <div class="actions">${c ? `<a class="edit-button primary" href="${esc(mail)}" data-report-done>Email ${esc(first || 'the tea tsar')}</a>` : ''}
      <a class="edit-button${c ? '' : ' primary'}" href="${esc(issue)}" target="_blank" rel="noopener" data-report-done>Open a GitHub issue</a>
      <button type="button" class="edit-button" data-report-done>Cancel</button></div>
  </dialog>`);
  const dlg = $('.report-dialog');
  dlg.addEventListener('click', (ev) => { if (ev.target === dlg || ev.target.closest('[data-report-done]')) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-sign-out]')) return;
  forget();
  location.href = href();
});

function signInPage({ notice = '' } = {}) {
  window.GatsbyTelemetry?.signedIn('no');
  window.GatsbyTelemetry?.view('signin');
  document.body.classList.add('signed-out');
  document.title = 'Sign in · Gatsby Rotas';
  $('#nav').innerHTML = '<li><span class="nav-title">Gatsby Rotas</span></li>';
  footerMeta();
  const main = $('#main');
  main.className = 'page page-signin';
  main.innerHTML = `<section class="signin">
      <h1>Sign in</h1>
      <p class="lead">The talk, tea and coffee rotas of the Gatsby Unit, for its members and the colleagues they have
        invited. Pick your name and we will email you a link.</p>
      <div class="signin-body">
        ${notice ? `<p class="notice">${esc(notice)}</p>` : ''}
        <form novalidate>
          <label for="person">Your name</label>
          <select id="person" name="person" required disabled><option value="">Loading names…</option></select>
          <button class="button" type="submit" disabled>Email me a sign-in link</button>
          <p class="error" role="alert" hidden></p>
        </form>
      </div>
      <p class="fine">The link goes to the address the tea bot writes to and works for an hour. Once you have opened
        it, this browser remembers you for six months.</p>
    </section>`;
  const form = $('form', main);
  const select = form.person;
  const button = $('button', form);
  const error = $('.error', main);
  const fail = (message) => { error.textContent = message; error.hidden = false; };
  api('api_site_people').then((people) => {
    select.innerHTML = '<option value="">Pick your name…</option>' +
      people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    select.disabled = button.disabled = false;
    if (matchMedia('(hover: hover)').matches) select.focus();
  }).catch((err) => fail(`The list of names could not be loaded (${err.message}). Please try again in a minute.`));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    if (!select.value) { fail('Please pick your name.'); return select.focus(); }
    const name = select.selectedOptions[0].textContent;
    button.disabled = true;
    button.textContent = 'Sending…';
    try {
      const message = await api('api_site_request_link', select.value);
      $('.signin-body', main).innerHTML = `<p class="notice" role="status"><strong>${esc(name)}</strong>: ${esc(message)}</p>
        <button type="button" class="link-button" data-again>Not you? Pick another name</button>`;
      $('[data-again]', main).addEventListener('click', () => signInPage());
    } catch (err) {
      fail(err.message);
      button.disabled = false;
      button.textContent = 'Email me a sign-in link';
    }
  });
}

function openHash() {
  const raw = decodeURIComponent(location.hash.slice(1));
  const id = raw.replace(/-/g, '');
  if (!id) return;
  const el = document.getElementById(raw) || document.getElementById(id);   // a view ("v-schedule") or a block
  if (!el) return;
  for (let d = el; d; d = d.parentElement?.closest('details')) if (d.tagName === 'DETAILS') d.open = true;
  el.scrollIntoView({ block: 'start' });
}

window.addEventListener('hashchange', openHash);

// Signs in from whatever this visit brought: returns a notice for the sign-in page, or ''.
async function signInFromLink() {
  const code = params.get('signin');
  const token = params.get('t');
  const key = params.get('k');
  if (code || token || key) {
    // keep codes, tokens and keys out of the address bar, history and bookmarks
    const rest = new URLSearchParams(params);
    ['signin', 't', 'k'].forEach((k) => rest.delete(k));
    history.replaceState(null, '', (rest.toString() ? '?' + rest : location.pathname) + location.hash);
  }
  const remembered = store.raw(TEA_PAGE_MEMORY);
  const via = code ? ['api_site_sign_in', code] : token ? ['api_site_sign_in_token', token]
    : !session() && /^[0-9a-f]{40}$/.test(remembered) ? ['api_site_sign_in_token', remembered] : null;
  if (key && !via) {
    if (session()?.key !== key) remember({ ...(session() || {}), key });
    return '';
  }
  if (!via) return '';
  try {
    const who = await waitFor(timed(...via), 'Signing you in…', usual(via[0]));
    if (who) { remember(who); return ''; }
    if (via[1] === remembered) return '';
    return code ? 'That sign-in link has expired. Links work for an hour; ask for a new one below.' : 'That link is not valid any more. Ask for a new one below.';
  } catch (err) {
    return err.message;
  }
}

// edit.js: tsars edit the site; everyone signed in by name can change their own photo
let editor = null;
function loadEditor() {
  return (editor ||= loadScript(`edit.js?v=${document.querySelector('script[src^="app.js"]')?.src.split('v=')[1] || ''}`));
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('The editor could not be loaded.'));
    document.head.append(s);
  });
}

async function route() {
  const person = params.get('person');
  const slug = params.get('p') || 'home';
  const slot = params.get('slot');
  const tel = window.GatsbyTelemetry;
  tel?.signedIn(!session() ? 'no' : isMember() ? 'member' : 'reader');
  tel?.view(person ? 'person' : slot ? 'slot' : /^[a-z0-9-]+$/.test(slug) ? slug : 'other');
  if (person) await renderPerson(person.replace(/-/g, ''));
  else if (slot) await renderSlot(slot.replace(/-/g, ''));
  else if (!/^[a-z0-9-]+$/.test(slug)) notFound();
  else await renderPage(slug);
}

// the tea page's browser-tab icon (FAVICON_URL), remembered so it shows at once next time; only in the tab
function showIcon(url) {
  if (url) $('#favicon').href = url;
}
showIcon(store.raw('gatsby-rotas-icon'));
api('api_page_icon').then((url) => {
  if (url && url !== store.raw('gatsby-rotas-icon')) { try { localStorage.setItem('gatsby-rotas-icon', url); } catch { /* fine */ } showIcon(url); }
}).catch(() => {});

(async function main() {
  store.drop(CACHE);
  const notice = await signInFromLink();
  if (notice || !session()) return signInPage({ notice });
  document.body.classList.remove('signed-out');
  footerMeta();
  await show();
})();

// for edit.js
window.Rotas = {
  CONFIG, TYPES, api, session, hooks, esc, rich, plain, renderBlocks, loadData, keep, redrawViews, route,
  setPhoto: (id, uri, version) => { photos = { ...photos, [id]: uri || 'none' }; if (bundle) bundle.photos_version = version; store.set(PHOTOS, { version, photos }); renderAccount(); },
  bundle: () => bundle, mountViews, footerMeta, avatar, personHref, pageHref, slotHref, initials,
};
