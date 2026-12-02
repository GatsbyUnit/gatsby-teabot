// Scheduling, replacing the four Colab notebooks. Two steps, both from the organiser part of the tea page:
//   create_slots(): empty "[... Tentative]" slots for a date range (same days, times, CSNJC rule and coffee
//                   water-filter weeks as the notebooks); slots that already exist are not duplicated
//   fill_slots():   assigns people to the tentative slots with the fairness algorithm below, using
//                   everyone's away dates; people already on a slot stay, only its open duties (no presenter
//                   or no tea person) are filled, and cancelled slots are never touched
// Then the organiser checks the slots and finalises (Events.js), as before; for rotas on autopilot the bot
// does all three itself (Autopilot.js).
//
// The algorithm is a line-by-line port of github.com/KevHH/gatsby_tea_scheduling/script.py; tests/
// crosscheck_scheduler.py runs both on random inputs and checks they agree. Dates are 'yyyy-MM-dd'.

const SLOT_TO_DUTY = {'Research Talk': 'presenter', 'Tea Talk': 'presenter', 'Tea': 'tea', 'MLJC': 'presenter', 'TNJC': 'presenter', 'Coffee Cleaning': 'tea'};
const SLOT_TO_TALK_TYPES = {
  'Research Talk': ['Research Talk'], 'Tea Talk': ['Tea Talk'],
  'Tea': ['Research Talk', 'Tea Talk', 'Just Tea', 'Leaving Tea', 'External Seminar'],
  'MLJC': ['MLJC'], 'TNJC': ['TNJC'], 'Coffee Cleaning': ['Coffee Cleaning']
};
const WATER_FILTER_PERIOD_WEEKS = 4;

// ---- the fairness algorithm (port of script.py) ----

