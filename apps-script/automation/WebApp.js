// Server side of the personal tea page. The page itself is the separate "Gatsby Tea Page" project
// (apps-script/page), which uses this project as a library: a web page can call every top-level function
// of its own project, so the page project contains nothing but doGet and thin wrappers around the api_*
// functions below, each of which checks the visitor's token.
//
// Tokens live in column D of the identity sheet (the old scripts only use A–C). Anyone holding a link
// can act as that person: the same trust as the old forms, where you type someone's email address.

const TOKEN_COL = 4;

// ---- tokens ----

// The identity sheet (A = the person's address on the site, B = name, C = email, D = tea-page code): {sheet, rows}.
// The rows come from the cache while the sheet hasn't changed (SheetCache.js); the sheet itself is opened only when
// used. To write, pass fresh (row numbers must be exact then) and call identity_changed() after.
const IDENTITY_CACHE_KEY = 'sheets:identity';
var identity_rows_cache = null;   // {file, rows}, this run's

function identity_rows(constants, fresh){
  var file = String(constants['identity_mapping_id'] || '');
  var sheet = null;
  var open = function(){ return sheet || (sheet = SpreadsheetApp.openById(file).getSheets()[0]); };
  var read = function(){
    var s = open(), last = s.getLastRow();
    var values = last > 1 ? s.getRange(2, 1, last - 1, TOKEN_COL).getValues() : [];
    return values.map(function(r, i){
      return {row: i + 2, id: id_from_notion_url(r[0]), name: String(r[1]), email: String(r[2]).trim(), token: String(r[3]).trim()};
    });
  };
  var rows;
  if (fresh){
    rows = read();
  } else {
    if (!identity_rows_cache || identity_rows_cache.file !== file){
      note_identity_file(file);
      identity_rows_cache = {file: file, rows: sheet_cached(IDENTITY_CACHE_KEY, [file], read)};
    }
    rows = identity_rows_cache.rows.map(function(r){ return Object.assign({}, r); });
  }
  return {get sheet(){ return open(); }, rows: rows};
}

// after the bot wrote to the identity sheet
function identity_changed(){
  identity_rows_cache = null;
  identity_token_cache = null;
  sheet_forget(IDENTITY_CACHE_KEY);
}

function ensure_tokens(constants){
  var ident = identity_rows(constants, true);
  var heading = ident.sheet.getRange(1, TOKEN_COL).getValue() === '';
  if (heading) ident.sheet.getRange(1, TOKEN_COL).setValue('Personal page token (tea bot)');
  var made = 0;
  ident.rows.forEach(function(r){
    if (r.id && r.email && !r.token){
      ident.sheet.getRange(r.row, TOKEN_COL).setValue(new_token());
      made++;
    }
  });
  if (heading || made) identity_changed();
  return made;
}

function new_token(){
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40);
}

function identity_for_token(token, constants){
  if (!/^[0-9a-f]{40}$/.test(token)) return null;
  return identity_rows(constants).rows.filter(function(r){ return r.token === token; })[0] || null;
}

function page_url(settings){
  return settings.PAGE_URL || ScriptApp.getService().getUrl();
}

// The tea page's address with these parameters. Its address is public (GitHub Pages), so links without a
// personal code (t, swap, confirm, undo) carry the unit key PAGE_KEY; without it, the page shows nothing.
function page_link(settings, params){
  params = params || {};
  var q = settings.PAGE_KEY && !(params.t || params.swap || params.confirm || params.undo || params.cancel) ? ['k=' + encodeURIComponent(settings.PAGE_KEY)] : [];
  Object.keys(params).forEach(function(k){ q.push(k + '=' + encodeURIComponent(params[k])); });
  return page_url(settings) + (q.length ? '?' + q.join('&') : '');
}

function personal_link(token, settings){
  return page_link(settings, {t: token});
}

// the general page (no personal code) works only with the unit key from the calendar events and emails
function check_page_key(key){
  var want = get_settings().PAGE_KEY;
  if (want && String(key || '') !== want) throw new Error('Please open the tea page from the link in a gatsby.tea calendar event or in one of the tea bot\'s emails.');
}

