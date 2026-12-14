// Hourly: keeps the gatsby.tea calendar and the rota data (the site) in step for the rotas in SYNC_TYPES.
//
// For every slot it remembers what the calendar title and the slot's people looked like last time
// (Script Properties, "state:<event id>"), so it can tell who changed what:
//   - only the slot changed      -> rewrite the calendar title (future slots only)
//   - only the calendar changed  -> someone edited the event by hand: names that match registered people
//                                   are recorded in the slot; an unknown presenter in a journal club is a
//                                   guest speaker; anything unclear goes to the tea tsar
//   - both changed and disagree  -> ask the organiser
// A talk or just tea whose event is deleted, or renamed to "… CANCELLED" (a talk: or to "JUST TEA: …"), by hand is
// recorded as cancelled (see cancel_slot); a deleted event must still be gone an hour later, so a calendar hiccup
// can't cancel it. One renamed to a leaving tea ("Leaving Tea - Ada Lovelace") becomes one (see sync_to_leaving_tea).
// Slots titled "Cancelled" are otherwise left alone, except that a cancelled talk or just tea whose event is
// renamed back to a normal title is put back on (see sync_cancelled_row).
// A talk title or description edited on the site rewrites the event description (future slots, and only
// when the slot's text changed since last time, so text typed into the calendar is otherwise left alone).
// Confirmed future slots without an event get one (same title / description as the finalizing scripts).
// For the rotas in INVITE_TYPES the people on duty are the event's guests (see Invites.js). Upcoming talks
// without a location get the unit's Zoom link as their location.
// The first run for a rota only takes stock: nothing is changed and nobody is emailed; what it found
// is in the log. Rotas outside LIVE_TYPES (or everything while DRY_RUN is on) are only reported.

const STATE_PREFIX = 'state:';
const REPORTED_PREFIX = 'reported:';
const BASELINE_PREFIX = 'baseline:';
const NO_EVENT_PREFIX = 'noevent:';

function run_sync(){
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30 * 1000)) return;
  timing_start('sync');   // Timing.js
  var constants = get_global_constants();
  tick('constants');
  try {
    var ctx = make_context(constants, get_settings());
    tick('context');
    try { ensure_newcomer_prop(constants); } catch (err) { Logger.log('Newcomer exemptions: ' + err); }   // once (People.js); never stops the sync
    maybe_go_live(ctx);
    sync_all(ctx);
    if (!ctx.settings.dry_run) remind_swap_requests(ctx);
    tick('swap reminders');
    slides_hourly(ctx);   // the emails after talks and the replies with slides (Slides.js); never stops the sync
    site_refresh(constants);
    clear_failures('Calendar sync');
  } catch (err) {
    notify_error('Calendar sync', err, constants, 3);
    throw err;
  } finally {
    lock.releaseLock();
  }
  try { site_photos(true); } catch (err) { Logger.log('Could not refresh the site photos: ' + err); }   // up to a minute, so not under the lock
  tick('photos');
}

// GO_LIVE_ON: a scheduled end of the dry run, so the organiser can watch the digests for a few days first
function maybe_go_live(ctx){
  var s = ctx.settings;
  if (!s.dry_run || !s.GO_LIVE_ON) return;
  var m = String(s.GO_LIVE_ON).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  var date = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s.GO_LIVE_ON);
  if (isNaN(date.getTime()) || start_of_today() < date) return;
  set_setting('DRY_RUN', 'FALSE');
  set_setting('GO_LIVE_ON', '');
  ctx.settings = get_settings();
  log_row(ctx, 'sync', '', null, 'went live', 'scheduled by GO_LIVE_ON');   // no email: nothing to do
}

function make_context(constants, settings){
  var people = load_people(constants);
  var schema = notion_get_database(constants['notion_talk_db_id'], constants);
  return {
    constants: constants,
    settings: settings,
    people: people,
    cal: CalendarApp.getCalendarById(constants['google_calendar_id']),
    has_guest_prop: GUEST_PROP in schema.properties,
    log: ensure_log_sheet()
  };
}

