// Server side of the Gatsby Rotas site (site/rotas/ on GitHub Pages): the members' pages (guides, toolbox) and
// the rota views, with editing for the tsars.
//
// The pages: one row per page in the "Gatsby Rotas pages" sheet in the bot's Drive (made on first use; its
// version history is the pages' history). They were imported once from the old Notion site. The rota data
// (schedule, people, rota rules) comes from the bot's "Gatsby Rotas data" sheet (Store.js), and edits to it are
// written there.
//
// Signing in: the visitor picks their name and gets a link by email (?signin=<code>, valid for an hour).
// Opening it hands the browser the unit key (PAGE_KEY) and the person's tea-page token, which it keeps for
// six months. The tea page's remembered personal code signs people in as well (same address). The key
// opens the pages; the token says who is asking, which decides what they may edit. People on the site access
// list who are not on the rotas (Access.js) sign in the same way, with their own code and without the key.

const SITE = {
  slugs: ['home', 'tea-system', 'tnjc', 'mljc', 'coffee', 'away-dates', 'talk-title', 'change-presenter'],
  views: ['schedule', 'people', 'rota-rules'],
  history_days: 400,
  rule_order: ['Faculty', 'Postdoc', 'PhD student', 'PhD student: joint', 'Staff', 'CRS', 'Visitor'],
  link_ttl: 3600,
  data_ttl: 3900,  // seconds: just past the hourly sync, which rebuilds it (site_refresh)
  cell: 45000  // a sheet cell holds 50,000 characters; longer pages continue in the next cells
};

// what the pages are made of (see renderBlock in site/rotas/app.js)
const SITE_BLOCK_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'toggle', 'quote', 'callout', 'code', 'hr', 'columns',
  'column', 'table', 'image', 'bookmark', 'page', 'view', 'group'];
const SITE_TEXT_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'toggle', 'quote', 'callout', 'code'];
const SITE_NEW_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'toggle', 'quote'];
const SITE_CONTAINERS = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'todo', 'toggle', 'quote', 'callout', 'columns', 'column', 'group'];

function site_url(settings){
  return page_url(settings).replace(/\/?$/, '/') + 'rotas/';
}

// ---- signing in ----

// everyone who can be sent a link: active members with a registered address, and the others on the site access list
function api_site_people(){
  var constants = get_global_constants();
  var people = load_people(constants);
  var members = identity_rows(constants).rows
    .filter(function(r){ return r.id && r.email && people[r.id] && people[r.id].active; })
    .map(function(r){ return {id: r.id, name: people[r.id].name || r.name}; });
  var others = access_entries().filter(function(e){ return !e.person; }).map(function(e){ return {id: e.id, name: e.name}; });
  return members.concat(others).sort(function(a, b){ return a.name.localeCompare(b.name); });
}

function api_site_request_link(person_id){
  var code = new_token();
  var id = normalise_id(String(person_id || '').trim());
  var entry = access_entries().filter(function(e){ return e.id === id && !e.person; })[0];
  var blocks = function(){ return site_link_blocks(site_url(get_settings()) + '?signin=' + code); };
  var sent = entry ? send_access_link(entry, 'Your sign-in link for the Gatsby Rotas', blocks)
                   : send_personal_link(id, 'Your sign-in link for the Gatsby Rotas', blocks);
  CacheService.getScriptCache().put('signin:' + code, (entry ? 'access:' : '') + id, SITE.link_ttl);
  return sent;
}

function site_link_blocks(url){
  return [
    'You asked to sign in to the Gatsby Rotas: the talk, tea and coffee rotas and the guides to them.',
    {link: 'Open the Gatsby Rotas', url: url},
    'Or copy this address into your browser: ' + url,
    'The link works for one hour. Once you have opened it, that browser remembers you for six months. If you did not ask for it, you can ignore this email.'
  ];
}

// the code from the emailed link -> {key, token, person, name}; null once it has expired
function api_site_sign_in(code){
  if (!/^[0-9a-f]{40}$/.test(String(code || ''))) return null;
  var id = CacheService.getScriptCache().get('signin:' + code);
  if (!id) return null;
  if (id.indexOf('access:') === 0) return access_session(access_entry(id.slice(7)));
  var constants = get_global_constants();
  var find = function(){ return identity_rows(constants).rows.filter(function(r){ return r.id === id; })[0]; };
  var row = find();
  if (row && !row.token){ ensure_tokens(constants); row = find(); }
  return site_session(row, constants);
}

// signs in with the tea page's personal code, which the browser may remember from there
function api_site_sign_in_token(token){
  var constants = get_global_constants();
  var row = identity_for_token(String(token || ''), constants);
  return row ? site_session(row, constants) : access_session(access_for_token(token));
}

function site_session(row, constants){
  if (!row || !row.token) return null;
  var person = load_people(constants)[row.id];
  if (!person || !person.active) return null;
  return {key: get_settings().PAGE_KEY || '', token: row.token, person: row.id, name: person.name};
}

// Who is asking: a member (their tea-page token; identity row) or someone on the site access list who is not on
// the rotas (their own code; access entry). known: either, when the caller has already looked it up.
function site_caller(token, constants, known){
  if (known && known.role) return {id: known.id, email: known.email, member: false};
  var me = known || (token ? identity_for_token(String(token), constants) : null);
  if (me) return {id: me.id, email: me.email, member: true};
  var entry = token ? access_for_token(token) : null;
  return entry ? {id: entry.id, email: entry.email, member: false} : null;
}

// What the holder of this token may change on the site. Tsars are the tea tsar (admin_email, everything)
// and the rota organisers (the pages, their rota's slots and membership). Unit admins (site access list) change
// every rota's slots and people and the access list, but not the pages or the rota rules; the tsars keep the
// access list too, but only the tea tsar and the unit admins make (or unmake) unit admins (grant_admin). Readers
// change nothing. debug: may open anyone's tea page in the read-only debug view (the tea tsar's address and the bot's
// own account; WebApp.js).
function site_rights(token, constants, known){
  var me = site_caller(token, constants, known);
  var r = {person: me ? me.id : '', member: !!(me && me.member), pages: false, rules: false, people: [], slots: [],
           add_people: false, tea_tsar: false, unit_admin: false, access: false, grant_admin: false, debug: false, royal: ''};
  if (!me) return r;
  var email = String(me.email || '').toLowerCase();
  // a constants cell may hold several addresses, comma-separated
  var listed = function(key){ return !!email && split_list(constants[key] || '').some(function(e){ return e.toLowerCase() === email; }); };
  var is = function(key){ return me.member && listed(key); };
  r.unit_admin = access_roles(me.id, email).indexOf('Unit admin') >= 0;
  r.debug = listed('admin_email') || (!!email && email === bot_email());
  if (is('admin_email')){
    return Object.assign(r, {pages: true, rules: true, people: ['all'], slots: ALL_TYPES.slice(), add_people: true, tea_tsar: true, access: true, grant_admin: true, royal: 'tsar'});
  }
  if (is('tnjc_admin_email')){ r.slots.push('TNJC'); r.people.push('TNJC', 'CSNJC'); }
  if (is('mljc_admin_email')){ r.slots.push('MLJC'); r.people.push('MLJC'); }
  if (is('coffee_admin_email')){ r.slots.push('Coffee Cleaning'); r.people.push('Coffee'); }
  r.royal = r.slots[0] || ''; // which badge (Badges.js): the first rota they organise
  r.pages = r.slots.length > 0;
  r.access = r.pages;
  if (r.unit_admin) Object.assign(r, {people: ['all'], slots: ALL_TYPES.slice(), add_people: true, access: true, grant_admin: true});
  return r;
}