// ---- page API (called from the tea page, site/index.html, through the doPost of the Gatsby Tea Page project) ----

function page_context(token){
  var constants = get_global_constants();
  var me = identity_for_token(token, constants);
  if (!me) throw new Error('This link is not valid any more. You can ask for a new one on the page without a link.');
  var ctx = make_context(constants, get_settings());
  if (!ctx.people[me.id]) throw new Error('Your entry in the rota could not be found. Please ask the tea tsar.');
  ctx.me = ctx.people[me.id];
  ctx.me_identity = me;
  return ctx;
}

function api_state(token){
  return tea_state(page_context(token), false);
}

// The read-only debug view of someone's tea page ("sudo" for the tea tsar and the bot's own account): what they
// see there, without what is private to them: their away dates (only how many), their address (half hidden) and
// the swap codes, which would let anyone answer a swap. Nothing can be changed from it: every other call needs
// that person's own code. Each look is logged.
function api_debug_state(token, person_id){
  var constants = get_global_constants();
  var rights = site_rights(token, constants);
  if (!rights.debug) throw new Error('The debug view is only for the tea tsar.');
  var id = normalise_id(String(person_id || '').trim());
  var ctx = make_context(constants, get_settings());
  if (!ctx.people[id]) throw new Error('Unknown person.');
  ctx.me = ctx.people[id];
  ctx.me_identity = identity_rows(constants).rows.filter(function(r){ return r.id === id; })[0] || {email: ''};
  var s = tea_state(ctx, true);
  var viewer = site_name({constants: constants, rights: rights});
  s.debug = {viewer: viewer, person: id};
  try { ensure_log_sheet().getSheetByName(LOG_TAB).appendRow([new Date(), 'debug view', 'live', '', '', viewer, 'looked at the tea page of ' + ctx.me.name]); }
  catch (e) { Logger.log('debug view log: ' + e); }
  return s;
}

// what someone does in a slot, in a few words, e.g. "Tea duty at the research talk" (not the slot type and the duty
// side by side, which reads as if they did both)
function duty_label(row, duty){
  var cs = row.csnjc ? ' (CSNJC)' : '';
  if (row.type === 'Coffee Cleaning') return 'Coffee cleaning';
  if (duty === 'tea'){
    var at = {'Research Talk': 'the research talk', 'Tea Talk': 'the tea talk', 'External Seminar': 'the external seminar', 'Leaving Tea': 'the leaving tea',
              'TNJC': 'TNJC' + cs, 'MLJC': 'MLJC'}[row.type];
    if (row.type === 'Just Tea') return 'Tea duty (just tea)';
    if (is_cancelled_title(row.title)) return 'Tea duty (just tea: the talk is cancelled)';
    return 'Tea duty' + (at ? ' at ' + at : '');
  }
  if (row.type === 'TNJC' || row.type === 'MLJC') return 'Presenting at ' + row.type + cs;
  if (row.type === 'Research Talk') return 'Giving the research talk';
  if (row.type === 'Tea Talk') return 'Giving the tea talk';
  return 'Presenting (' + row.type + ')';
}