function sync_all(ctx){
  var props = PropertiesService.getScriptProperties();
  var today = start_of_today();
  var from = add_days(today, -ctx.settings.lookback_days);
  var findings = [];
  var mismatches = [];
  var links = 0;
  ctx.deleted_events = recently_deleted_events(ctx);
  tick('deleted events');
  ctx.attendees = !ctx.settings.dry_run && ctx.settings.invite_types.length ? load_attendees(ctx) : null;
  tick('guests');
  ctx.settings.sync_types.forEach(function(type){
    ctx.baseline = !props.getProperty(BASELINE_PREFIX + type);
    ctx.no_event = JSON.parse(props.getProperty(NO_EVENT_PREFIX + type) || '[]');
    var no_event_now = [];
    var rows = load_rows(type, from, null, ctx);
    tick(type + ' read ' + rows.length);
    rows.forEach(function(row){
      var r = sync_row(row, ctx, today);
      if (r.finding){
        if (ctx.baseline) r.finding.silent = true;
        findings.push(r.finding);
      }
      if (r.mismatch) mismatches.push(r.mismatch);
      if (r.links_updated) links++;
      if (r.no_event) no_event_now.push(row.id);
    });
    // slots that had no event when we first looked are left alone (they may be deliberate)
    props.setProperty(NO_EVENT_PREFIX + type, JSON.stringify(ctx.baseline ? no_event_now : ctx.no_event.filter(function(id){ return no_event_now.indexOf(id) >= 0; })));
    if (ctx.baseline){
      props.setProperty(BASELINE_PREFIX + type, String(Date.now()));
      log_row(ctx, 'sync', type, null, 'first look', 'took stock without changing anything');
    }
    tick(type + ' synced');
  });
  ctx.baseline = false;
  remove_off_calendar_events(ctx, today);
  tick('off-calendar events');
  write_mismatches(mismatches, ctx);
  report_findings(findings, ctx);
  tick('report');
  if (findings.length > 0 || links > 0) log_row(ctx, 'sync', '', null, 'run', findings.length + ' findings, ' + mismatches.length + ' open mismatches, ' + links + ' event descriptions with new or updated links');
  prune_state(add_days(from, -30));
  prune_invite_state(today);
  tick('prune');
}

function sync_row(row, ctx, today){
  var out = {};
  if (is_tentative(row)) return out;
  if (is_cancelled_title(row.title)) return sync_cancelled_row(row, ctx, today);
  if (!on_calendar(row.type)) return out;   // see remove_off_calendar_events
  var future = row.start.getTime() >= today.getTime();
  if (!row.gcal_id){
    if (!future) return out;
    if (ctx.baseline || ctx.no_event.indexOf(row.id) >= 0){
      out.no_event = true;
      out.mismatch = {row: row, actual: '(no calendar event)', expected: format_title(row, ctx.people)};
      if (ctx.baseline) out.finding = finding(row, 'missing_event', 'This confirmed slot has no calendar event. It was like this when the bot first looked, so it was left alone.', false);
      return out;
    }
    var created = act(ctx, row, 'create_event', format_title(row, ctx.people), function(){ create_event(row, ctx); });
    if (!created) out.finding = finding(row, 'missing_event', 'This confirmed slot has no calendar event; the bot would create one.', false);
    return out;
  }
  var event = ctx.cal.getEventById(row.gcal_id);
  if (!event || (ctx.deleted_events || {})[event_key(row.gcal_id)]){
    var known = load_state(row.gcal_id);
    if (future && known && !ctx.baseline && CALENDAR_CANCEL_TYPES.indexOf(row.type) >= 0){
      if (!known.gone){
        known.gone = Date.now();  // look again next hour before acting
        save_state(row.gcal_id, known);
        return out;
      }
      if (!act(ctx, row, 'cancel_from_calendar', 'event deleted', function(){ cancel_slot(row, ctx, {source: 'deleted'}); })){
        out.finding = finding(row, 'deleted_event', 'The calendar event was deleted, so the bot would record this slot as cancelled.', false);
      }
      return out;
    }
    if (future) out.finding = finding(row, 'missing_event', 'The calendar event for this slot no longer exists. Was it deleted by hand? (The bot does not recreate deleted events.)', false);
    return out;
  }
  var expected = format_title(row, ctx.people);
  if (expected === null) return out;
  var actual = event.getTitle();
  var fingerprint = notion_fingerprint(row);
  var prev = load_state(row.gcal_id);
  var parsed = parse_title(actual, row.type);

  if (future && prev && !ctx.baseline && LEAVING_FROM_TYPES.indexOf(row.type) >= 0 && is_leaving_title(actual)){
    return sync_to_leaving_tea(row, event, actual, ctx);
  }

  var just_tea_now = JUST_TEA_FROM_TYPES.indexOf(row.type) >= 0 && is_just_tea_title(actual);
  if ((is_cancelled_title(actual) || just_tea_now) && future && prev && prev.t !== actual && !ctx.baseline &&
      CALENDAR_CANCEL_TYPES.indexOf(row.type) >= 0 && (row.type === 'Just Tea' ? row.tea_ids.length : row.presenter_ids.length || row.guest)){
    if (!act(ctx, row, 'cancel_from_calendar', actual, function(){ cancel_slot(row, ctx, {source: 'renamed'}); })){
      out.finding = finding(row, 'renamed_cancelled', 'The event was renamed to "' + actual + '", so the bot would record this slot as cancelled.', false);
      save_state(row.gcal_id, Object.assign({}, prev, {t: actual}));
    }
    return out;
  }

  // a slot titled as an upgrade talk on the site: its event gets the upgrade label, whoever made it (the names agree)
  if (future && !ctx.baseline && actual !== expected && is_upgrade(row) && !/^\s*UPGRADE\s+TALK\b/i.test(actual) && !is_cancelled_title(actual) &&
      parsed && titles_agree(parsed, row, ctx.people)){
    if (act(ctx, row, 'update_calendar', actual + ' -> ' + expected, function(){ event.setTitle(expected); })) actual = expected;
  }
  if (actual !== expected && !is_cancelled_title(actual) && !(parsed && titles_agree(parsed, row, ctx.people))){
    var res = classify_difference(row, event, actual, expected, parsed, prev, fingerprint, ctx, future);
    out.finding = res.finding;
    out.mismatch = res.mismatch;
    actual = res.actual_after;
    fingerprint = res.fingerprint_after;
  }
  var text = notion_text_fingerprint(row);
  if (future && prev && prev.x !== undefined && prev.x !== text){
    var description = event_description(row, ctx);
    if (strip_links(event.getDescription() || '') !== description){
      out.text_updated = act(ctx, row, 'text_from_notion', 'title / description edited on the site', function(){ event.setDescription(description); });
    }
  }
  if (future && ctx.settings.links_in_events){
    out.links_updated = ensure_links(event, row, ctx);
  }
  if (future && is_live(ctx, row.type) && !ctx.baseline) out.zoom_added = ensure_zoom_location(event, row, ctx);
  var guests = future && ctx.attendees && invites_on(ctx, row.type) ? ctx.attendees[event_key(row.gcal_id)] : null;
  if (guests){
    try { out.invites = sync_invites(row, ctx, guests); }
    catch (err) { log_row(ctx, 'sync', row.type, row.start, 'invitations failed', String(err)); }
  }
  if (!prev || prev.t !== actual || prev.n !== fingerprint || prev.x !== text || prev.gone) save_state(row.gcal_id, {t: actual, n: fingerprint, d: row.start.getTime(), x: text});
  return out;
}

