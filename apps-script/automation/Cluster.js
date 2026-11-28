// The SWC cluster's side of the tea system (cluster/ in this repo):
//  - the old away-dates tool on the cluster (/nfs/gcommon/tealist/awaydate) hands each person's dates to
//    api_cluster_away (cluster/gsheet_sync.py), which merges them into their away-dates sheet. It used to look people
//    up in Notion and overwrite the sheet with a Google service account; that broke when the rota data left Notion.
//  - cluster/slides_mirror.py keeps /nfs/gcommon/talks and the bot's "Talk slides" folder in step (api_slides_mirror).
// Each has its own key (Script Properties; the tea tsar finds both on their tea page). The away-dates key sits next to
// the tool, readable by every cluster user who runs it, so it can do nothing but merge away dates by cluster ID, and
// the person is emailed whenever that changes their dates. The slides key stays in one person's home directory.

const CLUSTER_KEYS = {away: 'CLUSTER_AWAY_KEY', slides: 'CLUSTER_SLIDES_KEY'};
const AWAY_BACKUP_TAB = 'Away-date backups';
const CLUSTER_AWAY_PREFIX = 'clusteraway:';

function cluster_key(which){
  var props = PropertiesService.getScriptProperties();
  var k = props.getProperty(CLUSTER_KEYS[which]);
  if (!k){
    k = new_token();
    props.setProperty(CLUSTER_KEYS[which], k);
  }
  return k;
}

function check_cluster_key(which, key){
  if (!/^[0-9a-f]{40}$/.test(String(key || '')) || String(key) !== cluster_key(which)) throw new Error('Wrong or old key: ask the tea tsar for the current one (their tea page, "Cluster connection").');
}

// at most `n` calls an hour from the cluster, whoever runs them
function cluster_quota(which, n){
  var cache = CacheService.getScriptCache(), k = 'cluster:' + which;
  var used = Number(cache.get(k) || 0);
  if (used >= n) throw new Error('Too many calls from the cluster in the last hour. Please try again later.');
  cache.put(k, String(used + 1), 3600);
}

// the keys and what to do with them, for the tea tsar's tea page
function api_cluster_setup(token){
  var constants = get_global_constants();
  if (!site_rights(String(token || ''), constants).tea_tsar) throw new Error('Only the tea tsar can see the cluster keys.');
  return {away_key: cluster_key('away'), slides_key: cluster_key('slides'), people_without_id: cluster_people_without_id(constants)};
}

function cluster_people_without_id(constants){
  return notion_query(constants['notion_people_db_id'], {property: 'Active', checkbox: {equals: true}}, null, constants)
    .filter(function(p){ return !plain_text(p.properties['Cluster ID']).trim(); }).length;
}

// ---- cluster IDs: people set their own on their tea page; tsars on the site (person form) or in bulk ----

function cluster_id_clean(v){
  var id = String(v || '').trim().toLowerCase();
  if (id && !/^[a-z0-9._-]{1,32}$/.test(id)) throw new Error('A cluster ID is a username on the SWC cluster, such as jbauer (what goes before @ssh.swc.ucl.ac.uk).');
  return id;
}

// the person (id) who has this cluster ID already, other than `except`; null if nobody
function cluster_id_holder(id, except, constants){
  if (!id) return null;
  var people = load_people(constants);
  var hit = Object.keys(people).filter(function(k){ return k !== except && people[k].cluster_id === id; })[0];
  return hit ? people[hit] : null;
}

function set_cluster_id(person_id, id, constants, by){
  var holder = cluster_id_holder(id, person_id, constants);
  if (holder) throw new Error('The cluster ID ' + id + ' is already set for ' + holder.name + '. If it is yours, please tell the tea tsar.');
  notion_patch_page(hyphenate_id(person_id), {'Cluster ID': {rich_text: id ? [{text: {content: id}}] : []}}, constants);
  CacheService.getScriptCache().remove(PEOPLE_CACHE_KEY);
  slides_log('cluster ID', by + ': ' + ((load_people(constants)[person_id] || {}).name || person_id) + ' → ' + (id || '(none)'));
}

// on someone's own tea page
function api_set_cluster_id(token, cluster_id){
  var ctx = page_context(token);
  var id = cluster_id_clean(cluster_id);
  set_cluster_id(ctx.me.id, id, ctx.constants, ctx.me.name);
  return id ? 'Saved. The cluster\'s awaydate tool now knows you as ' + id + '.' : 'Cleared.';
}