// what the tea page shows for ctx.me; censored: for someone else's eyes (api_debug_state)
function tea_state(ctx, censored){
  var me = ctx.me;
  var today = start_of_today();
  var pages = notion_query(ctx.constants['notion_talk_db_id'], {and: [
    {property: 'Date', date: {on_or_after: fmt_iso_date(today)}},
    {or: [{property: 'Presenter', relation: {contains: hyphenate_id(me.id)}}, {property: 'Tea', relation: {contains: hyphenate_id(me.id)}}]}
  ]}, [{property: 'Date', direction: 'ascending'}], ctx.constants);
  var duties = [];
  pages.map(to_row).forEach(function(row){
    if (!row.start) return;
    var when = row.type === 'Coffee Cleaning' ? 'Week of ' + fmt_day(row.start) : fmt_day(row.start) + ', ' + fmt_time(row.start);
    var add = function(duty){
      duties.push({
        row_id: row.id, type: row.type + (row.csnjc ? ' (CSNJC)' : ''), when: when, duty: duty,
        duty_label: duty_label(row, duty),
        title: is_tentative(row) ? '' : row.title, description: row.description,
        tentative: is_tentative(row), live: is_live(ctx, row.type),
        can_title: duty === 'presenter' && !is_tentative(row),
        cancelled: is_cancelled_title(row.title),
        usual: Object.keys(ctx.people).filter(function(id){ return id !== me.id && can_do_duty(ctx.people[id], row, duty); }),
        can_cancel: can_cancel(row, ctx, duty),
        own_talk: is_own_talk(row, duty),
        can_hand_on: is_live(ctx, row.type) && !(duty === 'presenter' && is_cancelled_title(row.title)) && can_hand_on(row, duty),
        hand_on_until: fmt_day(parse_iso_date(handon_deadline(row, duty)))
      });
    };
    if (row.presenter_ids.indexOf(me.id) >= 0) add('presenter');
    if (row.tea_ids.indexOf(me.id) >= 0) add('tea');
  });
  var requests = swap_requests();
  duties.forEach(function(d){
    var out = requests.filter(function(r){ return r.row_id === d.row_id && r.duty === d.duty && r.from === me.id; })[0];
    if (out) d.pending = {code: out.code, to: names_of([out.to], ctx.people)[0], created: out.created};
  });
  var cancels = cancel_requests();
  duties.forEach(function(d){
    var c = cancels.filter(function(r){ return r.row_id === d.row_id && r.from === me.id && (r.role === d.duty || (d.duty === 'tea' && r.role === 'tea')); })[0];
    if (c) d.cancel_pending = {code: c.code, signer: cancel_signer({type: c.type}, ctx)};
  });
  var to_sign = cancels.filter(function(r){ return r.start > Date.now() && is_slot_tsar({type: r.type}, ctx.me_identity.email, ctx); }).map(function(r){
    var d = new Date(r.start);
    return {code: r.code, who: names_of([r.from], ctx.people)[0], what: r.role === 'tea' ? (r.type === 'Coffee Cleaning' ? 'coffee cleaning' : 'tea duty') : r.type,
            when: fmt_day(d) + (r.type === 'Coffee Cleaning' ? '' : ', ' + fmt_time(d)), reason: r.reason};
  });
  var incoming = requests.filter(function(r){ return r.to === me.id && r.start > Date.now(); }).map(function(r){
    var d = new Date(r.start);
    return {code: r.code, from: names_of([r.from], ctx.people)[0], what: r.duty === 'tea' ? (r.type === 'Coffee Cleaning' ? 'coffee duty' : 'tea duty') : r.type + ' talk',
            when: fmt_day(d) + (r.type === 'Coffee Cleaning' ? '' : ', ' + fmt_time(d))};
  });
  var people = Object.keys(ctx.people).map(function(id){ return ctx.people[id]; })
    .filter(function(p){ return p.active && p.name && p.id !== me.id; })
    .sort(function(a, b){ return a.name.localeCompare(b.name); })
    .map(function(p){ return {id: p.id, name: p.name}; });
  // the rotas they organise (the bot plans them all: the page only says so)
  var organiser = Object.keys(ROTAS).filter(function(rota){ return is_organiser(ctx, rota); }).map(function(rota){
    return {rota: rota, label: ROTAS[rota].label, auto: (ctx.settings.auto_rotas || []).indexOf(rota) >= 0 ? ctx.settings.auto_weeks : 0};
  });
  var out = {
    name: me.name, email: ctx.me_identity.email, duties: duties, people: people, incoming: incoming, to_sign: to_sign,
    away: censored ? [] : read_away(me), has_away_sheet: !!me.away_sheet,
    unavailable: censored ? [] : me.unavailable || [],   // weekdays they never can (People.js WEEKDAY_PROP)
    organiser: organiser, badge: royal_badge(ctx), tea_tsar: tea_tsar_contact(ctx.constants),
    notion_url: site_url(ctx.settings),
    cluster_id: me.cluster_id || '',
    talks: [], is_tea_tsar: split_list(ctx.constants['admin_email'] || '').some(function(e){ return e.toLowerCase() === String(ctx.me_identity.email || '').toLowerCase(); })
  };
  // their talks of the last months, to add slides to (Slides.js)
  try { out.talks = my_recent_talks(ctx); } catch (err) { Logger.log('recent talks: ' + err); }
  if (censored){
    out.email = out.email ? mask_email(out.email) : '';
    out.away_hidden = true;
    duties.forEach(function(d){ if (d.pending) delete d.pending.code; });
    incoming.forEach(function(r){ delete r.code; });
    out.to_sign = [];
    duties.forEach(function(d){ if (d.cancel_pending) delete d.cancel_pending.code; });
  }
  return out;
}