function classify_difference(row, event, actual, expected, parsed, prev, fingerprint, ctx, future){
  var res = {actual_after: actual, fingerprint_after: fingerprint, mismatch: {row: row, actual: actual, expected: expected}};
  var notion_says = expected;
  var notion_changed = prev && prev.n !== fingerprint;
  var cal_changed = prev && prev.t !== actual;

  if (prev && !notion_changed && !cal_changed){
    return res;  // known and already reported; stays on the Mismatches tab
  }

  if (prev && notion_changed && !cal_changed){
    if (!future || ctx.baseline) return res;
    var title = keep_label(actual, expected, row.type);
    var done = act(ctx, row, 'update_calendar', actual + ' -> ' + title, function(){ event.setTitle(title); });
    if (done){
      res.actual_after = title;
      res.mismatch = null;
      return res;  // the normal effect of editing on the site: nothing to report
    }
    res.finding = finding(row, 'calendar_updated', 'The slot was edited on the site, so the calendar title would be updated to "' + expected + '".', false);
    return res;
  }

  if (prev && notion_changed && cal_changed){
    res.finding = finding(row, 'conflict', 'Both the site and the calendar were edited since the last check, and they disagree (calendar: "' + actual + '", site: "' + expected + '"). Please fix one of them by hand.', false);
    return res;
  }

  // the calendar was edited by hand, or this is the first time we see the slot
  var first_seen = !prev || ctx.baseline;
  var predates = ' This was already the case when the bot first looked, so nothing was changed.';
  if (!parsed){
    res.finding = finding(row, 'unrecognised', 'The calendar title "' + actual + '" does not follow the usual format, so I left it alone. The site says "' + expected + '".', false);
    return res;
  }

  var names = read_title_names(parsed, row, ctx, GUEST_TYPES);
  var plan = names.plan, unsure = names.unsure, unknown = names.unknown, guest = names.guest, notes = names.notes;
  var where = 'The calendar says "' + actual + '", but the site says "' + notion_says + '".';

  if (unsure.length){
    res.finding = finding(row, 'uncertain_match', where + ' I could not tell for sure who is meant: ' + unsure.join('; ') + '. Nothing was changed. Please record the right person on the site.', false);
    res.finding.alert_tsar = true;
    return res;
  }
  if (unknown.length){
    res.finding = finding(row, 'unknown_person', where + ' ' + unknown.join(', ') + (unknown.length === 1 ? ' is' : ' are') + ' not in the People database, so I left it alone.', false);
    return res;
  }
  if (first_seen){
    res.finding = finding(row, guest ? 'guest_suggested' : 'swap_suggested', where + predates, false);
    return res;
  }

  var props = {};
  var old_ids = {Presenter: row.presenter_ids.slice(), Tea: row.tea_ids.slice()};
  Object.keys(plan).forEach(function(role){
    props[role] = {relation: plan[role].map(function(id){ return {id: hyphenate_id(id)}; })};
  });
  if (plan.Presenter && ctx.has_guest_prop && row.guest) props[GUEST_PROP] = {rich_text: []};
  if (guest){
    if (!ctx.has_guest_prop){
      res.finding = finding(row, 'guest_suggested', where + ' "' + guest + '" looks like a guest speaker, but the rota data has no "' + GUEST_PROP + '" field, so nothing was changed.', false);
      return res;
    }
    props[GUEST_PROP] = {rich_text: [{text: {content: guest}}]};
    props['Presenter'] = {relation: []};
  }
  var done = act(ctx, row, guest ? 'guest_from_calendar' : 'swap_from_calendar', notion_says + ' -> ' + actual, function(){ notion_patch_page(row.id, props, ctx.constants); });
  if (!done){
    res.finding = finding(row, guest ? 'guest_from_calendar' : 'swap_from_calendar', where + ' The event was edited by hand, so the bot would record this on the site.', false);
    return res;
  }
  if (plan.Presenter){ row.presenter_ids = plan.Presenter; row.guest = ''; }
  if (plan.Tea) row.tea_ids = plan.Tea;
  if (guest){ row.guest = guest; row.presenter_ids = []; }
  res.fingerprint_after = notion_fingerprint(row);
  res.mismatch = null;
  var edit = calendar_edit_text(event, actual);
  if (guest) notify_guest_from_calendar(row, old_ids.Presenter, edit, ctx);
  else notify_swap_from_calendar(row, old_ids, plan, notes, edit, ctx);
  return res;
}