function sched_priority_queue(past_schedule, people, eligible_ids, slot_type){
  var queue = [];
  var types = SLOT_TO_TALK_TYPES[slot_type];
  var duty = SLOT_TO_DUTY[slot_type];
  // most recent first; whoever did this duty longest ago (or never) ends up with the highest priority
  var sorted = past_schedule.slice().sort(function(a, b){ return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
  sorted.forEach(function(talk){
    talk[duty].forEach(function(id){
      if (queue.indexOf(id) < 0 && eligible_ids.indexOf(id) >= 0 && types.indexOf(talk.type) >= 0) queue.push(id);
    });
  });
  eligible_ids.forEach(function(id){ if (queue.indexOf(id) < 0) queue.push(id); });
  var by_id = {};
  people.forEach(function(p){ by_id[p.id] = p; });
  return queue.slice().reverse().map(function(id){ return by_id[id]; });
}

function sched_overlap(from, to, away_from, away_until){
  for (var d = from; d <= to; d = sched_next_day(d)){
    for (var i = 0; i < Math.min(away_from.length, away_until.length); i++){
      if (away_from[i] <= d && d <= away_until[i]) return true;
    }
  }
  return false;
}

function sched_next_day(d){
  var p = d.split('-').map(Number);
  var x = new Date(Date.UTC(p[0], p[1] - 1, p[2] + 1));
  return x.toISOString().slice(0, 10);
}

function sched_add_days(d, n){
  var p = d.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}

// people presenting within a week either side are protected from another duty
function sched_whitelist(date, schedule){
  var lo = sched_add_days(date, -7), hi = sched_add_days(date, 7);
  var out = [];
  schedule.forEach(function(talk){
    if (lo <= talk.date && talk.date <= hi) out = out.concat(talk.presenter);
  });
  return out;
}

function sched_fill(schedule, queue, slot_type){
  var types = SLOT_TO_TALK_TYPES[slot_type];
  var duty = SLOT_TO_DUTY[slot_type];
  queue = queue.map(function(v){ return Object.assign({}, v, {taken: false}); });
  schedule.forEach(function(talk, i){
    if (!talk.to_fill || types.indexOf(talk.type) < 0) return;
    // a duty someone already has (or a guest speaker's talk) stays as it is; with only empty slots to fill,
    // as in script.py, this never applies
    if (talk[duty].length || (duty === 'presenter' && talk.guest)) return;
    var whitelist = sched_whitelist(talk.date, schedule);
    var found = false;
    for (var j = 0; j < queue.length; j++){
      var victim = queue[j];
      if (victim.taken || whitelist.indexOf(victim.id) >= 0) continue;
      if (talk.presenter.indexOf(victim.id) >= 0 || talk.tea.indexOf(victim.id) >= 0) continue;   // already on this slot
      var end = talk.date_end || talk.date;
      if (!sched_overlap(talk.date, end, victim.away_from, victim.away_until)){
        found = true;
        queue[j].taken = true;
        schedule[i][duty] = [victim.id];
        break;
      }
    }
    if (!found && (slot_type === 'Research Talk' || slot_type === 'Tea Talk')) schedule[i].type = 'Just Tea';
  });
  return schedule;
}

// to_fill / past: [{id, date, type, presenter: [ids], tea: [ids], date_end?}]
// people: [{id, away_from: [dates], away_until: [dates], tea_excluded, tt_excluded, rt_excluded}]
function sched_main(to_fill, past, people, query){
  var schedule = to_fill.map(function(t){ return Object.assign({}, t, {to_fill: true}); })
    .concat(past.map(function(t){ return Object.assign({}, t, {to_fill: false}); }))
    .sort(function(a, b){ return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
  // the fairness queues count the past and the people already on the slots to fill (none, when they are
  // empty as in script.py), before anything is filled
  var past_only = schedule.filter(function(t){ return !t.to_fill || t.presenter.length || t.tea.length; });
  var ids = function(filter){ return people.filter(filter).map(function(p){ return p.id; }); };
  if (query === 'ResearchTeaTalks'){
    var rt = sched_priority_queue(past_only, people, ids(function(p){ return !p.rt_excluded; }), 'Research Talk');
    var tt = sched_priority_queue(past_only, people, ids(function(p){ return !p.tt_excluded; }), 'Tea Talk');
    var tea = sched_priority_queue(past_only, people, ids(function(p){ return !p.tea_excluded; }), 'Tea');
    schedule = sched_fill(schedule, rt, 'Research Talk');
    schedule = sched_fill(schedule, tt, 'Tea Talk');
    schedule = sched_fill(schedule, tea, 'Tea');
  } else {
    var queue = sched_priority_queue(past_only, people, ids(function(){ return true; }), query);
    schedule = sched_fill(schedule, queue, query);
  }
  return schedule.filter(function(t){ return t.to_fill; });
}

// ---- rota data plumbing (what the notebooks did) ----

// which slots a rota gets: weekday (0 = Sunday), times, slot type
const SLOT_PLANS = {
  'TNJC': [{type: 'TNJC', weekday: 2, start: [13, 30], end: [14, 30]}],
  'MLJC': [{type: 'MLJC', weekday: 1, start: [13, 30], end: [14, 30]}],
  'Coffee Cleaning': [{type: 'Coffee Cleaning', weekday: 1, all_week: true}],
  'talks': [{type: 'Research Talk', weekday: 1, start: [15, 0], end: [16, 0], range: 'research'},
            {type: 'Tea Talk', weekday: 2, start: [15, 30], end: [16, 0], range: 'tea'},
            {type: 'Tea Talk', weekday: 4, start: [15, 30], end: [16, 0], range: 'tea'}]
};

// ranges: {from, to} (yyyy-MM-dd); for talks {research_from, research_to, tea_from, tea_to}
// skip: optional {'<type>|yyyy-MM-dd': true} of slots not to create (the autopilot's: ones it made before and
// someone removed). Bank holidays and CLOSED_DATES are skipped; a coffee week only when it is closed all week.
// Returns what was created ('date type' lines, and made: [{id, key}]), what existed and the days skipped.
function create_slots(rota, ranges, ctx, skip){
  var plans = SLOT_PLANS[rota];
  var wanted = [];
  plans.forEach(function(plan){
    var from = plan.range ? ranges[plan.range + '_from'] : ranges.from;
    var to = plan.range ? ranges[plan.range + '_to'] : ranges.to;
    if (!from || !to) return;
    if (to < from) throw new Error('The end date is before the start date.');
    if (sched_add_days(from, 7 * 26) < to) throw new Error('That is more than half a year; please pick a shorter range.');
    for (var d = from; d <= to; d = sched_next_day(d)){
      if (iso_weekday(d) === plan.weekday) wanted.push({plan: plan, date: d});
    }
  });
  if (!wanted.length) return {created: [], skipped: [], holidays: [], made: []};
  wanted.sort(function(a, b){ return a.date < b.date ? -1 : 1; });

  var first = parse_iso_date(wanted[0].date), last = parse_iso_date(wanted[wanted.length - 1].date);
  var types = plans.map(function(p){ return p.type; }).filter(function(t, i, a){ return a.indexOf(t) === i; });
  var existing = {};
  types.forEach(function(type){
    load_rows(type, add_days(first, -1), add_days(last, 6), ctx).forEach(function(r){ existing[type + '|' + fmt_iso_date(r.start)] = true; });
  });
  var coffee = rota === 'Coffee Cleaning' ? coffee_templates(first, ctx) : null;
  var holidays = bank_holidays();
  var closed = (ctx.settings && ctx.settings.closed_days) || [];
  var is_off = function(d){ return !!holidays[d] || is_closed(d, closed); };

  var created = [], skipped = [], holiday_skipped = [], made = [];
  wanted.forEach(function(w, i){
    var key = w.plan.type + '|' + w.date;
    if (existing[key] || (skip && skip[key])){ skipped.push(w.date + ' ' + w.plan.type); return; }
    if (w.plan.all_week){
      // a coffee week goes ahead unless every day of it is a bank holiday or closed
      var open = [0, 1, 2, 3, 4].some(function(i){ return !is_off(sched_add_days(w.date, i)); });
      if (!open){ holiday_skipped.push(w.date + ' (closed all week)'); return; }
    } else if (holidays[w.date]){
      holiday_skipped.push(w.date + ' (' + holidays[w.date] + ')'); return;
    } else if (is_closed(w.date, closed)){
      holiday_skipped.push(w.date + ' (closed)'); return;
    }
    var props = {
      'Type': {select: {name: w.plan.type}},
      'Title': {title: [{text: {content: TENTATIVE_TAGS[rota]}}]}
    };
    if (w.plan.all_week){
      props['Date'] = {date: {start: w.date, end: sched_add_days(w.date, 4)}};
      var filter_week = coffee.is_filter_week(w.date);
      props['Water filter (coffee only)'] = {checkbox: filter_week};
      var text = filter_week ? coffee.filter_text : coffee.standard_text;
      if (text) props['Description'] = {rich_text: chunk_text(text)};
    } else {
      props['Date'] = {date: {start: london_iso(w.date, w.plan.start), end: london_iso(w.date, w.plan.end)}};
    }
    if (rota === 'TNJC'){
      // the last Tuesday of the month is a CSNJC slot
      props['CSNJC'] = {checkbox: sched_add_days(w.date, 7).slice(5, 7) !== w.date.slice(5, 7)};
    }
    var page = notion_request('post', 'pages', {parent: {database_id: ctx.constants['notion_talk_db_id']}, properties: props}, ctx.constants);
    created.push(w.date + ' ' + w.plan.type);
    made.push({id: page && page.id ? normalise_id(page.id) : '', key: key});
  });
  log_row(ctx, 'schedule', rota, null, 'created slots', created.length + ' created' + (skipped.length ? ', ' + skipped.length + ' already existed' : '') + (holiday_skipped.length ? ', skipped (bank holidays, closures): ' + holiday_skipped.join(', ') : ''));
  return {created: created, skipped: skipped, holidays: holiday_skipped, made: made};
}

// CLOSED_DATES: "12-24..01-01, 2027-03-15..2027-03-19, 2027-04-02" -> [{yearly, from, to}]. MM-DD repeats every
// year (a range may run over New Year); anything unreadable is left out.
function parse_closed(str){
  return split_list(str || '').map(function(item){
    var m = item.match(/^(\d{4}-)?(\d{2}-\d{2})(?:\s*(?:\.\.|–|—)\s*(\d{4}-)?(\d{2}-\d{2}))?$/);
    if (!m) return null;
    if (!m[1] && !m[3]) return {yearly: true, from: m[2], to: m[4] || m[2]};
    var from = (m[1] || m[3]) + m[2];
    return {yearly: false, from: from, to: m[4] ? (m[3] || m[1]) + m[4] : from};
  }).filter(function(c){ return c; });
}

function is_closed(d, closed){
  var md = d.slice(5);
  return (closed || []).some(function(c){
    if (!c.yearly) return c.from <= d && d <= c.to;
    return c.from <= c.to ? (c.from <= md && md <= c.to) : (md >= c.from || md <= c.to);
  });
}

// Water-filter weeks continue the 4-week cycle from the last filter week; descriptions are
// copied from the most recent coffee slot of the same kind, so organisers keep editing them on the site.
function coffee_templates(first_monday, ctx){
  var rows = load_rows('Coffee Cleaning', add_days(first_monday, -365), add_days(first_monday, -1), ctx);
  var last_filter = null, standard_text = '', filter_text = '';
  rows.forEach(function(r){
    var page_filter = r.water_filter;
    if (page_filter) { last_filter = fmt_iso_date(r.start); if (r.description) filter_text = r.description; }
    else if (r.description) standard_text = r.description;
  });
  var first = fmt_iso_date(first_monday);
  return {
    standard_text: standard_text,
    filter_text: filter_text || standard_text,
    is_filter_week: function(monday){
      if (!last_filter) return Math.round((parse_iso_date(monday) - parse_iso_date(first)) / (7 * 864e5)) % WATER_FILTER_PERIOD_WEEKS === 0;
      return Math.round((parse_iso_date(monday) - parse_iso_date(last_filter)) / (7 * 864e5)) % WATER_FILTER_PERIOD_WEEKS === 0;
    }
  };
}

// The duties of a slot nobody has yet: 'presenter' (talks and journal clubs, unless a guest speaks) and 'tea'
// (talks, just teas, seminars and coffee cleaning; not a leaving tea: everyone brings something).
function open_duties(row){
  var out = [];
  if (PRESENTER_TYPES.indexOf(row.type) >= 0 && !row.presenter_ids.length && !row.guest) out.push('presenter');
  if (TEA_TYPES.indexOf(row.type) >= 0 && !row.tea_ids.length) out.push('tea');
  return out;
}

// assigns people to the open duties of all future tentative slots of the rota, and of `extra` slots (the autopilot's
// upgrade talks, confirmed by hand with their tea open); the people already on a slot stay, and a cancelled slot is
// never filled. added: {slot id: {presenter: [ids], tea: [ids]}}, who was put on.
function fill_slots(rota, ctx, extra){
  var tentative = tentative_rows(rota, ctx).concat(extra || [])
    .filter(function(r){ return r.start >= start_of_today() && !is_cancelled_title(r.title); })
    .sort(function(a, b){ return a.start - b.start; });
  var to_fill = tentative.filter(function(r){ return open_duties(r).length > 0; });
  if (!to_fill.length) return {filled: [], unfilled: [], warnings: ['No tentative slot is missing a presenter or tea person.'], added: {}};

  var past = sched_past(rota, to_fill[0].start, to_fill[to_fill.length - 1].start, to_fill.map(function(r){ return r.id; }), ctx);
  var warnings = [];
  var people = sched_people(rota, ctx, warnings);
  people.filter(function(p){ return !ctx.people[p.id].away_sheet; }).forEach(function(p){ warnings.push(p.name + ' has no away-dates sheet, treated as always available'); });

  var result = sched_main(to_fill.map(sched_talk), past, people, rota === 'talks' ? 'ResearchTeaTalks' : rota);
  var filled = [], unfilled = [], put_on = {};
  result.forEach(function(t){
    var row = to_fill.filter(function(r){ return r.id === t.id; })[0];
    var new_presenters = t.presenter.filter(function(id){ return row.presenter_ids.indexOf(id) < 0; });
    var new_tea = t.tea.filter(function(id){ return row.tea_ids.indexOf(id) < 0; });
    var added = new_presenters.concat(new_tea);
    if (added.length) put_on[t.id] = {presenter: new_presenters, tea: new_tea};
    var still_open = open_duties({type: t.type, presenter_ids: t.presenter, tea_ids: t.tea, guest: row.guest});
    var props = {
      'Presenter': {relation: t.presenter.map(function(id){ return {id: hyphenate_id(id)}; })},
      'Tea': {relation: t.tea.map(function(id){ return {id: hyphenate_id(id)}; })}
    };
    if (t.type !== row.type) props['Type'] = {select: {name: t.type}};
    if (added.length || t.type !== row.type) notion_patch_page(t.id, props, ctx.constants);
    var who = (row.guest && !t.presenter.length ? [row.guest] : names_of(t.presenter, ctx.people))
      .concat(t.tea.length ? ['tea: ' + names_of(t.tea, ctx.people).join(', ')] : []);
    var line = fmt_day(row.start) + ' · ' + t.type + (t.type !== row.type ? ' (was ' + row.type + ', nobody available)' : '') + ': ' + (who.join(', ') || 'nobody available') +
      (who.length && still_open.length ? ' (no ' + still_open.join(' or ').replace('tea', 'tea person') + ': nobody available)' : '');
    (added.length ? filled : unfilled).push(line);
  });
  log_row(ctx, 'schedule', rota, null, 'filled slots', filled.length + ' filled, ' + unfilled.length + ' without anyone');
  return {filled: filled, unfilled: unfilled, warnings: warnings, added: put_on};
}

function sched_talk(row){
  var t = {id: row.id, date: fmt_iso_date(row.start), type: row.type, presenter: row.presenter_ids.slice(), tea: row.tea_ids.slice()};
  if (row.guest) t.guest = true;
  if (row.type === 'Coffee Cleaning' && row.end) t.date_end = fmt_iso_date(row.end);
  return t;
}

// the slots that count for fairness: a year either side of these dates (all rotas' slots, as a tea or talk duty
// elsewhere counts too; coffee only counts coffee), in sched_main's form, leaving out the ids given
function sched_past(rota, first, last, leave_out, ctx){
  var past = [];
  (rota === 'Coffee Cleaning' ? ['Coffee Cleaning'] : ALL_TYPES).forEach(function(type){
    load_rows(type, add_days(first, -365), add_days(last, 365), ctx).forEach(function(r){
      if (leave_out.indexOf(r.id) < 0) past.push(sched_talk(r));
    });
  });
  return past;
}

// everyone who can be put on the rota, with their away dates, as sched_main takes them
function sched_people(rota, ctx, warnings){
  return eligible_people(rota, ctx).map(function(p){
    var away = sched_away(p, warnings, rota);
    return {id: p.id, name: p.name, away_from: away.from, away_until: away.until,
            tea_excluded: p.tea_excluded, tt_excluded: p.tt_excluded, rt_excluded: p.rt_excluded};
  });
}

// Their away dates, as {from: [...], until: [...]}: the ranges in their away-dates sheet, and every day of the week
// they are never available (People.js WEEKDAY_PROP), from a week ago to WEEKLY_AHEAD_DAYS ahead, as one-day ranges,
// so that planning, "Can't make it" and the morning away check all go round them. Not for a coffee week (rota
// 'Coffee Cleaning'): the machine can be cleaned at any time of those days.
const WEEKLY_AHEAD_DAYS = 400;
function sched_away(person, warnings, rota){
  var away = {from: [], until: []};
  try {
    read_away_all(person).forEach(function(a){ away.from.push(a.from); away.until.push(a.to); });
  } catch (e) {
    if (warnings) warnings.push(person.name + ': away dates could not be read (' + e.message + '), treated as always available');
  }
  if (rota !== 'Coffee Cleaning'){
    weekly_away_days(person.unavailable, fmt_iso_date(start_of_today())).forEach(function(d){ away.from.push(d); away.until.push(d); });
  }
  return away;
}

// the days (yyyy-MM-dd) from a week before today to WEEKLY_AHEAD_DAYS after that fall on these weekdays (Mon … Fri)
function weekly_away_days(days, today){
  var want = (days || []).map(function(d){ return WEEKDAYS.indexOf(d) + 1; }).filter(function(n){ return n > 0; });   // iso_weekday: Mon 1
  var out = [];
  if (!want.length) return out;
  for (var i = -7; i <= WEEKLY_AHEAD_DAYS; i++){
    var d = sched_add_days(today, i);
    if (want.indexOf(iso_weekday(d)) >= 0) out.push(d);
  }
  return out;
}

// The next person in line for one duty ('presenter' or 'tea') of one slot t (sched_talk form), by the rules of
// sched_main: the fairness queue of that duty, skipping anyone in exclude, anyone presenting within a week of the
// slot and anyone away during it. past: the other slots (not t). null if nobody is free.
function sched_pick(t, role, past, people, exclude){
  var slot_type = role === 'tea' ? (t.type === 'Coffee Cleaning' ? 'Coffee Cleaning' : 'Tea') : t.type;
  var flag = {'Research Talk': 'rt_excluded', 'Tea Talk': 'tt_excluded', 'Tea': 'tea_excluded'}[slot_type];
  var ids = people.filter(function(p){ return exclude.indexOf(p.id) < 0 && !(flag && p[flag]); }).map(function(p){ return p.id; });
  var queue = sched_priority_queue(past, people, ids, slot_type);
  var whitelist = sched_whitelist(t.date, past.concat([t]));
  var end = t.date_end || t.date;
  for (var i = 0; i < queue.length; i++){
    var p = queue[i];
    if (whitelist.indexOf(p.id) >= 0) continue;
    if (!sched_overlap(t.date, end, p.away_from, p.away_until)) return p.id;
  }
  return null;
}

// Who normally does this kind of duty (the scheduler's rules, per slot); the swap list shows them first.
function can_do_duty(p, row, duty){
  if (!p.active || !p.name) return false;
  if (row.type === 'TNJC') return row.csnjc ? p.csnjc : p.tnjc;
  if (row.type === 'MLJC') return p.mljc;
  if (row.type === 'Coffee Cleaning') return p.coffee;
  if (p.position === 'Included only for JCs / coffee') return false;
  if (duty === 'tea') return !p.tea_excluded;
  if (row.type === 'Research Talk') return !p.rt_excluded;
  if (row.type === 'Tea Talk') return !p.tt_excluded;
  return true;
}

// England and Wales bank holidays (gov.uk), as {yyyy-MM-dd: name}; talks and journal clubs skip them
function bank_holidays(){
  var cache = CacheService.getScriptCache();
  var cached = cache.get('bank_holidays');
  if (cached) return JSON.parse(cached);
  var out = {};
  try {
    var res = UrlFetchApp.fetch('https://www.gov.uk/bank-holidays.json', {muteHttpExceptions: true});
    if (res.getResponseCode() === 200){
      JSON.parse(res.getContentText())['england-and-wales'].events.forEach(function(e){ out[e.date] = e.title; });
      cache.put('bank_holidays', JSON.stringify(out), 6 * 3600);
    }
  } catch (err) {
    Logger.log('bank holidays: ' + err);
  }
  return out;
}

function eligible_people(rota, ctx){
  return Object.keys(ctx.people).map(function(id){ return ctx.people[id]; }).filter(function(p){
    if (!p.active || !p.name) return false;
    if (rota === 'TNJC') return p.tnjc;
    if (rota === 'MLJC') return p.mljc;
    if (rota === 'Coffee Cleaning') return p.coffee;
    return p.position !== 'Included only for JCs / coffee';
  });
}

// all away ranges from the person's away-dates sheet, past ones included (the algorithm only looks at the slot dates)
function read_away_all(person){
  var out = [];
  if (person.away_sheet){
    var sheet = away_sheet(person);
    var last = sheet.getLastRow();
    if (last >= 2){
      out = sheet.getRange(2, 2, last - 1, 2).getValues().map(function(r){
        var f = to_date(r[0]), t = to_date(r[1]);
        return f && t ? {from: fmt_iso_date(f), to: fmt_iso_date(t)} : null;
      }).filter(function(a){ return a; });
    }
  }
  return out;
}

function iso_weekday(d){
  var p = d.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
}

// "2026-11-03" + [13, 30] -> "2026-11-03T13:30:00+00:00" (London time, with the right offset for that day)
function london_iso(d, hm){
  var p = d.split('-').map(Number);
  var local = new Date(p[0], p[1] - 1, p[2], hm[0], hm[1]);
  return Utilities.formatDate(local, TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}