// ---- what the site shows ----

// {pages, data, me, photos_version}; null without the unit key or a valid token
function api_site_bundle(key, token){
  var constants = get_global_constants();
  var me = site_visitor(key, token, constants);
  if (!me) return null;
  return {
    generated: new Date().toISOString(),
    pages: site_pages(),
    data: site_data(constants),
    me: me.identity || me.entry ? with_badge(site_rights(token, constants, me.identity || me.entry)) : null,
    photos_version: site_photos_version(),
    slides: slides_visible_to(me) ? slides_for_site() : [],
    contact: tea_tsar_contact(constants)
  };
}

// Whom people tell about a problem ("Report an issue" on the site and the tea page): the tea tsar, by name, with the
// first address of the tea tsar cell in the constants sheet; null when nobody is set.
function tea_tsar_contact(constants){
  var email = split_list(constants['admin_email'] || '')[0] || '';
  if (!email) return null;
  var row = identity_rows(constants).rows.filter(function(r){ return r.email.toLowerCase() === email.toLowerCase(); })[0];
  return {name: row ? row.name : '', email: email};
}

// the tsars' badge goes on their own portrait at the top right of the site
function with_badge(rights){
  rights.badge = badge_of(rights.royal);
  return rights;
}

// who may look: a member's token, the code of someone on the site access list, or the unit key ({identity},
// {entry} or {key: true}); null for anyone else
function site_visitor(key, token, constants){
  var settings = get_settings();
  var identity = token ? identity_for_token(String(token), constants) : null;
  if (identity) return {identity: identity};
  var entry = token ? access_for_token(token) : null;
  if (entry) return {entry: entry};
  return settings.PAGE_KEY && String(key || '') === settings.PAGE_KEY ? {key: true} : null;
}