// Upcoming slots of rotas that are no longer on the calendar (OFF_CALENDAR_TYPES) lose their events; past
// events stay as they were. Whatever SYNC_TYPES says.
function remove_off_calendar_events(ctx, today){
  if (ctx.settings.dry_run) return 0;
  var n = 0;
  OFF_CALENDAR_TYPES.forEach(function(type){
    load_rows(type, add_days(today, -6), null, ctx).forEach(function(row){
      var end = row.end || row.start;
      if (!row.gcal_id || end.getTime() < today.getTime()) return;
      site_delete_event(row.gcal_id, ctx.constants);
      notion_patch_page(row.id, {'GCal ID': {rich_text: []}}, ctx.constants);
      log_row(ctx, 'sync', row.type, row.start, 'removed event', type + ' is not on the calendar any more');
      n++;
    });
  });
  return n;
}

// Who a calendar title names, for the roles where it differs from the slot: {plan: {role: [ids]}, guest,
// unsure: [...], unknown: [...], notes: [...]}. An unknown presenter is a guest speaker (not on the rotas) in guest_types.
function read_title_names(parsed, row, ctx, guest_types){
  var out = {plan: {}, guest: null, unsure: [], unknown: [], notes: []};
  Object.keys(parsed.roles).filter(function(role){
    return !same_names(parsed.roles[role], notion_role_names(row, role, ctx.people));
  }).forEach(function(role){
    var typed = parsed.roles[role];
    var matches = typed.map(function(n){ return {typed: n, m: match_name(n, ctx.people)}; });
    matches.filter(function(x){ return x.m.status === 'uncertain'; }).forEach(function(x){
      out.unsure.push('"' + x.typed + '" could be ' + x.m.candidates.map(function(c){ return c.person.name + (c.person.active ? '' : ' (inactive)'); }).join(' or '));
    });
    var none = matches.filter(function(x){ return x.m.status === 'none'; });
    var hits = matches.filter(function(x){ return x.m.status === 'match'; });
    hits.forEach(function(x){
      if (normalise_name(x.typed) !== normalise_name(x.m.person.name)) out.notes.push('"' + x.typed + '" was read as ' + x.m.person.name + '.');
    });
    if (none.length && !hits.length && role === 'Presenter' && guest_types.indexOf(row.type) >= 0 && typed.length === none.length){
      out.guest = typed.join(', ');
    } else if (none.length){
      none.forEach(function(x){ out.unknown.push('"' + x.typed + '"'); });
    } else {
      out.plan[role] = hits.map(function(x){ return x.m.person.id; });
    }
  });
  return out;
}