// The tea tsar and unit admins, in bulk (e.g. matched from the SWC directory): [{id, cluster_id}]. Fills only people
// without one (someone's own entry is never overwritten), and never gives one ID to two people.
function api_site_set_cluster_ids(token, list){
  var ed = site_editor(token, function(r){ return r.tea_tsar || r.unit_admin; });
  if (!Array.isArray(list) || list.length > 300) throw new Error('Send a list of {id, cluster_id}.');
  var people = load_people(ed.constants), out = {set: [], skipped: []};
  list.forEach(function(x){
    var pid = normalise_id(String(x && x.id || '')), p = people[pid];
    var id;
    try { id = cluster_id_clean(x.cluster_id); } catch (err) { out.skipped.push({id: pid, why: err.message}); return; }
    if (!p || !id) return out.skipped.push({id: pid, why: p ? 'no cluster ID given' : 'unknown person'});
    if (p.cluster_id) return out.skipped.push({name: p.name, why: p.cluster_id === id ? 'already set' : 'has ' + p.cluster_id + ' already'});
    var holder = Object.keys(people).filter(function(k){ return people[k].cluster_id === id; })[0];
    if (holder) return out.skipped.push({name: p.name, why: id + ' belongs to ' + people[holder].name});
    notion_patch_page(hyphenate_id(pid), {'Cluster ID': {rich_text: [{text: {content: id}}]}}, ed.constants);
    p.cluster_id = id;
    out.set.push({name: p.name, cluster_id: id});
  });
  CacheService.getScriptCache().remove(PEOPLE_CACHE_KEY);
  site_forget('data');
  if (out.set.length) slides_log('cluster IDs', site_name(ed) + ' set ' + out.set.length + ': ' + out.set.map(function(x){ return x.name + ' → ' + x.cluster_id; }).join(', '));
  return out;
}

// ---- away dates from the cluster ----

function away_label(r){
  var f = parse_iso_date(r.from), t = parse_iso_date(r.to);
  return r.from === r.to ? fmt_day(f) : fmt_day(f) + ' – ' + fmt_day(t);
}

function away_key(r){ return r.from + '|' + r.to; }

// A three-way merge of someone's away dates: `sheet` (what the bot has: tea page, sheet), `prev` (what the cluster sent
// last time; null the first time) and `incoming` (what it sends now), each [{from, to, reason}] with YYYY-MM-DD dates.
//  - taken off on the cluster since last time: taken off the sheet too (if it is still there unchanged)
//  - new on the cluster: added, unless it was there last time and has since been taken off on the tea page
//  - the first time nothing is taken off (we can't tell what the cluster had before)
// Ranges that have ended are left as they are. Anything the two sides disagree on is a conflict: kept on the safe side
// (away rather than not) and described, so the person can check.
function away_merge(sheet, prev, incoming, today){
  var rows = sheet.map(function(r){ return Object.assign({}, r); });
  var added = [], removed = [], conflicts = [];
  var find = function(list, r){ for (var i = 0; i < list.length; i++) if (away_key(list[i]) === away_key(r)) return i; return -1; };
  var overlapping = function(r){ return rows.filter(function(x){ return away_key(x) !== away_key(r) && x.from <= r.to && r.from <= x.to; }); };
  var future = function(r){ return r.to >= today; };
  (prev || []).filter(function(p){ return future(p) && find(incoming, p) < 0; }).forEach(function(p){
    var i = find(rows, p);
    if (i >= 0){ removed.push(rows[i]); rows.splice(i, 1); return; }
    var near = overlapping(p);
    if (near.length) conflicts.push(away_label(p) + ' was taken off on the cluster, but had been changed on the tea page to ' + near.map(away_label).join(', ') + ': kept that.');
  });
  incoming.filter(future).forEach(function(c){
    var i = find(rows, c);
    if (i >= 0){
      if (c.reason && rows[i].reason && c.reason !== rows[i].reason) conflicts.push(away_label(c) + ': kept the reason "' + rows[i].reason + '" from the tea page (the cluster says "' + c.reason + '").');
      return;
    }
    if (prev && find(prev, c) >= 0){
      conflicts.push(away_label(c) + ' is still on the cluster, but was taken off on the tea page: left off.');
      return;
    }
    var near = overlapping(c);
    if (near.length) conflicts.push(away_label(c) + ' overlaps ' + near.map(away_label).join(', ') + ' from the tea page: kept both.');
    rows.push(c);
    added.push(c);
  });
  rows.sort(function(a, b){ return a.from < b.from ? -1 : a.from > b.from ? 1 : (a.to < b.to ? -1 : a.to > b.to ? 1 : 0); });
  return {rows: rows, added: added, removed: removed, conflicts: conflicts};
}