// The bot's own Google account: whoever owns its rota data sheet (looked up once every six hours); '' if unknown.
function bot_email(){
  var cache = CacheService.getScriptCache();
  var hit = cache.get('bot:email');
  if (hit !== null && hit !== undefined) return hit;
  var email = '';
  try {
    var id = PropertiesService.getScriptProperties().getProperty('STORE_SHEET_ID');
    var owner = id ? DriveApp.getFileById(id).getOwner() : null;
    email = owner ? String(owner.getEmail() || '').toLowerCase() : '';
  } catch (e) { Logger.log('bot email: ' + e); }
  cache.put('bot:email', email, 21600);
  return email;
}

function api_swap(token, row_id, duty, to_id){
  var ctx = page_context(token);
  var row = to_row(notion_get_page(row_id, ctx.constants));
  var ids = duty === 'tea' ? row.tea_ids : row.presenter_ids;
  if (ids.indexOf(ctx.me.id) < 0) throw new Error('This is not your slot (any more). Please reload the page.');
  return request_swap(row, duty, ctx.me.id, normalise_id(to_id), ctx);
}

// slots someone could take over from a colleague (asked for when they open that part of their page)
function api_takeable(token){
  return takeable_slots(page_context(token));
}

function api_take_over(token, row_id, duty, from_id){
  var ctx = page_context(token);
  var row = to_row(notion_get_page(row_id, ctx.constants));
  return take_over(row, duty === 'tea' ? 'tea' : 'presenter', normalise_id(from_id), ctx);
}

// the page opened from a swap-request email (the code in the link is the only key)
function api_swap_request(code){
  var ctx = make_context(get_global_constants(), get_settings());
  return swap_request_info(code, ctx);
}

function api_answer_swap(code, accept){
  var ctx = make_context(get_global_constants(), get_settings());
  var lock = LockService.getScriptLock();
  lock.waitLock(120 * 1000);   // the hourly sync can hold it for a minute or two
  try {
    return answer_swap(code, accept === true, ctx);
  } finally {
    lock.releaseLock();
  }
}

// the page opened from the undo link in a "Swap done" email (the code in the link is the only key)
function api_swap_undo_info(code){
  var ctx = make_context(get_global_constants(), get_settings());
  return swap_undo_info(code, ctx);
}

function api_undo_swap(code){
  var ctx = make_context(get_global_constants(), get_settings());
  var lock = LockService.getScriptLock();
  lock.waitLock(120 * 1000);   // the hourly sync can hold it for a minute or two
  try {
    return undo_swap(code, ctx);
  } finally {
    lock.releaseLock();
  }
}

// the requester takes a request back, or the asked person answers from their own page
function api_withdraw_swap(token, code){
  var ctx = page_context(token);
  var req = swap_request(code);
  if (!req || req.from !== ctx.me.id) throw new Error('This request has already been answered or withdrawn.');
  drop_swap_request(code);
  log_row(ctx, 'swap', req.type, new Date(req.start), 'swap request withdrawn', ctx.me.name);
  return 'Withdrawn. The slot stays yours.';
}

function api_answer_swap_mine(token, code, accept){
  var ctx = page_context(token);
  var req = swap_request(code);
  if (!req || req.to !== ctx.me.id) throw new Error('This request has already been answered or withdrawn.');
  return api_answer_swap(code, accept);
}