// A cancelled talk or just tea whose calendar event someone renamed back to a normal title since the bot last
// wrote it ("TEA TALK: Ada Lovelace TEA: …"; e.g. a visitor takes over the slot): the slot is put back on with the
// people the title names (an unknown speaker is a guest), loses its "Cancelled" title, and text typed into the
// event is kept as the slot's description (so the bot doesn't overwrite it later). The people now presenting
// (or the organiser) get an email. Names the bot can't place go to the tea tsar; the slot then stays cancelled.
function sync_cancelled_row(row, ctx, today){
  var out = {};
  if (!row.gcal_id || ctx.baseline || CALENDAR_CANCEL_TYPES.indexOf(row.type) < 0) return out;
  if (row.start.getTime() < today.getTime()) return out;
  var just_tea = row.type === 'Just Tea';
  if (just_tea ? row.tea_ids.length : (row.presenter_ids.length || row.guest)) return out;
  var event = ctx.cal.getEventById(row.gcal_id);
  if (!event || (ctx.deleted_events || {})[event_key(row.gcal_id)]) return out;
  var actual = event.getTitle();
  var prev = load_state(row.gcal_id);
  if (!prev || prev.t === actual) return out;
  if (LEAVING_FROM_TYPES.indexOf(row.type) >= 0 && is_leaving_title(actual)) return sync_to_leaving_tea(row, event, actual, ctx);
  if (is_cancelled_title(actual) || (JUST_TEA_FROM_TYPES.indexOf(row.type) >= 0 && is_just_tea_title(actual))) return out;  // still off
  var where = 'This ' + row.type + ' is cancelled on the site, but its calendar event has been renamed to "' + actual + '".';
  var parsed = parse_title(actual, row.type);
  if (!parsed){
    out.finding = finding(row, 'unrecognised', where + ' The bot could not read that title, so the slot stays cancelled. If it is back on, please put the people back on the site and remove "Cancelled" from its title.', false);
    return out;
  }
  var names = read_title_names(parsed, row, ctx, PRESENTER_TYPES);
  if (names.unsure.length || names.unknown.length){
    out.finding = finding(row, names.unsure.length ? 'uncertain_match' : 'unknown_person', where + ' ' +
      (names.unsure.length ? 'I could not tell for sure who is meant: ' + names.unsure.join('; ') : names.unknown.join(', ') + (names.unknown.length === 1 ? ' is' : ' are') + ' not on the People list') +
      ', so the slot stays cancelled. If it is back on, please put the right people back on the site and remove "Cancelled" from its title.', false);
    out.finding.alert_tsar = true;
    return out;
  }
  if (just_tea ? !names.plan.Tea : !(names.plan.Presenter || names.guest)) return out;  // renamed, but still nobody on it
  if (names.guest && !ctx.has_guest_prop) return out;

  var extra = hand_typed_text(event.getDescription() || '', row, ctx);
  var description = [row.description, extra].filter(Boolean).join('\n\n').slice(0, 4000);
  var props = {'Title': {title: []}};
  Object.keys(names.plan).forEach(function(role){
    props[role] = {relation: names.plan[role].map(function(id){ return {id: hyphenate_id(id)}; })};
  });
  if (names.guest) props[GUEST_PROP] = {rich_text: [{text: {content: names.guest}}]};
  if (description !== (row.description || '')) props['Description'] = {rich_text: chunk_text(description)};
  if (!act(ctx, row, 'reinstate_from_calendar', actual, function(){ notion_patch_page(row.id, props, ctx.constants); })){
    out.finding = finding(row, 'reinstate_from_calendar', where + ' The bot would put it back on the site with the people the title names.', false);
    return out;
  }
  row.title = '';
  if (names.plan.Presenter) row.presenter_ids = names.plan.Presenter;
  if (names.plan.Tea) row.tea_ids = names.plan.Tea;
  if (names.guest) row.guest = names.guest;
  row.description = description;
  event.setDescription(event_description(row, ctx));
  if (ctx.settings.links_in_events) ensure_links(event, row, ctx);
  save_state(row.gcal_id, {t: actual, n: notion_fingerprint(row), d: row.start.getTime(), x: notion_text_fingerprint(row)});
  notify_reinstated(row, actual, names.notes, ctx);
  return out;
}

