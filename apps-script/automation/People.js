// People come from the People table of the rota data; registered emails come from the identity sheet
// (column A = the person's address on the site, B = name, C = email), which the old Cron Jobs keep in sync.

const PEOPLE_CACHE_KEY = 'people:v8';

// The exemptions a newcomer starts with ("Newcomer exemptions": keys of EXEMPT_KEYS, comma-separated): the Cron
// Jobs' weekly AddNewPeopleToRota takes these, and only these, off when the rota rules say. An exemption a tsar
// ticks later is on purpose and stays until someone unticks it (it used to come off again within the week).
const NEWCOMER_PROP = 'Newcomer exemptions';
const EXEMPT_KEYS = ['research', 'tea_talk', 'tea'];
const EXEMPT_PROPS = {research: 'Excluded from research talk', tea_talk: 'Excluded from tea talk', tea: 'Excluded from tea'};
const EXEMPT_FLAGS = {research: 'rt_excluded', tea_talk: 'tt_excluded', tea: 'tea_excluded'};

// Weekdays someone is never available ("Not available on", e.g. "Mon" or "Mon, Thu"; a clinic every Monday
// afternoon): the scheduler treats every such day as an away day (sched_away), for every duty but a coffee week. Set
// by the person on their tea page or by the tea tsar and unit admins on the site. For "never does this duty" use an
// exemption instead.
const WEEKDAY_PROP = 'Not available on';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const WEEKDAY_NAMES = {Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays'};

function weekday_keys(text){
  var listed = String(text || '').split(',').map(function(x){ return x.trim().slice(0, 3).toLowerCase(); });
  return WEEKDAYS.filter(function(d){ return listed.indexOf(d.toLowerCase()) >= 0; });
}

// the field as written: days given as keys (or names), checked
function weekday_prop(days){
  var keys = weekday_keys((days || []).join(','));
  if (keys.length !== (days || []).length) throw new Error('Weekdays are Mon, Tue, Wed, Thu and Fri.');
  var props = {};
  props[WEEKDAY_PROP] = {rich_text: keys.length ? [{text: {content: keys.join(', ')}}] : []};
  return props;
}

// a text field of the People table, added when first needed (writes to a missing field are dropped silently)
function ensure_people_text_prop(name, constants){
  var db = constants['notion_people_db_id'];
  if (name in notion_get_database(db, constants).properties) return false;
  var add = {};
  add[name] = {rich_text: {}};
  notion_request('patch', 'databases/' + db, {properties: add}, constants);
  return true;
}

function newcomer_keys(text){
  var listed = String(text || '').split(',').map(function(x){ return x.trim(); });
  return EXEMPT_KEYS.filter(function(k){ return listed.indexOf(k) >= 0; });
}

// Kept in the cache while neither the rota data nor the identity sheet changed (SheetCache.js); without their versions,
// for five minutes.
function load_people(constants){
  return sheet_cached(PEOPLE_CACHE_KEY, [bot_sheet_ids().store, constants['identity_mapping_id']], function(){ return read_people(constants); }, 300);
}

function read_people(constants){
  // all people, inactive included, so that older slots still resolve to names
  var pages = notion_query(constants['notion_people_db_id'], null, null, constants);
  var emails = load_identity_emails(constants);
  var people = {};
  pages.forEach(function(p){
    var id = normalise_id(p.id);
    var props = p.properties;
    people[id] = {
      id: id,
      name: plain_text(props['Name']).trim(),
      active: !!(props['Active'] && props['Active'].checkbox),
      tnjc: !!(props['TNJC'] && props['TNJC'].checkbox),
      csnjc: !!(props['CSNJC'] && props['CSNJC'].checkbox),
      mljc: !!(props['MLJC'] && props['MLJC'].checkbox),
      coffee: !!(props['Coffee'] && props['Coffee'].checkbox),
      position: props['Position'] && props['Position'].select ? props['Position'].select.name : '',
      tea_excluded: !!(props['Excluded from tea'] && props['Excluded from tea'].checkbox),
      tt_excluded: !!(props['Excluded from tea talk'] && props['Excluded from tea talk'].checkbox),
      rt_excluded: !!(props['Excluded from research talk'] && props['Excluded from research talk'].checkbox),
      newcomer: newcomer_keys(plain_text(props[NEWCOMER_PROP])),   // which of these the rota rules still take off
      unavailable: weekday_keys(plain_text(props[WEEKDAY_PROP])),   // weekdays they never can
      away_sheet: props['Away Date Sheet'] && props['Away Date Sheet'].url ? props['Away Date Sheet'].url : '',
      cluster_id: plain_text(props['Cluster ID']).trim().toLowerCase(),   // SWC username (Cluster.js)
      email: emails[id] ? emails[id].email : ''
    };
  });
  return people;
}

function newcomer_prop(keys){
  var props = {};
  props[NEWCOMER_PROP] = {rich_text: keys.length ? [{text: {content: keys.join(', ')}}] : []};
  return props;
}

// days after joining the rota rules give, by position: {position: {research: n, tea_talk: n, tea: n}}, null where
// the rule is not a number of days (exempt, upon request, depends)
function rule_days(constants){
  var out = {};
  notion_query(constants['notion_rota_rules_db_id'], null, null, constants).forEach(function(page){
    var p = page.properties, days = function(name){
      var m = String(p[name] && p[name].select ? p[name].select.name : '').match(/^(\d+)\b/);
      return m ? Number(m[1]) : null;
    };
    out[plain_text(p['Type']).trim()] = {research: days('Research Duty'), tea_talk: days('Tea Talk Duty'), tea: days('Tea Duty')};
  });
  return out;
}

// Once, when the field is missing (the hourly sync looks): adds it, and marks as newcomer exemptions those the rota
// rules are still to take off (joined fewer days ago than the rule says). Anyone exempt beyond that point was
// exempted on purpose: the weekly job would have taken it off otherwise. Returns whether it did anything.
function ensure_newcomer_prop(constants){
  var db = constants['notion_people_db_id'];
  if (!ensure_people_text_prop(NEWCOMER_PROP, constants)) return false;
  var rules = rule_days(constants), today = fmt_iso_date(start_of_today());
  notion_query(db, null, null, constants).forEach(function(page){
    var p = page.properties, box = function(name){ return !!(p[name] && p[name].checkbox); };
    var pos = p['Position'] && p['Position'].select ? p['Position'].select.name : '';
    var join = p['Join Date'] && p['Join Date'].date ? String(p['Join Date'].date.start).slice(0, 10) : '';
    if (!box('Active') || !join || !rules[pos]) return;
    var keys = EXEMPT_KEYS.filter(function(k){
      return box(EXEMPT_PROPS[k]) && rules[pos][k] != null && sched_add_days(join, rules[pos][k]) > today;
    });
    if (keys.length) notion_patch_page(page.id, newcomer_prop(keys), constants);
  });
  return true;
}

// {person id: {email}} from the identity sheet (A = address with the id, C = email)
function load_identity_emails(constants){
  var out = {};
  identity_rows(constants).rows.forEach(function(r){ if (r.id && r.email) out[r.id] = {email: r.email}; });
  return out;
}

function normalise_name(name){
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Matches a name typed into a calendar event to a registered person, tolerating accents, typos,
// first-name-only and initials. Active people are preferred; inactive ones are only considered when no
// active person is plausible. Returns {status, person, score, candidates}:
//   'match'      one person, score >= MATCH_CONFIDENT and clearly ahead of the runner-up
//   'uncertain'  someone is plausible (>= MATCH_POSSIBLE) but not confidently one person
//   'none'       nobody close: probably a guest
const MATCH_CONFIDENT = 0.9;
const MATCH_POSSIBLE = 0.8;
const MATCH_MARGIN = 0.05;

function match_name(name, people){
  var q = normalise_name(name);
  var everyone = Object.keys(people).map(function(id){ return people[id]; }).filter(function(p){ return p.name; });
  var score_all = function(list){
    return list.map(function(p){ return {person: p, score: name_score(q, normalise_name(p.name))}; })
      .sort(function(a, b){ return b.score - a.score; });
  };
  var scored = score_all(everyone.filter(function(p){ return p.active; }));
  if (!scored.length || scored[0].score < MATCH_POSSIBLE) scored = score_all(everyone);
  var candidates = scored.filter(function(s){ return s.score >= MATCH_POSSIBLE; }).slice(0, 3);
  var best = scored[0];
  var second = scored[1];
  if (best && best.score >= MATCH_CONFIDENT && (!second || best.score - second.score >= MATCH_MARGIN)){
    return {status: 'match', person: best.person, score: best.score, candidates: candidates};
  }
  if (candidates.length > 0) return {status: 'uncertain', person: null, score: best.score, candidates: candidates};
  return {status: 'none', person: null, score: best ? best.score : 0, candidates: []};
}

// 1 = same name. Compares first and last names separately (surname weighted higher), so a shared
// first name alone never makes a match.
function name_score(q, c){
  if (q === c) return 1;
  var qt = q.split(' ');
  var ct = c.split(' ');
  var q_first = qt[0], q_last = qt[qt.length - 1], c_first = ct[0], c_last = ct[ct.length - 1];
  if (qt.length === 1) return (q_first === c_first || q_first === c_last) ? 0.92 : 0.9 * jaro_winkler(q_first, c_first);
  if (q_first.length === 1) return (q_first === c_first[0] && q_last === c_last) ? 0.93 : 0.5 * jaro_winkler(q_last, c_last);
  if (q_first === c_first && q_last === c_last) return 0.97;  // middle names differ
  var f = jaro_winkler(q_first, c_first);
  var l = jaro_winkler(q_last, c_last);
  var score = 0.4 * f + 0.6 * l;
  // a clearly different first or last name ("Jon" vs "Jan") is at most 'uncertain', never a match
  return (f < 0.85 || l < 0.85) ? Math.min(score, MATCH_CONFIDENT - 0.01) : score;
}

function jaro_winkler(a, b){
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  var range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  var a_hit = [], b_hit = [], matches = 0;
  for (var i = 0; i < a.length; i++){
    for (var j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++){
      if (!b_hit[j] && a[i] === b[j]){ a_hit[i] = b_hit[j] = true; matches++; break; }
    }
  }
  if (!matches) return 0;
  var t = 0, k = 0;
  for (var i = 0; i < a.length; i++){
    if (!a_hit[i]) continue;
    while (!b_hit[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  var jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  var prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

function names_of(ids, people){
  return ids.map(function(id){ return people[id] ? people[id].name : '(unknown)'; });
}

// How emails name unit members: the first name; when another active member has the same first name, with the
// surname's first letter ("Lena W."). Full names stay for logs and for tsars matching names (Sync).
function mail_name(id, people){
  var p = people[id];
  if (!p || !p.name) return '(unknown)';
  var parts = String(p.name).trim().split(/\s+/), first = parts[0];
  var clash = Object.keys(people).some(function(o){
    var q = people[o];
    return o !== id && q && q.active && q.name && String(q.name).trim().split(/\s+/)[0].toLowerCase() === first.toLowerCase();
  });
  return clash && parts.length > 1 ? first + ' ' + parts[parts.length - 1].charAt(0) + '.' : first;
}

function mail_names(ids, people){
  return ids.map(function(id){ return mail_name(id, people); });
}

function emails_of(ids, people){
  return ids.map(function(id){ return people[id] ? people[id].email : ''; }).filter(function(e){ return e !== ''; });
}