// Cancelling is a last resort: the page offers "Can't make it" (the bot hands it on) and Swap first, and asks
// for a reason. duty: 'presenter' (a talk: cancel_slot, tea stays) or 'tea' (tea or coffee duty: cancel_tea_duty;
// a just tea: the whole just tea).
// announce: 'reason' (default) or 'neutral' (a private reason: the organiser alone gets it)
function api_cancel(token, row_id, reason, duty, announce){
  var mode = announce === 'neutral' ? 'neutral' : 'reason';
  var ctx = page_context(token);
  var role = duty === 'tea' ? 'tea' : 'presenter';
  var row = to_row(notion_get_page(row_id, ctx.constants));
  if ((role === 'tea' ? row.tea_ids : row.presenter_ids).indexOf(ctx.me.id) < 0) throw new Error('This is not your duty (any more). Please reload the page.');
  if (role === 'presenter' && row.presenter_ids.length > 1) throw new Error('You share this slot with someone else. Please ask the organiser.');
  if (!can_cancel(row, ctx, role)) throw new Error('This can\'t be cancelled here. Please ask the organiser.');
  reason = String(reason || '').trim().slice(0, 1000);
  if (reason.length < 3) throw new Error('Please give a reason, even a short one (e.g. "ill").');
  // tentative until the tsar of the rota signs it off (Announce.js)
  return request_cancellation(row, role === 'tea' && row.type === 'Just Tea' ? 'tea' : role, ctx.me.id, reason, mode, ctx);
}

function api_withdraw_cancellation(token, code){
  var ctx = page_context(token);
  return withdraw_cancellation(code, ctx.me.id, ctx);
}

// the sign-off page (link in the tsar's email; the code is the key)
function api_cancel_request(code){
  return cancel_request_info(code, make_context(get_global_constants(), get_settings()));
}

function api_answer_cancellation(code, approve){
  var ctx = make_context(get_global_constants(), get_settings());
  var lock = LockService.getScriptLock();
  lock.waitLock(120 * 1000);
  try {
    return answer_cancellation(code, approve === true, ctx);
  } finally {
    lock.releaseLock();
  }
}

// what the cancel dialog shows: who hears about it, and the email in both versions
function api_cancel_preview(token, row_id, duty){
  var ctx = page_context(token);
  var role = duty === 'tea' ? 'tea' : 'presenter';
  var row = to_row(notion_get_page(row_id, ctx.constants));
  if ((role === 'tea' ? row.tea_ids : row.presenter_ids).indexOf(ctx.me.id) < 0) throw new Error('This is not your duty (any more). Please reload the page.');
  if (is_tentative(row)) return {to: '', tentative: true};
  return cancel_preview(row, role === 'tea' && row.type === 'Just Tea' ? 'tea' : role, ctx, {id: ctx.me.id});
}

function api_cant_make_it(token, row_id, duty){
  var ctx = page_context(token);
  var lock = LockService.getScriptLock();
  lock.waitLock(120 * 1000);   // the hourly sync and the autopilot can hold it for a minute or two
  try {
    var row = to_row(notion_get_page(row_id, ctx.constants));
    return hand_on(row, duty === 'tea' ? 'tea' : 'presenter', ctx.me.id, ctx);
  } finally {
    lock.releaseLock();
  }
}

// Any member may set the title and description of any talk, not only its presenter (a guest's host, a
// colleague with the abstract at hand); every change is in the log with their name. Cancelling stays with the
// presenter's tea page and the organisers.
const TITLE_TYPES = ['Research Talk', 'Tea Talk', 'External Seminar', 'Leaving Tea', 'MLJC', 'TNJC'];

function api_title(token, row_id, title, description){
  var ctx = page_context(token);
  var row = to_row(notion_get_page(row_id, ctx.constants));
  if (TITLE_TYPES.indexOf(row.type) < 0) throw new Error('This slot has no talk to give a title to.');
  if (is_tentative(row)) throw new Error('This slot is still tentative. You can add a title once it is confirmed.');
  if (is_cancelled_title(row.title)) throw new Error('This talk is cancelled.');
  title = String(title || '').trim().slice(0, 300);
  description = String(description || '').trim().slice(0, 6000);
  if (is_cancelled_title(title)) throw new Error('To cancel a talk, use "Nobody can take over?" on the presenter\'s tea page, or ask the organiser.');
  title = upgrade_title(row, title);
  notion_patch_page(row.id, {
    'Title': {title: title ? [{text: {content: title}}] : []},
    'Description': {rich_text: chunk_text(description)}
  }, ctx.constants);
  row.title = title;
  row.description = description;
  var event = row.gcal_id ? ctx.cal.getEventById(row.gcal_id) : null;
  if (event){
    event.setDescription(event_description(row, ctx));
    if (ctx.settings.links_in_events) ensure_links(event, row, ctx);
  }
  log_row(ctx, 'page', row.type, row.start, 'title', ctx.me.name + ': ' + title);
  return 'Saved. The site and the calendar now show the new title' + (description ? ' and description.' : '.');
}