// A talk or just tea (cancelled or not) whose calendar event someone renamed to a leaving tea ("Leaving Tea - Ada
// Lovelace", see is_leaving_title) becomes a Leaving Tea for the person the title names; a name that is not on the
// People list is kept as typed (Guest speaker field). Nobody is on tea duty for a leaving tea (everyone brings
// something), so the tea people come off too. The times follow the event, and the talk's title and description on
// the site are cleared (they were the talk's); text typed into the event stays. The presenter and the tea people keep
// their turn and get one email (the organiser only if none of them could be told); the person leaving does not (it
// may be a surprise). Names the bot can't place go to the tea tsar.
function sync_to_leaving_tea(row, event, actual, ctx){
  var out = {};
  var where = 'The calendar event of this ' + row.type + ' has been renamed to "' + actual + '"';
  var parsed = parse_leaving_title(actual);
  if (!parsed){
    out.finding = finding(row, 'unrecognised', where + ', which looks like a leaving tea, but the bot could not tell who is leaving, so it left the slot alone. If it is a leaving tea now, please change the slot on the site.', false);
    return out;
  }
  var names = read_title_names(parsed, Object.assign({}, row, {type: 'Leaving Tea', presenter_ids: [], guest: ''}), ctx, ['Leaving Tea']);
  if (names.unsure.length || names.unknown.length){
    out.finding = finding(row, names.unsure.length ? 'uncertain_match' : 'unknown_person', where + ', so it looks like a leaving tea now. ' +
      (names.unsure.length ? 'I could not tell for sure who is meant: ' + names.unsure.join('; ') : names.unknown.join(', ') + (names.unknown.length === 1 ? ' is' : ' are') + ' not on the People list') +
      ', so nothing was changed. Please make it a leaving tea on the site with the right people.', false);
    out.finding.alert_tsar = true;
    return out;
  }
  if (names.guest && !ctx.has_guest_prop) return out;

  var was = {type: row.type, presenter_ids: row.presenter_ids.slice(), tea_ids: row.tea_ids.slice(), guest: row.guest, title: is_cancelled_title(row.title) ? '' : row.title};
  var leaving = names.plan.Presenter || [];
  var rel = function(ids){ return {relation: ids.map(function(id){ return {id: hyphenate_id(id)}; })}; };
  var props = {'Type': {select: {name: 'Leaving Tea'}}, 'Title': {title: []}, 'Presenter': rel(leaving)};
  if (row.tea_ids.length) props['Tea'] = rel([]);
  if (row.description) props['Description'] = {rich_text: []};
  if (ctx.has_guest_prop) props[GUEST_PROP] = {rich_text: names.guest ? [{text: {content: names.guest}}] : []};
  var start = event.getStartTime(), end = event.getEndTime();
  var same_day = fmt_iso_date(start) === fmt_iso_date(row.start);
  if (same_day && (start.getTime() !== row.start.getTime() || !row.end || end.getTime() !== row.end.getTime())){
    var iso = function(d){ return Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm:ssXXX"); };
    props['Date'] = {date: {start: iso(start), end: iso(end)}};
  }
  if (!act(ctx, row, 'leaving_tea_from_calendar', row.type + ' -> ' + actual, function(){ notion_patch_page(row.id, props, ctx.constants); })){
    out.finding = finding(row, 'leaving_tea_from_calendar', where + ', so the bot would record the slot as a leaving tea.', false);
    return out;
  }
  row.type = 'Leaving Tea';
  row.title = '';
  row.description = '';
  row.presenter_ids = leaving;
  row.guest = names.guest || '';
  row.tea_ids = [];
  if (props['Date']){ row.start = start; row.end = end; }
  save_state(row.gcal_id, {t: actual, n: notion_fingerprint(row), d: row.start.getTime(), x: notion_text_fingerprint(row)});
  var bumped = was.presenter_ids.concat(was.tea_ids);
  try { uninvite(Object.assign({}, row, {type: was.type}), bumped, ctx); } catch (err) { Logger.log('Could not update the guests: ' + err); }
  notify_leaving_tea(row, was, actual, names.notes, ctx);
  return out;
}

function notify_leaving_tea(row, was, actual, notes, ctx){
  var admin = admin_email_for_type(was.type, ctx.constants);
  var leaving_ids = row.presenter_ids;
  var ids = was.presenter_ids.concat(was.tea_ids)
    .filter(function(id, i, a){ return a.indexOf(id) === i && leaving_ids.indexOf(id) < 0; });
  var to = emails_of(ids, ctx.people);
  var talk = was.type === 'Just Tea' ? 'just tea' : was.type.toLowerCase();
  var speaker = was.guest || mail_names(was.presenter_ids, ctx.people).join(', ');
  var table = [['Slot', fmt_day(row.start) + ', ' + fmt_time(row.start) + (row.end ? '–' + fmt_time(row.end) : '') + ', Leaving Tea'],
               ['Leaving', row.guest || names_of(leaving_ids, ctx.people).join(', ') || '–']];
  if (speaker) table.push(['Talk', speaker + ' (makes way for the leaving tea)']);
  table.push(['Tea', 'Everyone brings something' + (was.tea_ids.length ? ' (' + mail_names(was.tea_ids, ctx.people).join(', ') + ' no longer on tea duty)' : '')]);
  var blocks = ['The calendar event for this ' + talk + ' was renamed to "' + actual + '", so the bot has made the slot a leaving tea on the site.', {table: table}];
  var first = mail_names(was.presenter_ids.concat(was.tea_ids), ctx.people);
  if (first.length) blocks.push(first.join(' and ') + (first.length === 1 ? ' keeps their turn' : ' keep their turns') + ' and will be scheduled again soon.');
  if (was.title) blocks.push('The talk\'s title, "' + was.title + '", is no longer on the site; please add it again once the talk has a new date.');
  if (notes.length) blocks.push(notes.join(' '));
  blocks.push('If this is wrong, just reply to this email.');
  var subject = with_emoji(row, 'presenter', 'The ' + talk + ' on ' + fmt_day(row.start) + ' is a leaving tea now');
  if (!ids.length) return;   // nobody was on it
  if (!to.length) blocks.push('None of them has a registered email, so they were not told.');
  send_mail(to.length ? to.join(',') : admin, subject, blocks, ctx.constants, {reply_to: admin, as: to.length ? undefined : was.type});
}

// What people typed into an event's description besides the bot's own lines (Title / Zoom Link / Description
// and the link footer), as plain text.
function hand_typed_text(desc, row, ctx){
  var s = strip_links(desc);
  if (/<(br|p|div|a|span|b|i|u|ul|li)\b/i.test(s)){
    s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  }
  var ours = event_description(row, ctx);
  if (s.indexOf(ours) === 0) s = s.slice(ours.length);
  else s = s.replace(/^Title: .*$/m, '').replace(/^Zoom Link: .*$/m, '');
  return s.replace(/^\s+|\s+$/g, '');
}

function notify_reinstated(row, actual, notes, ctx){
  var admin = admin_email_for_type(row.type, ctx.constants);
  var just_tea = row.type === 'Just Tea';
  var to = emails_of(just_tea ? row.tea_ids : row.presenter_ids, ctx.people);
  var table = [['Slot', fmt_day(row.start) + ', ' + fmt_time(row.start) + ', ' + row.type]];
  if (!just_tea) table.push([row.guest ? 'Guest speaker' : 'Presenter', row.guest || mail_names(row.presenter_ids, ctx.people).join(', ')]);
  table.push(['Tea', mail_names(row.tea_ids, ctx.people).join(', ') || '–']);
  var blocks = ['This ' + (just_tea ? 'just tea' : row.type) + ' had been cancelled, but its calendar event has been renamed to "' + actual + '", so the bot has put it back on the site.', {table: table}];
  if (notes.length) blocks.push(notes.join(' '));
  if (row.description) blocks.push('Text typed into the calendar event is now the slot\'s description on the site.');
  blocks.push('If this is wrong, just reply to this email.');
  var ids = just_tea ? row.tea_ids : row.presenter_ids;
  if (!ids.length) return;   // a guest speaker: whoever renamed the event knows
  if (!to.length) blocks.push('They have no registered email, so they were not told.');
  send_mail(to.length ? to.join(',') : admin, row.type + ' back on for ' + fmt_day(row.start), blocks, ctx.constants, {reply_to: admin, as: to.length ? undefined : row.type});
}

// runs fn if the bot may write for this rota (and this is not a rota's first look); logs either way
function act(ctx, row, action, detail, fn){
  if (!is_live(ctx, row.type) || ctx.baseline){
    log_row(ctx, 'sync', row.type, row.start, 'would ' + action, detail);
    return false;
  }
  fn();
  log_row(ctx, 'sync', row.type, row.start, action, detail);
  return true;
}

function finding(row, kind, text, done){
  return {row: row, kind: kind, text: text, done: done};
}

function report_findings(findings, ctx){
  var props = PropertiesService.getScriptProperties();
  var fresh = findings.filter(function(f){
    var key = REPORTED_PREFIX + digest(f.kind + '|' + f.row.id + '|' + f.text);
    if (props.getProperty(key)) return false;
    props.setProperty(key, String(Date.now()));
    return true;
  });
  fresh.forEach(function(f){ log_row(ctx, 'sync', f.row.type, f.row.start, 'finding: ' + f.kind + (f.silent ? ' (not emailed)' : ''), f.text); });

  // grouped per recipient; matching failures go to the tea tsar with the organiser in cc
  var groups = {};
  fresh.filter(function(f){ return !f.silent; }).forEach(function(f){
    var organiser = admin_email_for_type(f.row.type, ctx.constants);
    var tsar = ctx.constants['admin_email'];
    var key = f.alert_tsar && tsar && tsar !== organiser ? tsar + '|' + organiser : organiser + '|';
    (groups[key] = groups[key] || []).push(f);
  });
  Object.keys(groups).forEach(function(key){
    var list = groups[key];
    var admin = key.split('|')[0];
    var cc = key.split('|')[1];
    var watching = list.every(function(f){ return !is_live(ctx, f.row.type); });
    var blocks = digest_blocks(list, watching, ctx.log.getUrl());
    var subject = cc ? 'Could not match a name in the ' + list[0].row.type + ' calendar' : list.length + ' calendar / site ' + (list.length === 1 ? 'item' : 'items') + ' to look at';
    send_mail(admin, (watching ? 'Dry run: ' : '') + subject, blocks, ctx.constants, cc ? {cc: cc, reply_to: cc, as: 'tsar'} : {as: list[0].row.type});
  });
}

function digest_blocks(list, watching, log_url){
  var blocks = [watching
    ? 'Dry run: for this rota the bot is only watching, nothing has been changed. This is what it found, and what it would do once switched on.'
    : 'The bot checked the calendar against the site and found something that needs a person.'];
  list.forEach(function(f){
    blocks.push({heading: fmt_day(f.row.start) + ' · ' + f.row.type});
    blocks.push(f.text);
    blocks.push('[Open on the site](' + f.row.url + ')');
  });
  blocks.push('[Full log](' + log_url + ')');
  return blocks;
}

// what set a change off, for the people it moves: someone edited the slot's calendar event by hand. Google Calendar keeps
// when, not who. Read before the bot touches the event in the same run (links, location), so the time is the hand edit's
function calendar_edit_text(event, actual){
  var at = null;
  try { at = event.getLastUpdated(); } catch (err) {}
  return 'Someone edited this slot\'s calendar event by hand' + (at ? ' on ' + fmt_day(at) + ' at ' + fmt_time(at) : '') + '; it now reads "' + actual + '".';
}
var NOT_WHO = 'The calendar does not record who made the edit.';

function notify_swap_from_calendar(row, old_ids, plan, notes, edit, ctx){
  var admin = admin_email_for_type(row.type, ctx.constants);
  var involved = [];
  var table = [['Slot', fmt_day(row.start) + ', ' + row.type]];
  Object.keys(plan).forEach(function(role){
    involved = involved.concat(old_ids[role], plan[role]);
    var label = role === 'Tea' ? (row.type === 'Coffee Cleaning' ? 'On duty' : 'Tea') : 'Presenter';
    table.push([label + ', before', mail_names(old_ids[role], ctx.people).join(', ') || 'nobody']);
    table.push([label + ', now', mail_names(plan[role], ctx.people).join(', ')]);
  });
  var to = emails_of(involved.filter(function(id, i, a){ return a.indexOf(id) === i; }), ctx.people);
  var blocks = [
    edit + ' The tea system now records the change too, so the rota stays fair: whoever actually does the slot gets the credit.',
    {table: table}
  ];
  if (notes.length) blocks.push(notes.join(' '));
  blocks.push(NOT_WHO + ' If it is wrong, just reply to this email.');
  if (!to.length) blocks.push('Nobody involved has a registered email, so they were not told.');
  send_mail(to.length ? to.join(',') : admin, row.type + ' updated for ' + fmt_day(row.start), blocks, ctx.constants, {reply_to: admin, as: to.length ? undefined : row.type});
}

function notify_guest_from_calendar(row, bumped_ids, edit, ctx){
  var admin = admin_email_for_type(row.type, ctx.constants);
  if (!bumped_ids.length) return;   // nobody was presenting: whoever put the guest in the calendar knows
  var to = emails_of(bumped_ids, ctx.people);
  var blocks = [
    edit + ' So ' + row.guest + ' is presenting instead, and you are no longer on this slot. You keep your turn and will be scheduled again fairly.',
    {table: [['Slot', fmt_day(row.start) + ', ' + row.type], ['Presenter, before', mail_names(bumped_ids, ctx.people).join(', ')], ['Presenter, now', row.guest]]},
    NOT_WHO + ' If it is wrong, or you would like to know more, just reply to this email.'
  ];
  if (!to.length) blocks.push('They have no registered email, so they were not told.');
  send_mail(to.length ? to.join(',') : admin, 'Your ' + row.type + ' on ' + fmt_day(row.start) + ': ' + row.guest + ' is presenting instead', blocks, ctx.constants, {reply_to: admin, as: to.length ? undefined : row.type});
}

// Emails the tea tsar about a failed run (the TNJC organiser when there is none). Hourly jobs pass a threshold so that a one-off network
// blip (which fixes itself on the next run) does not email anyone; only repeated failures do.
function notify_error(job, err, constants, threshold){
  var props = PropertiesService.getScriptProperties();
  var key = 'fail:' + job;
  var count = Number(props.getProperty(key) || 0) + 1;
  props.setProperty(key, String(count));
  if (count < (threshold || 1)) return;
  try {
    send_mail(constants['admin_email'] || constants['tnjc_admin_email'], 'Error in ' + job, [
      (count > 1 ? 'The last ' + count + ' runs failed. ' : '') + 'The automation hit an error and stopped this run. It will try again on its next scheduled run.',
      {heading: 'Error'},
      String(err && err.stack ? err.stack : err)
    ], constants, {as: 'tsar'});
  } catch (e) {
    Logger.log('Could not send error email: ' + e);
  }
}

function clear_failures(job){
  PropertiesService.getScriptProperties().deleteProperty('fail:' + job);
}

function load_state(event_id){
  var raw = PropertiesService.getScriptProperties().getProperty(STATE_PREFIX + event_id);
  return raw ? JSON.parse(raw) : null;
}

function save_state(event_id, state){
  PropertiesService.getScriptProperties().setProperty(STATE_PREFIX + event_id, JSON.stringify(state));
}

function prune_state(before){
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  Object.keys(all).forEach(function(k){
    if (k.indexOf(STATE_PREFIX) === 0 && JSON.parse(all[k]).d < before.getTime()) props.deleteProperty(k);
    if (k.indexOf(REPORTED_PREFIX) === 0 && Number(all[k]) < Date.now() - 90 * 24 * 3600 * 1000) props.deleteProperty(k);
  });
}

function digest(s){
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s)).replace(/=+$/, '');
}

// Events deleted in the calendar during the last few days. CalendarApp can still hand out a deleted event,
// the Calendar API marks it as cancelled.
function recently_deleted_events(ctx){
  var out = {};
  try {
    var page;
    do {
      var res = Calendar.Events.list(ctx.constants['google_calendar_id'], {showDeleted: true, maxResults: 250, pageToken: page,
        updatedMin: new Date(Date.now() - 3 * 864e5).toISOString()});
      (res.items || []).forEach(function(e){ if (e.status === 'cancelled') out[event_key(e.id)] = true; });
      page = res.nextPageToken;
    } while (page);
  } catch (err) {
    Logger.log('Could not list deleted events: ' + err);
  }
  return out;
}

function event_key(id){
  return String(id).replace(/@google\.com$/, '');
}