// "2026/12/01<TAB>2026/12/05<TAB>reason" lines, as the cluster keeps them, or [{from, to, reason}]
function cluster_ranges(ranges){
  if (!Array.isArray(ranges)) throw new Error('No away dates sent.');
  if (ranges.length > 200) throw new Error('Too many away dates.');
  return ranges.map(function(r){
    var norm = function(s){ var m = String(s || '').trim().match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/); return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : ''; };
    var out = {from: norm(r.from), to: norm(r.to), reason: String(r.reason || '').trim().slice(0, 200)};
    if (!out.from || !out.to || !parse_iso_date(out.from) || !parse_iso_date(out.to)) throw new Error('Not a date: ' + JSON.stringify(r));
    if (out.to < out.from) throw new Error('The end is before the start: ' + out.from + ' – ' + out.to);
    return out;
  });
}

function away_sheet_rows(sheet){
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 2, last - 1, 3).getValues().map(function(r){
    var f = to_date(r[0]), t = to_date(r[1]);
    return f && t ? {from: fmt_iso_date(f), to: fmt_iso_date(t), reason: String(r[2] || '')} : null;
  }).filter(Boolean);
}

function away_sheet_write(sheet, rows){
  var old = Math.max(sheet.getLastRow() - 1, 0);
  if (old) sheet.getRange(2, 2, old, 3).clearContent();
  if (rows.length) sheet.getRange(2, 2, rows.length, 3).setValues(rows.map(function(r){ return [parse_iso_date(r.from), parse_iso_date(r.to), r.reason]; }));
}

// Before every change from the cluster: what the sheet held, what it holds after, and the conflicts, in the
// "Away-date backups" tab of the bot's log sheet (so nothing the cluster does can lose dates for good)
function away_backup(person, before, after, conflicts){
  var ss = ensure_log_sheet();
  var tab = ss.getSheetByName(AWAY_BACKUP_TAB);
  if (!tab){
    tab = ss.insertSheet(AWAY_BACKUP_TAB);
    tab.appendRow(['When', 'Person', 'From', 'Before (JSON)', 'After (JSON)', 'Conflicts']);
    tab.setFrozenRows(1);
  }
  tab.appendRow([new Date(), person.name, 'cluster awaydate', JSON.stringify(before), JSON.stringify(after), conflicts.join('\n')]);
}

// The cluster's awaydate tool, after someone saved their dates there: merges them into their sheet (away_merge) and
// answers what changed, for the terminal. dry: only says what it would do.
function api_cluster_away(key, cluster_id, ranges, dry){
  check_cluster_key('away', key);
  cluster_quota('away', 60);
  cluster_id = String(cluster_id || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,32}$/.test(cluster_id)) throw new Error('That is not a cluster ID.');
  var incoming = cluster_ranges(ranges);
  var constants = get_global_constants();
  var page = notion_query(constants['notion_people_db_id'], {property: 'Active', checkbox: {equals: true}}, null, constants)
    .filter(function(p){ return plain_text(p.properties['Cluster ID']).trim().toLowerCase() === cluster_id; })[0];
  if (!page) throw new Error('Nobody on the rotas has the cluster ID ' + cluster_id + ' yet. Add it on your tea page ("Your SWC cluster ID"), then quit awaydate once more. Your dates are saved here meanwhile.');
  var person = load_people(constants)[normalise_id(page.id)];
  if (!person || !person.away_sheet) throw new Error('You have no away-dates sheet yet. Please ask the tea tsar.');
  var lock = LockService.getScriptLock();
  lock.waitLock(60 * 1000);
  try {
    var sheet = away_sheet(person);
    var before = away_sheet_rows(sheet);
    var props = PropertiesService.getScriptProperties();
    var prev = JSON.parse(props.getProperty(CLUSTER_AWAY_PREFIX + person.id) || 'null');
    var m = away_merge(before, prev, incoming, fmt_iso_date(start_of_today()));
    var changed = m.added.length || m.removed.length;
    if (!dry){
      if (changed || m.conflicts.length) away_backup(person, before, m.rows, m.conflicts);
      if (changed) away_sheet_write(sheet, m.rows);
      props.setProperty(CLUSTER_AWAY_PREFIX + person.id, JSON.stringify(incoming.filter(function(r){ return r.to >= fmt_iso_date(add_days(start_of_today(), -30)); })));
      if (changed){
        slides_log('away dates from the cluster', person.name + ': +' + m.added.length + ' −' + m.removed.length + (m.conflicts.length ? ', ' + m.conflicts.length + ' conflicts' : ''));
        cluster_away_mail(person, m, constants);
      }
    }
    var lines = [(dry ? 'Would change' : changed ? 'Updated' : 'No change to') + ' the away dates of ' + person.name + ' in the tea system.'];
    m.added.forEach(function(r){ lines.push('  + ' + away_label(r) + (r.reason ? ' (' + r.reason + ')' : '')); });
    m.removed.forEach(function(r){ lines.push('  - ' + away_label(r)); });
    if (m.conflicts.length) lines.push('Please check (' + (dry ? 'nothing was changed' : 'the old version is backed up') + '):', '  ' + m.conflicts.join('\n  '));
    lines.push('Your tea page shows all of them: ' + site_url(get_settings()).replace(/rotas\/$/, ''));
    return lines.join('\n');
  } finally {
    lock.releaseLock();
  }
}