function api_add_away(token, from, to, reason){
  var ctx = page_context(token);
  var sheet = away_sheet(ctx.me);
  var f = parse_iso_date(from), t = parse_iso_date(to);
  if (!f || !t) throw new Error('Please pick both dates.');
  if (t < f) throw new Error('The end date is before the start date.');
  if (t < start_of_today()) throw new Error('That range is in the past.');
  var last = Math.max(sheet.getLastRow(), 1);
  var values = sheet.getRange(1, 2, last + 1, 2).getValues();
  var row = 2;
  while (row <= values.length && (values[row - 1][0] !== '' || values[row - 1][1] !== '')) row++;
  sheet.getRange(row, 2, 1, 3).setValues([[f, t, String(reason || '').slice(0, 200)]]);
  log_row(ctx, 'page', '', null, 'away dates', ctx.me.name + ': added ' + from + ' to ' + to);
  var note = '';
  try { note = away_clash_note(ctx.me.id, f, t, ctx); } catch (err) { Logger.log('away clash note: ' + err); }
  return 'Added. The scheduler will not give you duties from ' + fmt_day(f) + ' to ' + fmt_day(t) + '.' + note;
}

// Weekdays they are never available (Mon … Fri: a clinic every Monday afternoon), from their tea page; [] clears
// them. The scheduler then goes round those days as round away dates (sched_away), on every rota but coffee.
function api_set_unavailable(token, days){
  var ctx = page_context(token);
  days = Array.isArray(days) ? days.map(String) : [];
  var props = weekday_prop(days), keys = weekday_keys(days.join(','));
  ensure_people_text_prop(WEEKDAY_PROP, ctx.constants);
  notion_patch_page(hyphenate_id(ctx.me.id), props, ctx.constants);
  log_row(ctx, 'page', '', null, 'not available on', ctx.me.name + ': ' + (keys.join(', ') || 'none'));
  if (!keys.length) return 'Saved: no weekly days off.';
  var note = '';
  try { note = weekday_clash_note(ctx.me.id, keys, ctx); } catch (err) { Logger.log('weekday clash note: ' + err); }
  return 'Saved. The scheduler will not give you duties on ' + weekday_list(keys) + '.' + note;
}

// "Mondays", "Mondays and Thursdays", "Mondays, Tuesdays and Fridays"
function weekday_list(keys){
  var names = keys.map(function(d){ return WEEKDAY_NAMES[d]; });
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0] || '';
}

function api_remove_away(token, row_number){
  var ctx = page_context(token);
  var sheet = away_sheet(ctx.me);
  var row = Number(row_number);
  var current = read_away(ctx.me).filter(function(a){ return a.row === row && !a.calendar; })[0];
  if (!current) throw new Error('That entry has changed in the meantime. Please reload the page.');
  sheet.getRange(row, 2, 1, 3).deleteCells(SpreadsheetApp.Dimension.ROWS);
  log_row(ctx, 'page', '', null, 'away dates', ctx.me.name + ': removed ' + current.from + ' to ' + current.to);
  return 'Removed.';
}