// CacheService keeps at most 100 KB per entry: bigger values go in numbered pieces, as ASCII (it counts bytes)
function cache_put_big(key, value, seconds){
  var s = JSON.stringify(value).replace(/[\u007f-￿]/g, function(c){ return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
  var parts = {}, n = 0;
  for (var i = 0; i < s.length; i += 90000) parts[key + ':' + n++] = s.slice(i, i + 90000);
  parts[key] = String(n);
  CacheService.getScriptCache().putAll(parts, seconds);
}

function cache_get_big(key){
  var cache = CacheService.getScriptCache();
  var n = Number(cache.get(key) || 0);
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push(key + ':' + i);
  var got = cache.getAll(keys);
  var s = '';
  for (var j = 0; j < n; j++){
    if (got[keys[j]] == null) return null;
    s += got[keys[j]];
  }
  return JSON.parse(s);
}

function site_forget(what){
  var cache = CacheService.getScriptCache();
  if (what === 'pages') cache.remove('site:pages');
  if (what === 'data'){ cache.remove('site:data'); cache.remove('site:talks'); cache.remove(PEOPLE_CACHE_KEY); }
}

// The rota data is kept for a little over an hour and rebuilt by the hourly sync, so visitors rarely wait for
// it to be read; every change the bot writes drops it (notion_request).
function site_refresh(constants){
  try { site_data(constants, true); } catch (err) { Logger.log('Could not refresh the site data: ' + err); }
  tick('site data');
  try { site_talks(constants, true); } catch (err) { Logger.log('Could not refresh the past talks: ' + err); }
  tick('past talks');
  try { site_photos_watch(); } catch (err) { Logger.log('Could not check the photos folder: ' + err); }
  tick('photos folder');
}

function site_stale(){
  try {
    var cache = CacheService.getScriptCache();
    cache.remove('site:data');
    cache.remove(PEOPLE_CACHE_KEY);   // the People table may have changed
  } catch (err) { /* both are checked again anyway */ }
}

// ---- the pages ----

const SITE_PAGES_HEADER = ['Page', 'Id', 'Title', 'Icon', 'Saved', 'Saved by', 'Content (JSON; edit on the site, not here)'];

function site_pages_sheet(){
  var id = PropertiesService.getScriptProperties().getProperty('SITE_PAGES_SHEET_ID');
  if (id) return SpreadsheetApp.openById(id).getSheets()[0];
  var ss = SpreadsheetApp.create('Gatsby Rotas pages');
  var sheet = ss.getSheets()[0].setName('Pages');
  sheet.appendRow(SITE_PAGES_HEADER);
  sheet.setFrozenRows(1);
  guard_sheet(sheet);
  set_setting('SITE_PAGES_SHEET_ID', ss.getId());
  return sheet;
}

// {slug: {id, slug, title, icon, saved, by, blocks}}, from the sheet: kept in the cache while it hasn't changed
// (SheetCache.js; without its version, for five minutes); fresh reads it now
function site_pages(fresh){
  if (fresh) sheet_forget('site:pages');
  return sheet_cached('site:pages', [bot_sheet_ids().pages], read_site_pages, 300);
}

function read_site_pages(){
  var sheet = site_pages_sheet();
  var last = sheet.getLastRow(), width = sheet.getLastColumn();
  var out = {};
  if (last > 1){
    sheet.getRange(2, 1, last - 1, width).getValues().forEach(function(r){
      if (!r[0]) return;
      var json = r.slice(6).join('');
      out[r[0]] = {id: String(r[1]), slug: String(r[0]), title: String(r[2]), icon: String(r[3]),
                   saved: r[4] instanceof Date ? r[4].toISOString() : String(r[4] || ''), by: String(r[5] || ''),
                   blocks: json ? JSON.parse(json) : []};
    });
  }
  return out;
}

function save_site_page(sheet, page, by){
  var json = JSON.stringify(page.blocks || []);
  var cells = [];
  for (var i = 0; i < json.length; i += SITE.cell) cells.push(json.slice(i, i + SITE.cell));
  var slugs = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map(function(r){ return r[0]; }) : [];
  var at = slugs.indexOf(page.slug);
  var row = at >= 0 ? at + 2 : sheet.getLastRow() + 1;
  var width = Math.max(sheet.getLastColumn(), 6 + cells.length);
  if (width > 6) sheet.getRange(row, 7, 1, width - 6).clearContent();
  // plain text, so Sheets never reads the JSON as a formula or a number
  sheet.getRange(row, 1, 1, 6 + cells.length).setNumberFormat('@')
    .setValues([[page.slug, page.id || '', page.title || '', page.icon || '', new Date().toISOString(), by].concat(cells)]);
}

// A tsar's edits to one page, applied in order:
//   {op: 'update', id, rt, checked?, color?}     new text for a block (and its colour)
//   {op: 'cells', id, cells: [rt, …]}            new text for a table row
//   {op: 'insert', tmp, parent, after, type, rt}   a new block under parent (the page or a block), right after
//                                                 `after`, or first when after is empty; parent and after may
//                                                 name an earlier insert's tmp
//   {op: 'delete', id}
//   {op: 'title', title}
// Returns the page as it is now.
function api_site_edit_page(token, slug, ops){
  var ed = site_editor(token, function(r){ return r.pages; });
  if (!Array.isArray(ops) || ops.length > 300) throw new Error('Too many changes at once: please save in smaller steps.');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var page = site_pages(true)[slug];
    if (!page) throw new Error('Unknown page.');
    apply_site_ops(page, ops, function(){ return Utilities.getUuid().replace(/-/g, ''); });
    save_site_page(site_pages_sheet(), page, site_name(ed));
    site_forget('pages');
  } finally {
    lock.releaseLock();
  }
  log_site_edit(ed, 'page ' + slug + ': ' + ops.length + ' change' + (ops.length === 1 ? '' : 's'));
  return site_pages()[slug];
}

function apply_site_ops(page, ops, new_id){
  var index = {};
  var walk = function(list){
    list.forEach(function(b){
      index[b.id] = {block: b, list: list};
      (b.rows || []).forEach(function(r){ index[r.id] = {block: r, list: b.rows, row: true}; });
      if (b.children) walk(b.children);
    });
  };
  walk(page.blocks);
  var made = {};
  var find = function(id){
    id = made[id] || String(id || '');
    if (!index[id]) throw new Error('That part of the page has changed or gone. Reload and try again.');
    return index[id];
  };
  var forget = function(b){ delete index[b.id]; (b.rows || []).forEach(forget); (b.children || []).forEach(forget); };
  // where new or moved blocks go: the page itself (its id or its slug, as the MCP tool says) or a block that holds others
  var under = function(parent){
    parent = made[parent] || String(parent || '');
    if (parent === page.id || (page.slug && parent === page.slug)) return {list: page.blocks, type: 'page'};
    var p = find(parent);
    if (p.row || SITE_CONTAINERS.indexOf(p.block.type) < 0) throw new Error('Blocks cannot go there.');
    return {list: p.block.children = p.block.children || [], type: p.block.type};
  };
  // the place in that list: after block `after`, or first
  var spot = function(list, after){
    if (!after) return 0;
    var at = list.indexOf(find(after).block) + 1;
    if (!at) throw new Error('That part of the page has changed. Reload and try again.');
    return at;
  };
  var within = function(b, list){ return b.children === list || (b.children || []).some(function(c){ return within(c, list); }); };
  ops.forEach(function(op){
    if (op.op === 'title'){
      var title = String(op.title || '').trim();
      if (!title) throw new Error('A page needs a title.');
      page.title = title.slice(0, 200);
    } else if (op.op === 'update'){
      var hit = find(op.id);
      if (hit.row || SITE_TEXT_TYPES.indexOf(hit.block.type) < 0) throw new Error('This part of the page cannot be edited here.');
      hit.block.rt = clean_site_rich(op.rt);
      if (hit.block.type === 'todo') hit.block.checked = !!op.checked;
      if ('color' in op){ if (site_color(op.color)) hit.block.color = site_color(op.color); else delete hit.block.color; }
    } else if (op.op === 'cells'){
      var row = find(op.id);
      if (!row.row) throw new Error('Not a table row.');
      row.block.cells = (op.cells || []).slice(0, 20).map(clean_site_rich);
    } else if (op.op === 'delete'){
      var gone = find(op.id);
      gone.list.splice(gone.list.indexOf(gone.block), 1);
      forget(gone.block);
    } else if (op.op === 'insert'){
      if (SITE_NEW_TYPES.indexOf(op.type) < 0) throw new Error('Unknown kind of block: ' + op.type);
      var into = under(op.parent);
      var block = {id: new_id(), type: op.type, rt: clean_site_rich(op.rt)};
      if (op.type === 'todo') block.checked = false;
      if (op.type === 'toggle') block.children = [];
      into.list.splice(spot(into.list, op.after), 0, block);
      index[block.id] = {block: block, list: into.list};
      made[op.tmp] = block.id;
    } else if (op.op === 'move'){
      // any block, views and columns included, to another place: under parent, after block `after` (or first)
      var mv = find(op.id);
      if (mv.row) throw new Error('Table rows stay in their table.');
      var to = under(op.parent);
      if (within(mv.block, to.list)) throw new Error('A block cannot go inside itself.');
      if ((mv.block.type === 'column') !== (to.type === 'columns')) throw new Error('Columns go side by side, only in a row of columns.');
      if (op.after && find(op.after).block === mv.block) throw new Error('A block cannot go after itself.');
      mv.list.splice(mv.list.indexOf(mv.block), 1);
      to.list.splice(spot(to.list, op.after), 0, mv.block);
      index[mv.block.id] = {block: mv.block, list: to.list};
    } else {
      throw new Error('Unknown change: ' + op.op);
    }
  });
  return page;
}

// Notion's colour names (its older "teal" is green)
function site_color(c){
  c = String(c || '').replace(/^teal/, 'green');
  return /^(gray|brown|orange|yellow|green|blue|purple|pink|red)(_background)?$/.test(c) ? c : '';
}

// rich text as the site writes it: [{text, b, i, s, u, code, color, href | page}], nothing else. Links to
// Notion pages ("/p/<id>?pvs=25") are kept as "/<id>", which the site turns into its own page or person links.
function clean_site_rich(rt){
  return (Array.isArray(rt) ? rt : []).slice(0, 300).map(function(r){
    r = r || {};
    var o = {text: String(r.text == null ? '' : r.text).slice(0, 5000)};
    ['b', 'i', 's', 'u', 'code'].forEach(function(k){ if (r[k]) o[k] = true; });
    if (site_color(r.color)) o.color = site_color(r.color);
    var href = String(r.href || '').replace(/^\/(?:p\/)?([0-9a-f]{32})(?:\?[^#]*)?(#[\w-]*)?$/, '/$1$2');
    if (r.page && /^[0-9a-f]{32}$/.test(r.page)) o.page = r.page;
    else if (href && /^(https?:\/\/|mailto:|\/[0-9a-f]{32}|#)/i.test(href)) o.href = href.slice(0, 2000);
    return o;
  }).filter(function(o){ return o.text; });
}

// a whole page, as imported: only the kinds of block the site knows, with only their own fields
function clean_site_blocks(blocks, depth){
  if ((depth || 0) > 12) throw new Error('Pages nest too deeply.');
  return (Array.isArray(blocks) ? blocks : []).filter(function(b){ return b && SITE_BLOCK_TYPES.indexOf(b.type) >= 0; }).map(function(b){
    var o = {id: /^[0-9a-z-]{1,40}$/i.test(String(b.id)) ? String(b.id) : Utilities.getUuid().replace(/-/g, ''), type: b.type};
    if (SITE_TEXT_TYPES.indexOf(b.type) >= 0) o.rt = clean_site_rich(b.rt);
    if (b.toggle) o.toggle = true;
    if (site_color(b.color)) o.color = site_color(b.color);
    if (b.type === 'todo') o.checked = !!b.checked;
    if (b.type === 'callout') o.icon = String(b.icon || '').slice(0, 8);
    if (b.type === 'table'){
      o.header = !!b.header;
      o.rows = (b.rows || []).slice(0, 200).map(function(r){ return {id: String(r.id), cells: (r.cells || []).slice(0, 20).map(clean_site_rich)}; });
    }
    if (b.type === 'image' || b.type === 'bookmark'){
      var url = String(b.url || '');
      if (!/^(https:\/\/|img\/[\w.-]+$)/.test(url)) return null;
      o.url = url;
      o.caption = clean_site_rich(b.caption);
    }
    if (b.type === 'page'){ o.page = /^[0-9a-f]{32}$/.test(b.page) ? b.page : ''; if (b.title) o.title = String(b.title).slice(0, 200); }
    if (b.type === 'view'){
      if (SITE.views.indexOf(b.view) < 0) return null;
      o.view = b.view;
    }
    if (b.children && SITE_CONTAINERS.indexOf(b.type) >= 0) o.children = clean_site_blocks(b.children, (depth || 0) + 1);
    return o;
  }).filter(Boolean);
}

// The pages, all at once: the one-off move from Notion (any tsar, while there are none yet), or a restore
// (tea tsar, replace = true). pages: {slug: {id, title, icon, blocks}}.
function api_site_import_pages(token, pages, replace){
  var ed = site_editor(token, function(r){ return r.pages; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = site_pages_sheet();
    var have = site_pages(true);
    if (Object.keys(have).length && !(replace && ed.rights.tea_tsar)) throw new Error('The pages are already here; only the tea tsar can replace them all.');
    var slugs = Object.keys(pages || {}).filter(function(s){ return SITE.slugs.indexOf(s) >= 0; });
    if (!slugs.length) throw new Error('No pages to import.');
    slugs.forEach(function(slug){
      var p = pages[slug];
      save_site_page(sheet, {slug: slug, id: String(p.id || ''), title: String(p.title || slug).slice(0, 200),
                             icon: String(p.icon || '').slice(0, 8), blocks: clean_site_blocks(p.blocks)}, site_name(ed));
    });
    site_forget('pages');
  } finally {
    lock.releaseLock();
  }
  log_site_edit(ed, 'imported ' + slugs.length + ' pages');
  return Object.keys(site_pages());
}

// ---- photos ----
// People's photos are files in the bot's Drive, folder "Gatsby Rotas photos" (Script Property
// SITE_PHOTOS_FOLDER_ID): "<Name> (<person id>).<ext>" at full size, and in its subfolder "small" the
// 160px square "<person id>.jpg" the site shows (made by the browser that uploads a photo). Tsars change anyone's,
// everyone their own, on the site; the folder follows. A person without a small copy has no photo on the site.
// The bundle only carries a version number; the browser fetches the photos when it changes and keeps them.

const SITE_PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/;
const SITE_PHOTOS_FOLDER = 'Gatsby Rotas photos';

// the folder (found by its name the first time: it was put into the bot's Drive by hand) and its "small" subfolder
function site_photos_folder(){
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SITE_PHOTOS_FOLDER_ID'), folder = null;
  if (id){ try { folder = DriveApp.getFolderById(id); } catch (e) { folder = null; } }
  if (!folder){
    var found = DriveApp.getRootFolder().getFoldersByName(SITE_PHOTOS_FOLDER);
    folder = found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(SITE_PHOTOS_FOLDER);
    set_setting('SITE_PHOTOS_FOLDER_ID', folder.getId());
  }
  return folder;
}

function site_photos_small(){
  var folder = site_photos_folder(), found = folder.getFoldersByName('small');
  return found.hasNext() ? found.next() : folder.createFolder('small');
}

// a folder's files, without those in the bin (Drive still lists them)
function site_photo_list(folder){
  var out = [], it = folder.getFiles();
  while (it.hasNext()){ var f = it.next(); if (!f.isTrashed()) out.push(f); }
  return out;
}

function site_photos_version(){
  return PropertiesService.getScriptProperties().getProperty('SITE_PHOTOS_VERSION') || '';
}

// A new version of the photos. With a patch ({person id: small copy, '' = none}, a change made on the site) the cached
// photos are brought up to date in place; otherwise they are read again, which takes about a minute.
function site_photos_changed(patch){
  var before = site_photos_version(), version = String(Date.now());
  PropertiesService.getScriptProperties().setProperty('SITE_PHOTOS_VERSION', version);
  var cached = null;
  try { cached = patch ? cache_get_big('site:photos') : null; } catch (err) { cached = null; }
  if (cached && cached.version === before && cached.photos){
    Object.keys(patch).forEach(function(id){ if (patch[id]) cached.photos[id] = patch[id]; else delete cached.photos[id]; });
    cached.version = version;
    cache_put_big('site:photos', cached, 21600);
  } else {
    CacheService.getScriptCache().remove('site:photos');
  }
}

// {version, photos, at}: from the cache, else read from the folder (about a minute for all the small copies). The
// hourly sync (warm, after it let go of the lock) reads them again when they changed or the cached copy is getting
// old, so visitors don't wait for that.
function site_photos(warm){
  var version = site_photos_version();
  var cached = cache_get_big('site:photos');
  var usable = cached && cached.version === version && (!warm || cached.at > Date.now() - 5 * 3600e3);
  if (usable) return cached;
  var out = {version: version, photos: site_photos_read(), at: Date.now()};
  cache_put_big('site:photos', out, 21600);
  return out;
}

// Hourly (site_refresh): a change made in the folder by hand (a small copy replaced or removed) reaches the site too.
function site_photos_watch(){
  var sig = site_photo_list(site_photos_small()).map(function(f){ return f.getName() + '@' + f.getLastUpdated().getTime(); }).sort().join('|');
  sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, sig));
  var props = PropertiesService.getScriptProperties();
  if (sig !== props.getProperty('SITE_PHOTOS_SIGNATURE')){
    props.setProperty('SITE_PHOTOS_SIGNATURE', sig);
    site_photos_changed();
  }
}

// {person id: data address} from the small copies (read once, then cached)
function site_photos_read(){
  var photos = {};
  site_photo_list(site_photos_small()).forEach(function(f){
    var m = f.getName().match(/^([0-9a-f]{32})\.(jpe?g|png|webp)$/);
    if (!m) return;
    var blob = f.getBlob();
    photos[m[1]] = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
  });
  return photos;
}

// {version, photos: {person id: data address}}
function api_site_photos(key, token){
  if (!site_visitor(key, token, get_global_constants())) return null;
  var out = site_photos(false);
  return {version: out.version, photos: out.photos};
}

function site_photo_ok(uri, max){
  return typeof uri === 'string' && uri.length <= (max || 60000) && SITE_PHOTO_RE.test(uri);
}

function site_photo_blob(uri, name){
  var m = uri.match(/^data:(image\/\w+);base64,(.*)$/);
  return Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name);
}

// One person's photo: the small copy (data address, '' = no photo) and, when there is one, the picture at full
// size (data address); by a tsar, or by the person themself. The person's earlier files go to the bin.
function api_site_save_photo(token, person_id, uri, large){
  var constants = get_global_constants();
  var ed = {constants: constants, rights: site_rights(token, constants)};
  var id = normalise_id(String(person_id || ''));
  if (!ed.rights.person) throw new Error('Please sign in again.');
  if (ed.rights.person !== id && !ed.rights.people.length) throw new Error('Only the tsars can change other people\'s photos.');
  var person = load_people(constants)[id];
  if (!person) throw new Error('Unknown person.');
  if (uri && !site_photo_ok(uri)) throw new Error('That photo could not be read. Please pick a JPEG or PNG.');
  if (large && !site_photo_ok(large, 20000000)) large = null;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    site_photo_files(person, uri ? site_photo_blob(uri, id + '.jpg') : null, uri ? site_photo_blob(large || uri, '') : null);
    var patch = {};
    patch[id] = uri || '';
    site_photos_changed(patch);
  } finally {
    lock.releaseLock();
  }
  log_site_edit(ed, (uri ? 'new photo for ' : 'removed the photo of ') + id);
  return site_photos_version();
}

// replaces a person's files in the folder (no blobs: removes them)
function site_photo_files(person, small, full){
  var folder = site_photos_folder(), smalls = site_photos_small(), id = person.id;
  [[smalls, new RegExp('^' + id + '\\.')], [folder, new RegExp('\\(' + id + '\\)\\.\\w+$')]].forEach(function(x){
    site_photo_list(x[0]).forEach(function(f){ if (x[1].test(f.getName())) f.setTrashed(true); });
  });
  if (small) smalls.createFile(small.setName(id + '.jpg'));
  if (full){
    var ext = {'image/png': 'png', 'image/webp': 'webp'}[full.getContentType()] || 'jpg';
    folder.createFile(full.setName(String(person.name || 'Someone').replace(/[\\\/:*?"<>|]+/g, '-') + ' (' + id + ').' + ext));
  }
}

// ---- the rota data ----

function site_data(constants, fresh){
  var cached = fresh ? null : cache_get_big('site:data');
  if (cached) return cached;
  var since = fmt_iso_date(add_days(start_of_today(), -SITE.history_days));
  var schedule = notion_query(constants['notion_talk_db_id'], {property: 'Date', date: {on_or_after: since}},
                              [{property: 'Date', direction: 'ascending'}], constants)
    .map(site_slot).filter(function(s){ return s.start && ALL_TYPES.indexOf(s.type) >= 0; });
  var hints = site_email_hints(constants);
  var people = notion_query(constants['notion_people_db_id'], null, null, constants).map(site_person)
    .map(function(p){ p.email_hint = hints[p.id] || ''; return p; });
  var rules_db = constants['notion_rota_rules_db_id'];
  var rules = notion_query(rules_db, null, null, constants).map(site_rule)
    .sort(function(a, b){ return rule_rank(a.position) - rule_rank(b.position); });
  var people_db = notion_get_database(constants['notion_people_db_id'], constants);
  var rules_schema = notion_get_database(rules_db, constants).properties;
  var options = function(prop){ return prop && prop.select ? prop.select.options.map(function(o){ return o.name; }) : []; };
  var data = {
    generated: new Date().toISOString(),
    schedule: schedule, people: people, rota_rules: rules,
    options: {
      types: ALL_TYPES, presenter_types: PRESENTER_TYPES, tea_types: TEA_TYPES, guest_types: GUEST_TYPES,
      positions: options(people_db.properties['Position']),
      rules: {research: options(rules_schema['Research Duty']), tea_talk: options(rules_schema['Tea Talk Duty']), tea: options(rules_schema['Tea Duty'])}
    }
  };
  cache_put_big('site:data', data, SITE.data_ttl);
  return data;
}

// Every talk before the site's own data (SITE.history_days), back to the first in the rota data (2004), newest first,
// for browsing past talks on the site (Schedule → Past talks) and the MCP's past_talks: [{id, type, title, start, presenter,
// tea, guest, csnjc, d (1: has a description; api_site_slot gives it)}]. Cached for six hours; dropped on every change.
const SITE_TALK_TYPES = ['Research Talk', 'Tea Talk', 'External Seminar', 'Leaving Tea', 'MLJC', 'TNJC'];

function api_site_talks(key, token){
  var constants = get_global_constants();
  if (!site_visitor(key, token, constants)) return null;
  return site_talks(constants);
}

// kept six hours (the hourly sync rebuilds it, so visitors don't wait); an edit on the site drops it
function site_talks(constants, fresh){
  var hit = fresh ? null : cache_get_big('site:talks');
  if (hit) return hit;
  var before = fmt_iso_date(add_days(start_of_today(), -SITE.history_days));
  var out = notion_query(constants['notion_talk_db_id'], {property: 'Date', date: {before: before}}, [{property: 'Date', direction: 'descending'}], constants)
    .map(site_slot)
    .filter(function(s){ return s.start && SITE_TALK_TYPES.indexOf(s.type) >= 0 && !is_cancelled_title(s.title) && !site_placeholder(s); })
    .map(function(s){ return {id: s.id, type: s.type, title: s.title, start: s.start, presenter: s.presenter, tea: s.tea, guest: s.guest, csnjc: s.csnjc, d: s.description ? 1 : 0}; });
  cache_put_big('site:talks', out, 6 * 3600);   // the most CacheService keeps; the hourly sync puts it back before then
  return out;
}

// The old calendar has slots that were never talks: closures, retreats, conferences, interviews, the SWC tea hour, an
// "External Seminar" without a name. With nobody presenting and such a title (or none), they are left out.
const SITE_PLACEHOLDER_RE = /^\s*$|clos(ure|ed)|holiday|break|retreat|review|interview|nips|neurips|cosyne|icml|workshop|computing week|swc ?tea|^swc$|^just tea$|olympics|run-?up|deadline|^external seminars?$|no (talk|seminar)s?/i;
function site_placeholder(s){
  return !s.presenter.length && !s.guest && SITE_PLACEHOLDER_RE.test(s.title);
}

// one slot in full (an old talk's description)
function api_site_slot(key, token, id){
  var constants = get_global_constants();
  if (!site_visitor(key, token, constants)) return null;
  id = normalise_id(String(id || ''));
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Unknown slot.');
  return site_slot(notion_get_page(hyphenate_id(id), constants));
}

// {person id: their registered address, half hidden}: shown to everyone signed in, as on the tea page's name list
function site_email_hints(constants){
  var out = {};
  identity_rows(constants).rows.forEach(function(r){ if (r.id && r.email) out[r.id] = mask_email(r.email); });
  return out;
}

function rule_rank(position){
  var i = SITE.rule_order.indexOf(position);
  return i < 0 ? 99 : i;
}

// a date field -> London time ("2026-11-02T13:30:00+00:00"), or the plain day when it has no time
function site_date(s){
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return Utilities.formatDate(new Date(s), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function site_slot(page){
  var p = page.properties, date = p['Date'] && p['Date'].date;
  var ids = function(name){ return (p[name] && p[name].relation || []).map(function(r){ return normalise_id(r.id); }); };
  return {
    id: normalise_id(page.id),
    type: p['Type'] && p['Type'].select ? p['Type'].select.name : '',
    title: plain_text(p['Title']),
    start: date ? site_date(date.start) : null,
    end: date ? site_date(date.end) : null,
    presenter: ids('Presenter'),
    tea: ids('Tea'),
    guest: p[GUEST_PROP] ? plain_text(p[GUEST_PROP]).trim() : '',
    description: plain_text(p['Description']),
    csnjc: !!(p['CSNJC'] && p['CSNJC'].checkbox),
    water_filter: !!(p['Water filter (coffee only)'] && p['Water filter (coffee only)'].checkbox)
  };
}

function site_person(page){
  var p = page.properties, box = function(name){ return !!(p[name] && p[name].checkbox); };
  var join = p['Join Date'] && p['Join Date'].date;
  return {
    id: normalise_id(page.id),
    name: plain_text(p['Name']).trim(),
    position: p['Position'] && p['Position'].select ? p['Position'].select.name : '',
    active: box('Active'),
    rotas: ['TNJC', 'CSNJC', 'MLJC', 'Coffee'].filter(box),
    excluded: [['research', 'Excluded from research talk'], ['tea_talk', 'Excluded from tea talk'], ['tea', 'Excluded from tea']]
      .filter(function(x){ return box(x[1]); }).map(function(x){ return x[0]; }),
    joined: join ? join.start : null,
    newcomer: newcomer_keys(plain_text(p[NEWCOMER_PROP])),   // exemptions the rota rules still take off (People.js)
    unavailable: weekday_keys(plain_text(p[WEEKDAY_PROP])),   // weekdays they are never available (People.js)
    cluster_id: plain_text(p['Cluster ID']).trim()   // their SWC username, for the cluster's awaydate tool (Cluster.js)
  };
}

function site_rule(page){
  var p = page.properties, sel = function(name){ return p[name] && p[name].select ? p[name].select.name : ''; };
  return {id: normalise_id(page.id), position: plain_text(p['Type']), research: sel('Research Duty'), tea_talk: sel('Tea Talk Duty'), tea: sel('Tea Duty')};
}

// ---- editing the rota data (tsars) ----

function site_editor(token, need){
  var constants = get_global_constants();
  var rights = site_rights(token, constants);
  if (!rights.person) throw new Error('Please sign in again.');
  if (need && !need(rights)) throw new Error('Only the tsars can change this.');
  return {constants: constants, rights: rights};
}

function site_name(ed){
  var p = load_people(ed.constants)[ed.rights.person] || access_entry(ed.rights.person);
  return p ? p.name : ed.rights.person;
}

// A slot, new (no id) or changed: {id?, type, title, start, end, presenter: [ids], tea: [ids], guest,
// description, csnjc, water_filter}. start/end: "2026-11-02T13:30" (London) or "2026-11-02" (whole days).
function api_site_save_slot(token, slot){
  var ed = site_editor(token);
  var constants = ed.constants;
  var allowed = function(type){ return ed.rights.slots.indexOf(type) >= 0; };
  if (!slot || ALL_TYPES.indexOf(slot.type) < 0) throw new Error('Please pick what kind of slot this is.');
  if (!allowed(slot.type)) throw new Error('Only the ' + slot.type + ' tsar or the tea tsar can change these slots.');
  if (slot.id){
    var current_page = notion_get_page(hyphenate_id(slot.id), constants);
    var current = site_slot(current_page);
    if (!allowed(current.type)) throw new Error('Only the ' + current.type + ' tsar or the tea tsar can change this slot.');
    // a "Cancelled" title alone tells nobody, so a slot with people on it is cancelled with api_site_cancel_slot
    var row = to_row(current_page);
    if (is_cancelled_title(slot.title || '') && !site_cancel_refusal(row) && (row.presenter_ids.length || row.guest || row.tea_ids.length) &&
        is_live({settings: get_settings()}, row.type)){
      throw new Error('To cancel this slot, use "Cancel ' + (row.type === 'Just Tea' ? 'just tea' : 'talk') + '" in its form instead: the people on it then get an email. A "Cancelled" title alone tells nobody.');
    }
  }
  var people = load_people(constants);
  var ids = function(list){
    return (list || []).map(function(id){
      id = normalise_id(id);
      if (!people[id]) throw new Error('Unknown person.');
      return {id: hyphenate_id(id)};
    });
  };
  var props = {
    'Title': {title: chunk_text(String(slot.title || '').slice(0, 300))},
    'Type': {select: {name: slot.type}},
    'Date': {date: site_notion_date(slot.start, slot.end)},
    'Presenter': {relation: ids(slot.presenter)},
    'Tea': {relation: ids(slot.tea)},
    'Description': {rich_text: chunk_text(String(slot.description || '').slice(0, 4000))},
    'CSNJC': {checkbox: !!slot.csnjc},
    'Water filter (coffee only)': {checkbox: !!slot.water_filter}
  };
  props[GUEST_PROP] = {rich_text: chunk_text(String(slot.guest || '').slice(0, 200))};
  var page = slot.id
    ? notion_patch_page(hyphenate_id(slot.id), props, constants)
    : notion_request('post', 'pages', {parent: {database_id: constants['notion_talk_db_id']}, properties: props}, constants);
  site_forget('data');
  log_site_edit(ed, (slot.id ? 'changed ' : 'added ') + slot.type + ' slot ' + slot.start);
  return site_slot(page);
}

// Why a slot can't be cancelled (api_site_cancel_slot), or '' when it can: upcoming, confirmed talks and just teas.
function site_cancel_refusal(row){
  if (CALENDAR_CANCEL_TYPES.indexOf(row.type) < 0) return 'Only talks and just teas can be cancelled. A ' + row.type + ' slot that is not needed can be removed.';
  if (is_cancelled_title(row.title)) return 'This slot is already cancelled.';
  if (is_tentative(row)) return 'This slot is still tentative: change it or remove it instead.';
  if (!row.start || row.start.getTime() <= Date.now()) return 'Only upcoming slots can be cancelled.';
  return '';
}

// A tsar cancels a talk or just tea (the presenter asked, or it can't happen), as a presenter's "Nobody can take
// over?" on the tea page does (cancel_slot): the slot stays, titled "Cancelled", without its presenter, who keeps
// their turn; the calendar shows it as cancelled. options (all optional):
//   keep_tea  true (default): only the talk is cancelled, tea goes ahead (just tea); false: the tea people come off
//             too (and keep their turn). A just tea always loses its tea people.
//   email     ids of the people on the slot to email (default: all of them; []: none of them). The organiser is in
//             cc; with nobody chosen they alone are emailed, unless they are the one cancelling.
// The email names the tsar by title ("The Tea Tsar") and gives the reason. {slot, emailed: [names], no_address: [names]}
function api_site_cancel_slot(token, id, reason, options){
  var ed = site_editor(token);
  options = options || {};
  var page = notion_get_page(hyphenate_id(id), ed.constants);
  var row = to_row(page);
  if (ed.rights.slots.indexOf(row.type) < 0) throw new Error('Only the ' + row.type + ' tsar or the tea tsar can cancel this slot.');
  var refusal = site_cancel_refusal(row);
  if (refusal) throw new Error(refusal);
  var ctx = make_context(ed.constants, get_settings());
  if (!is_live(ctx, row.type)) throw new Error('The bot is paused for ' + row.type + ' (DRY_RUN or LIVE_TYPES), so it can\'t cancel this slot or email anyone.');
  reason = String(reason || '').trim().slice(0, 1000);
  if (reason.length < 5) throw new Error('Please give a short reason; it goes into the email.');
  var on_slot = row.presenter_ids.concat(row.tea_ids);
  var email = null;
  if (options.email){
    email = options.email.map(function(x){ return normalise_id(String(x)); });
    email.forEach(function(x){
      if (on_slot.indexOf(x) < 0) throw new Error((ctx.people[x] ? ctx.people[x].name : 'That person') + ' is not on this slot, so the bot does not email them.');
    });
  }
  var me = site_caller(token, ed.constants);
  var mine = String(me && me.email || '').toLowerCase();
  var by_organiser = !!mine && split_list(admin_email_for_type(row.type, ed.constants) || '').some(function(e){ return e.toLowerCase() === mine; });
  var badge = ROYAL_BADGES[ed.rights.royal];
  var by = badge ? 'The ' + badge.label : site_name(ed);
  // announce: 'reason' (default), 'neutral' (the reason to the organiser only) or 'none' (only the people chosen in email)
  var mode = options.announce === 'neutral' || options.announce === 'none' ? options.announce : 'reason';
  var told = cancel_slot(row, ctx, {source: 'site', by: by, reason: reason,
                                    keep_tea: options.keep_tea !== false, email: email, by_organiser: by_organiser,
                                    announce: {mode: mode, by: {title: by}}});
  site_forget('data');
  log_site_edit(ed, 'cancelled ' + row.type + (options.keep_tea === false ? ' and tea' : '') + ' slot ' + site_date(page.properties['Date'].date.start));
  return {slot: site_slot(notion_get_page(hyphenate_id(id), ed.constants)), emailed: told.emailed, no_address: told.no_address, announced: told.announced || ''};
}

// Removes a slot, for slots not needed (bank holidays, closures), together with its calendar event: deleting
// only the row leaves the event behind, as the sync only looks at slots that exist. A talk whose
// people should hear about it is better cancelled (api_site_cancel_slot): the bot then emails them.
// {calendar: '' (no event), 'deleted', or 'kept' (the bot is paused, DRY_RUN)}
function api_site_delete_slot(token, id){
  var ed = site_editor(token);
  var page = notion_get_page(hyphenate_id(id), ed.constants);
  var current = site_slot(page);
  if (ed.rights.slots.indexOf(current.type) < 0) throw new Error('Only the ' + current.type + ' tsar or the tea tsar can remove this slot.');
  // the row first: an event deleted on its own would make the sync record the slot as cancelled
  notion_request('patch', 'pages/' + hyphenate_id(id), {archived: true}, ed.constants);
  var calendar = site_delete_event(plain_text(page.properties['GCal ID']).trim(), ed.constants);
  site_forget('data');
  log_site_edit(ed, 'removed ' + current.type + ' slot ' + current.start + (calendar === 'deleted' ? ' and its calendar event' : ''));
  return {calendar: calendar};
}

// Guests the bot invited get Google's cancellation, as when they are taken off a slot; nobody else is emailed.
function site_delete_event(gcal_id, constants){
  if (!gcal_id) return '';
  if (get_settings().dry_run) return 'kept';
  var invited = load_invite_state(gcal_id).g.length > 0;
  try {
    Calendar.Events.remove(constants['google_calendar_id'], event_key(gcal_id), {sendUpdates: invited ? 'all' : 'none'});
  } catch (err) {
    if (!/not found|deleted|404|410/i.test(String(err && err.message || err))) throw err;  // already gone is fine
  }
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty(STATE_PREFIX + gcal_id);
  props.deleteProperty(INVITE_PREFIX + event_key(gcal_id));
  return 'deleted';
}

function site_notion_date(start, end){
  var day = /^\d{4}-\d{2}-\d{2}$/, minute = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  var conv = function(s){
    s = String(s || '');
    if (day.test(s)) return s;
    if (minute.test(s)) return Utilities.formatDate(Utilities.parseDate(s, TZ, "yyyy-MM-dd'T'HH:mm"), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
    return null;
  };
  var a = conv(start), b = end ? conv(end) : null;
  if (!a) throw new Error('Please give the date (and time).');
  if (end && !b) throw new Error('Please check the end time.');
  return {start: a, end: b};
}

// A person, new (no id; tea tsar and unit admins) or changed. Rota tsars may only tick their own rota. Those who edit
// everything also set the registered email (email: a new address; left out or empty keeps it). Taking someone off
// the rotas (active false) also drops their open swap requests; the site then lists the slots they still hold.
// Exemptions: a newcomer's are newcomer exemptions, which the rota rules take off; one ticked later stays, and the
// slots they hold for that duty are handed on (hand_on_exempted): the answer's handed_on and still_holds say how.
// unavailable: weekdays they are never available (Mon … Fri), like away dates every week; weekday_note says what
// happens to their slots on newly added days (the morning away check hands most on).
function api_site_save_person(token, person){
  var ed = site_editor(token);
  var constants = ed.constants, may = ed.rights.people, all = may.indexOf('all') >= 0;
  if (!person) throw new Error('Nothing to save.');
  if (!person.id && !ed.rights.add_people) throw new Error('Only the tea tsar and the unit admins can add people.');
  if (!all && !may.length) throw new Error('Only the tsars can change this.');
  var id = person.id ? normalise_id(String(person.id)) : '';
  var before = id ? load_people(constants)[id] : null;
  if (id && !before) throw new Error('Unknown person.');
  var email = all ? String(person.email || '').trim() : '';
  if (email){
    if (!EMAIL_RE.test(email)) throw new Error('That does not look like an email address.');
    var taken = identity_rows(constants).rows.filter(function(r){ return r.id !== id && r.email.toLowerCase() === email.toLowerCase(); })[0];
    if (taken) throw new Error(email + ' is already registered for ' + (taken.name || 'someone else') + '.');
  }
  var props = {};
  ['TNJC', 'CSNJC', 'MLJC', 'Coffee'].forEach(function(r){
    if (all || may.indexOf(r) >= 0) props[r] = {checkbox: (person.rotas || []).indexOf(r) >= 0};
  });
  if (all){
    var name = String(person.name || '').trim();
    if (!name) throw new Error('Please give the name.');
    props['Name'] = {title: chunk_text(name.slice(0, 200))};
    props['Position'] = person.position ? {select: {name: String(person.position)}} : {select: null};
    props['Active'] = {checkbox: !!person.active};
    var excluded = EXEMPT_KEYS.filter(function(k){ return (person.excluded || []).indexOf(k) >= 0; });
    EXEMPT_KEYS.forEach(function(k){ props[EXEMPT_PROPS[k]] = {checkbox: excluded.indexOf(k) >= 0}; });
    var newly = before ? excluded.filter(function(k){ return !before[EXEMPT_FLAGS[k]]; }) : [];
    Object.assign(props, newcomer_prop(before ? (before.newcomer || []).filter(function(k){ return excluded.indexOf(k) >= 0; }) : excluded));
    var days_off = [];
    if ('unavailable' in person){
      Object.assign(props, weekday_prop((person.unavailable || []).map(String)));
      var days = weekday_keys((person.unavailable || []).join(','));
      days_off = days.filter(function(d){ return !before || (before.unavailable || []).indexOf(d) < 0; });
      if (days.join() !== ((before && before.unavailable) || []).join()) ensure_people_text_prop(WEEKDAY_PROP, constants);
    }
    props['Join Date'] = {date: person.joined && /^\d{4}-\d{2}-\d{2}$/.test(person.joined) ? {start: person.joined} : null};
    if ('cluster_id' in person){
      var cid = String(person.cluster_id || '').trim().toLowerCase();
      if (cid && !/^[a-z0-9._-]{1,32}$/.test(cid)) throw new Error('A cluster ID is a username such as jbauer.');
      var holder = cluster_id_holder(cid, id, constants);
      if (holder) throw new Error('The cluster ID ' + cid + ' is already set for ' + holder.name + '.');
      props['Cluster ID'] = {rich_text: cid ? [{text: {content: cid}}] : []};
    }
  }
  var page = id
    ? notion_patch_page(hyphenate_id(id), props, constants)
    : notion_request('post', 'pages', {parent: {database_id: constants['notion_people_db_id']}, properties: props}, constants);
  var saved = site_person(page);
  var what = (id ? 'changed ' : 'added ') + 'person ' + (person.name || id);
  var box = function(name){ return props[name] ? props[name].checkbox : undefined; };
  var after = list_person(before, {name: saved.name || person.name || (before && before.name), email: email || undefined, active: box('Active'),
                                   tnjc: box('TNJC'), csnjc: box('CSNJC'), mljc: box('MLJC'), coffee: box('Coffee')});
  if (email && (!before || String(before.email || '').toLowerCase() !== email.toLowerCase())){
    var old = site_set_email(saved.id, saved.name, email, constants);
    what += ', email set';
    if (old && old.toLowerCase() !== email.toLowerCase()){
      try {
        send_mail(old, 'Your tea system email was changed', [site_name(ed) + ' changed the address the Gatsby tea system uses for you to ' + email + '. If this is wrong, reply to this email.'],
                  constants, {reply_to: constants['admin_email']});
      } catch (err) { Logger.log('old address note: ' + err); }
    }
  }
  if (all && before && before.active && !person.active){
    swap_requests().filter(function(r){ return r.from === id || r.to === id; }).forEach(function(r){ drop_swap_request(r.code); });
    what += ', taken off the rotas';
  }
  var handed = null;
  if (all && newly.length && person.active){
    what += ', exempt from ' + newly.join(', ');
    try { handed = hand_on_exempted(saved.id, newly, make_context(constants, get_settings())); }
    catch (err) { handed = {handed: [], held: ['their slots could not be handed on (' + (err && err.message || err) + '): please check them']}; }
  }
  var weekday_note = '';
  if (all && days_off && days_off.length && person.active){
    what += ', not available on ' + days_off.join(', ');
    if (before){
      try { weekday_note = weekday_clash_note(saved.id, days_off, make_context(constants, get_settings()), true).trim(); }
      catch (err) { weekday_note = 'Their slots on those days could not be checked (' + (err && err.message || err) + ').'; }
    }
  }
  site_forget('data');
  log_site_edit(ed, what);
  list_todo(list_moves(before, after), constants, site_name(ed) + ' changed ' + after.name + ' on the Gatsby Rotas site.');
  saved.email_hint = email ? mask_email(email) : before && before.email ? mask_email(before.email) : '';
  if (handed){ saved.handed_on = handed.handed; saved.still_holds = handed.held; }
  if (weekday_note) saved.weekday_note = weekday_note;
  return saved;
}

// The registered email in the identity sheet: their row, or a new one in the first empty row (the Cron Jobs' sync
// reads column A down to the first gap, and keeps rows whose address names an active person). Returns the old one.
function site_set_email(id, name, email, constants){
  var ident = identity_rows(constants, true);
  var mine = ident.rows.filter(function(r){ return r.id === id; })[0];
  var old = mine ? mine.email : '';
  if (mine){
    ident.sheet.getRange(mine.row, 3).setValue(email);
  } else {
    var gap = ident.rows.filter(function(r){ return !r.id; })[0];
    var at = gap ? gap.row : ident.rows.length + 2;
    ident.sheet.getRange(at, 1, 1, TOKEN_COL).setValues([[site_url(get_settings()) + '?person=' + id, name, email, '']]);
  }
  identity_changed();
  CacheService.getScriptCache().remove(PEOPLE_CACHE_KEY);
  return old;
}

// Several people onto a rota, or off it, at once: rota TNJC, CSNJC, MLJC or Coffee; on and off: person ids.
// Returns the people changed.
function api_site_set_rota(token, rota, on, off){
  var ed = site_editor(token);
  var may = ed.rights.people;
  if (['TNJC', 'CSNJC', 'MLJC', 'Coffee'].indexOf(rota) < 0) throw new Error('Please pick a rota.');
  if (may.indexOf('all') < 0 && may.indexOf(rota) < 0) throw new Error('Only the ' + rota + ' tsar, the tea tsar and the unit admins can change who is on ' + rota + '.');
  var people = load_people(ed.constants);
  var changes = [];
  [[on || [], true], [off || [], false]].forEach(function(x){
    x[0].forEach(function(raw){
      var id = normalise_id(String(raw));
      if (!people[id]) throw new Error('Unknown person.');
      changes.push([id, x[1]]);
    });
  });
  if (changes.length > 80) throw new Error('Please change at most 80 people at once.');
  var moves = [];
  var saved = changes.map(function(c){
    var props = {};
    props[rota] = {checkbox: c[1]};
    var flag = {};
    flag[rota.toLowerCase()] = c[1];
    moves = moves.concat(list_moves(people[c[0]], list_person(people[c[0]], flag)));
    return site_person(notion_patch_page(hyphenate_id(c[0]), props, ed.constants));
  });
  site_forget('data');
  if (changes.length) log_site_edit(ed, rota + ': ' + changes.map(function(c){ return (c[1] ? '+' : '-') + people[c[0]].name; }).join(', '));
  list_todo(moves, ed.constants, site_name(ed) + ' changed who is on ' + rota + ' on the Gatsby Rotas site.');
  return saved;
}

// One line of "You are added to the rota when" (tea tsar)
function api_site_save_rule(token, rule){
  var ed = site_editor(token, function(r){ return r.rules; });
  var map = {research: 'Research Duty', tea_talk: 'Tea Talk Duty', tea: 'Tea Duty'};
  var props = {};
  Object.keys(map).forEach(function(k){ if (rule && k in rule) props[map[k]] = rule[k] ? {select: {name: String(rule[k])}} : {select: null}; });
  var page = notion_patch_page(hyphenate_id(rule.id), props, ed.constants);
  site_forget('data');
  log_site_edit(ed, 'rota rule ' + rule.id);
  return site_rule(page);
}

// in the bot's log sheet, so edits made on the site can be traced
function log_site_edit(ed, what){
  try {
    ensure_log_sheet().getSheetByName(LOG_TAB).appendRow([new Date(), 'site edit', 'live', '', '', site_name(ed), what]);
  } catch (e) { Logger.log('site edit log: ' + e); }
}