// The person hears of every change made from the cluster (anyone there could type their cluster ID)
function cluster_away_mail(person, m, constants){
  if (!person.email) return;
  var ctx = {constants: constants, settings: get_settings()};
  var items = m.added.map(function(r){ return 'Added: ' + away_label(r) + (r.reason ? ' (' + r.reason + ')' : ''); })
    .concat(m.removed.map(function(r){ return 'Taken off: ' + away_label(r); }));
  try {
    send_mail(person.email, 'Your away dates were changed on the cluster', [
      'Your away dates in the tea system were just changed with the cluster\'s awaydate tool:', {items: items},
      m.conflicts.length ? 'Please check: ' + m.conflicts.join(' ') : '',
      'If this was not you, put them right on your tea page and tell the tea tsar.', {link: 'My tea page', url: tea_page_link_for(person.id, ctx)}
    ].filter(Boolean), constants);
  } catch (err) { Logger.log('cluster away mail: ' + err); }
}

// ---- slides: /nfs/gcommon/talks <-> the bot's "Talk slides" folder ----

// op 'list'                  -> {files: [{path, id, size, md5}], removed: [{path, size}]}
// op 'get', id, offset       -> a piece of a file (as api_site_slides)
// op 'put', path, size       -> a cluster file the bot does not have yet: {code, chunk} or {skip: why}
// op 'chunk', code, offset, data -> a piece of it (as api_slides_chunk)
function api_slides_mirror(key, op, a, b, c){
  check_cluster_key('slides', key);
  cluster_quota('slides', 2000);
  if (op === 'list'){
    return {files: slides_index(true).map(function(e){ return {path: e.dir + '/' + e.name, id: e.id, size: e.size, md5: e.md5}; }),
            removed: slides_removed().map(function(r){ return {path: r.path, size: r.size}; })};
  }
  if (op === 'get'){
    var e = slides_index().filter(function(x){ return x.id === String(a); })[0];
    if (!e) throw new Error('No such file.');
    return slides_read(e, b);
  }
  if (op === 'put') return cluster_put(String(a || ''), Number(b));
  if (op === 'chunk') return slides_put(a, b, c, function(up){ return up.by === 'cluster'; });
  throw new Error('Unknown operation.');
}

function cluster_put(path, size){
  var m = path.match(/^([A-Za-z]+)\/([^\/]+)$/);
  var dir = m ? m[1] : '', name = m ? m[2] : '';
  var type = slides_type_of(dir);
  if (!type) return {skip: 'not one of the talk folders'};
  if (!SLIDES_NAME_RE.test(name) || /[^\w.\- ]/.test(name)) return {skip: 'name is not YYYY-MM-DD_Name.pdf'};
  if (slides_index().some(function(e){ return e.dir === dir && e.name === name; })) return {skip: 'already there'};
  if (slides_removed().some(function(r){ return r.path === path; })) return {skip: 'removed by its speaker'};
  var date = name.match(SLIDES_NAME_RE);
  var constants = get_global_constants();
  var day = date[1] + '-' + date[2] + '-' + date[3];
  var rows = notion_query(constants['notion_talk_db_id'], {and: [{property: 'Type', select: {equals: type}}, {property: 'Date', date: {equals: day}}]}, null, constants);
  var slot = rows.length === 1 ? normalise_id(rows[0].id) : '';
  // its speaker added slides on the bot already: the cluster's copy would only double them (other files from the cluster
  // for the same talk, e.g. of a second speaker, still come)
  if (slides_index().some(function(e){ return !e.from_cluster && (slot ? e.slot === slot : e.dir === dir && e.date === day); })) return {skip: 'its speaker added slides on the bot already'};
  return slides_begin(dir, name, size, {slot: slot, by: 'cluster', who: 'the cluster (/nfs/gcommon/talks)', whole: false});
}