function api_change_email(token, new_email){
  var ctx = page_context(token);
  new_email = String(new_email || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(new_email)) throw new Error('That does not look like an email address.');
  var taken = identity_rows(ctx.constants).rows.some(function(r){ return r.email.toLowerCase() === new_email.toLowerCase(); });
  if (taken) throw new Error('That address is already registered.');
  var code = Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put('email:' + code, JSON.stringify({id: ctx.me.id, email: new_email}), 6 * 3600);
  send_mail(new_email, 'Confirm your new email for the tea system', [
    'Hi ' + ctx.me.name + ', please confirm that you want the Gatsby tea system to use this address from now on.',
    {link: 'Confirm this address', url: page_link(ctx.settings, {confirm: code})},
    'The link works for 6 hours. If you did not ask for this, just ignore this email.'
  ], ctx.constants);
  return 'We sent a confirmation link to ' + new_email + '. Your address changes once you click it.';
}

function api_confirm_email(code){
  var raw = CacheService.getScriptCache().get('email:' + code);
  if (!raw) throw new Error('This confirmation link has expired or was already used.');
  var req = JSON.parse(raw);
  var constants = get_global_constants();
  var ident = identity_rows(constants, true);
  var mine = ident.rows.filter(function(r){ return r.id === req.id; })[0];
  if (!mine) throw new Error('Your entry could not be found. Please ask the tea tsar.');
  var old_email = mine.email;
  ident.sheet.getRange(mine.row, 3).setValue(req.email);
  identity_changed();
  CacheService.getScriptCache().remove('email:' + code);
  CacheService.getScriptCache().remove(PEOPLE_CACHE_KEY);
  var person = load_people(constants)[req.id];
  if (person) list_todo(list_moves(list_person(person, {email: old_email}), list_person(person, {email: req.email})), constants, person.name + ' changed their address on their tea page.');
  if (old_email && old_email.toLowerCase() !== req.email.toLowerCase()){
    send_mail(old_email, 'Your tea system email was changed', ['The Gatsby tea system now uses ' + req.email + ' for you instead of this address. If this was not you, reply to this email.'], constants, {reply_to: constants['admin_email']});
  }
  return 'Done: the tea system now uses ' + req.email + '. Your personal link stays the same.';
}

// The tea page's sign-in, with or without the unit key: everyone registered, by name (the Rotas site's sign-in page
// lists the same names publicly), and the link goes only to the chosen person's registered address, which the answer
// shows half hidden. Limited to 3 links per person per 6 hours and 40 per hour overall, so nobody can flood inboxes.
// key: no longer needed (links in old emails still send it); leaving by name still needs it (Leave.js).
function api_link_people(key){
  var constants = get_global_constants();
  var people = load_people(constants);
  return identity_rows(constants).rows
    .filter(function(r){ return r.id && r.email && people[r.id] && people[r.id].active; })
    .map(function(r){ return {id: r.id, name: people[r.id].name || r.name}; })
    .sort(function(a, b){ return a.name.localeCompare(b.name); });
}

function api_request_link(key, person_id){
  return send_personal_link(person_id, 'Your tea page', page_link_blocks);
}

// the browser-tab icon of the tea page (setting FAVICON_URL), '' if none
function api_page_icon(){
  return get_settings().FAVICON_URL || '';
}

// The page without the unit key (e.g. its bare public address): you type your registered address
// and your link goes there. The answer is the same whether or not the address is registered, so it reveals
// nobody; the usual rate limits apply.
const LINK_BY_EMAIL_REPLY = 'If this address is registered, your link is on its way. Check your inbox (and spam). Nothing after a few minutes? Ask the tea tsar.';

function api_request_link_by_email(email){
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('That does not look like an email address.');
  var constants = get_global_constants();
  var people = load_people(constants);
  var row = identity_rows(constants).rows.filter(function(r){ return r.email && r.email.toLowerCase() === email && people[r.id] && people[r.id].active; })[0];
  if (row){
    try { send_personal_link(row.id, 'Your tea page', page_link_blocks); }
    catch (err) { Logger.log('link by email: ' + err); }
  }
  return LINK_BY_EMAIL_REPLY;
}

// emails the chosen person (only ever to their registered address) a mail built around their personal link;
// rate-limited, as anyone can ask
function send_personal_link(person_id, subject, make_blocks){
  person_id = normalise_id(String(person_id || '').trim());
  if (!/^[0-9a-f]{32}$/.test(person_id)) throw new Error('Please pick your name.');
  var used = link_quota(person_id);
  var constants = get_global_constants();
  var find = function(){ return identity_rows(constants).rows.filter(function(r){ return r.id === person_id; })[0]; };
  var row = find();
  if (!row || !row.email) throw new Error('There is no registered email for this name. Please ask the tea tsar.');
  if (!row.token){
    ensure_tokens(constants);
    row = find();
  }
  used();
  send_mail(row.email, subject, make_blocks(personal_link(row.token, get_settings())), constants);
  return 'Sent to ' + mask_email(row.email) + '. Check your inbox (and spam).';
}

// Anyone can ask for links, so at most 3 per person in 6 hours and 40 an hour in all. Throws when used up;
// else returns the function that counts this one (call it once the link is about to go out).
function link_quota(id){
  var cache = CacheService.getScriptCache();
  var total = Number(cache.get('linkreq:all') || 0);
  if (total >= 40) throw new Error('Too many links were requested in the last hour. Please try again later.');
  var key = 'linkreq:' + id;
  var count = Number(cache.get(key) || 0);
  if (count >= 3) throw new Error('Your link was already sent several times today. Please check your inbox (and spam).');
  return function(){
    cache.put(key, String(count + 1), 6 * 3600);
    cache.put('linkreq:all', String(total + 1), 3600);
  };
}

// "ada.lovelace@ucl.ac.uk" -> "ad•••e@u•••.ac.uk"
function mask_email(email){
  var at = String(email).lastIndexOf('@');
  if (at < 1) return '•••';
  var local = email.slice(0, at), domain = email.slice(at + 1);
  var shown = local.length <= 2 ? local.charAt(0) + '•••' : local.slice(0, 2) + '•••' + (local.length > 4 ? local.slice(-1) : '');
  var dot = domain.indexOf('.');
  return shown + '@' + domain.charAt(0) + '•••' + (dot > 0 ? domain.slice(dot) : '');
}

// ---- helpers ----

function is_organiser(ctx, rota){
  var email = ctx.me_identity.email.toLowerCase();
  var admin = String(ctx.constants[ROTAS[rota].admin] || '').toLowerCase();
  var tsar = String(ctx.constants['admin_email'] || '').toLowerCase();
  return email !== '' && (email === admin || email === tsar);
}

function away_sheet(person){
  if (!person.away_sheet) throw new Error('You do not have an away-dates sheet yet. Please ask the tea tsar.');
  return SpreadsheetApp.openByUrl(person.away_sheet).getSheets()[0];
}

// upcoming away ranges from the person's sheet (columns B from, C to, D reason, from row 2)
function read_away(person){
  var today = start_of_today();
  var out = [];
  if (person.away_sheet){
    try {
      var sheet = away_sheet(person);
      var last = sheet.getLastRow();
      if (last >= 2){
        out = sheet.getRange(2, 2, last - 1, 3).getValues().map(function(r, i){
          var f = to_date(r[0]), t = to_date(r[1]);
          return f && t ? {row: i + 2, from: fmt_iso_date(f), to: fmt_iso_date(t), label: fmt_day(f) + ' – ' + fmt_day(t), reason: String(r[2]), past: t < today} : null;
        }).filter(function(a){ return a && !a.past; });
      }
    } catch (e) { /* unreadable sheet: show nothing from it */ }
  }
  return out.sort(function(a, b){ return a.from < b.from ? -1 : 1; });
}

function to_date(v){
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (v === '' || v === null) return null;
  var d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function parse_iso_date(s){
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

// rich text in pieces of at most 2000 characters, the format the rota data kept from Notion
function chunk_text(s){
  var out = [];
  for (var i = 0; i < s.length; i += 1900) out.push({text: {content: s.slice(i, i + 1900)}});
  return out;
}

// The address is also written out in full: UCL's (Microsoft) mail filter distrusts links that hide behind a button.
function page_link_blocks(url){
  return [
    'You asked for your link on the Gatsby tea page. It opens your personal page, where you can swap your slots, add your talk title and set your away dates.',
    {link: 'Open my tea page', url: url},
    'Or copy this address into your browser: ' + url,
    'Bookmark it and keep it to yourself: anyone with it can act as you in the tea system. If you did not ask for it, you can ignore this email.'
  ];
}
