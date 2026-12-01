// Talk slides: PDFs in the bot's Drive, laid out as on the cluster ("Talk slides/<Research|Tea|MLJC|TNJC|External>/
// YYYY-MM-DD_Name.pdf", like /nfs/gcommon/talks). The Gatsby Rotas site shows them to its signed-in visitors: under
// each talk, and in the timeline of past talks next to "Next up". The files stay private to the bot; the site reads
// them through it (api_site_slides).
//
// How slides get there:
//  - the presenter's tea page: "Your recent talks" (any size: the page sends the file in 4 MB pieces, which this
//    project hands to a Drive upload session; api_slides_start / api_slides_chunk). Organisers and the tea tsar can
//    add slides to their rota's talks, and anyone to a guest's talk (as with titles), on the site's slot page.
//  - a reply to the email the bot sends after a research or tea talk (slides_mail_due), with the PDF attached: the
//    hourly sync reads the bot's inbox (slides_inbox). The reply address carries a code (gatsby.teabot+slides-<code>@…)
//    that says whose talk it is. A file too big to attach arrives as a OneDrive / Dropbox / Drive link: the bot
//    takes it if it can open it (a Google Drive file shared by link), else it answers with the upload link.
//  - the cluster: cluster/slides_mirror.py copies new PDFs from /nfs/gcommon/talks here and ours there (Cluster.js).

const SLIDES = {
  folder: 'Talk slides',
  dirs: {'Research Talk': 'Research', 'Tea Talk': 'Tea', 'MLJC': 'MLJC', 'TNJC': 'TNJC', 'External Seminar': 'External'},
  mail_types: ['Research Talk', 'Tea Talk'],             // whose presenters get the "your slides?" email (as before)
  talk_minutes: {'Research Talk': 60, 'Tea Talk': 20},   // the email goes out once the talk is over…
  mail_window_hours: 8,                                  // …and not later than this after it (no email days late)
  max_bytes: 200 * 1024 * 1024,
  chunk: 4 * 1024 * 1024,           // upload pieces: a multiple of 256 KiB, as Drive wants
  read_chunk: 4 * 1024 * 1024,      // download pieces for the site and the cluster
  mail_mb: 15,                      // what the email says fits in a reply (Outlook and Gmail stop at 20–25 MB, and an attachment grows by a third on the way)
  recent_days: 180,                 // the tea page offers uploads for your talks this far back
  inbox_days: 14,                   // replies older than this are not looked at
  removed_max: 60                   // removed files the cluster mirror is told about (Script Properties hold 9 KB a value)
};
const SLIDES_NAME_RE = /^(\d{4})[-_](\d{2})[-_](\d{2})(?:[_ -]+(.*?))?\.pdf$/i;
const SLIDES_MAIL_PREFIX = 'slidesmail:';
const SLIDES_REQ_PREFIX = 'slidesreq:';
const SLIDES_LABEL = 'teabot-seen';

function slides_type_of(dir){
  return Object.keys(SLIDES.dirs).filter(function(t){ return SLIDES.dirs[t] === dir; })[0] || '';
}

// "2026-11-05_Ada_Lovelace.pdf": the day of the talk (London) and the speakers (or the guest), as on the cluster.
// only_id: one of several speakers, adding their own part (each keeps their own file)
function slides_name(row, people, only_id){
  var ids = only_id ? [only_id] : row.presenter_ids;
  var who = ids.map(function(id){ return people[id] ? people[id].name : ''; }).filter(Boolean);
  if (!who.length && row.guest) who = [row.guest];
  var safe = who.join(' ').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'talk';
  return fmt_iso_date(row.start) + '_' + safe.slice(0, 80) + '.pdf';
}

function slides_is_pdf(bytes){
  for (var i = 0; i < Math.min(bytes.length - 3, 1024); i++){
    if (bytes[i] === 37 && bytes[i + 1] === 80 && bytes[i + 2] === 68 && bytes[i + 3] === 70) return true;  // %PDF
  }
  return false;
}

// ---- the folders ----

var slides_dir_cache = {};

function slides_root(){
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SLIDES_FOLDER_ID');
  if (id){
    try { return DriveApp.getFolderById(id); } catch (e) { /* gone: make a new one */ }
  }
  var folder = DriveApp.getRootFolder().createFolder(SLIDES.folder);
  props.setProperty('SLIDES_FOLDER_ID', folder.getId());
  return folder;
}

function slides_dir(dir){
  if (slides_dir_cache[dir]) return slides_dir_cache[dir];
  var root = slides_root(), it = root.getFoldersByName(dir);
  return (slides_dir_cache[dir] = it.hasNext() ? it.next() : root.createFolder(dir));
}

// Drive's REST API with the bot's own authorisation (DriveApp has no ranges, upload sessions or checksums)
function drive_fetch(method, url, opts){
  opts = opts || {};
  var params = {method: method, muteHttpExceptions: true, followRedirects: false,
                headers: Object.assign({Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, opts.headers || {})};
  if (opts.payload !== undefined) params.payload = opts.payload;
  if (opts.contentType) params.contentType = opts.contentType;
  var res = UrlFetchApp.fetch(url, params);
  if (res.getResponseCode() >= 400 && !opts.any_status) throw new Error('Google Drive said ' + res.getResponseCode() + ': ' + String(res.getContentText()).slice(0, 300));
  return res;
}

function drive_list(folder_id){
  var out = [], page = '';
  do {
    var q = "'" + folder_id + "' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'";
    var res = drive_fetch('get', 'https://www.googleapis.com/drive/v3/files?pageSize=1000&q=' + encodeURIComponent(q) +
      '&fields=' + encodeURIComponent('nextPageToken,files(id,name,size,md5Checksum,description,createdTime)') + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
    var body = JSON.parse(res.getContentText());
    out = out.concat(body.files || []);
    page = body.nextPageToken || '';
  } while (page);
  return out;
}

// ---- what is there ----

// [{id, dir, type, date, who, name, slot, size, md5, added}], newest talk first; cached for six hours, dropped on
// every change (slides_forget)
function slides_index(fresh){
  if (!fresh){
    var hit = cache_get_big('slides:index');
    if (hit) return hit;
  }
  var out = [];
  Object.keys(SLIDES.dirs).forEach(function(type){
    var dir = SLIDES.dirs[type];
    drive_list(slides_dir(dir).getId()).forEach(function(f){
      var e = slides_entry(dir, f);
      if (e) out.push(e);
    });
  });
  out.sort(function(a, b){ return a.date === b.date ? (a.name < b.name ? -1 : 1) : (a.date < b.date ? 1 : -1); });
  cache_put_big('slides:index', out, 6 * 3600);
  return out;
}

function slides_entry(dir, f){
  var m = String(f.name || '').match(SLIDES_NAME_RE);
  if (!m) return null;
  return {id: String(f.id), dir: dir, type: slides_type_of(dir), date: m[1] + '-' + m[2] + '-' + m[3],
          who: String(m[4] || '').replace(/_/g, ' ').trim(), name: String(f.name),
          slot: (String(f.description || '').match(/slot:([0-9a-f]{32})/) || [])[1] || '',
          from_cluster: /added by the cluster/.test(String(f.description || '')),
          size: Number(f.size || 0), md5: String(f.md5Checksum || ''), added: String(f.createdTime || '')};
}

function slides_forget(){
  try { CacheService.getScriptCache().remove('slides:index'); } catch (e) { /* it expires anyway */ }
}

// the slides of a slot: those saved for it, or (copied from the cluster without a slot) of its kind on its day
function slides_for_row(row, index){
  var day = fmt_iso_date(row.start), dir = SLIDES.dirs[row.type];
  return index.filter(function(e){ return e.slot ? e.slot === row.id : e.dir === dir && e.date === day; });
}

// what the site shows: no checksums
function slides_for_site(){
  try {
    return slides_index().map(function(e){ return {id: e.id, dir: e.dir, type: e.type, date: e.date, who: e.who, name: e.name, slot: e.slot, size: e.size}; });
  } catch (err) {
    Logger.log('slides index: ' + err);
    return [];
  }
}

// ---- who may add or remove a talk's slides ----

function slides_slot(slot_id, constants){
  var id = normalise_id(String(slot_id || ''));
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Unknown talk.');
  var row = to_row(notion_get_page(hyphenate_id(id), constants));
  if (!SLIDES.dirs[row.type] || !row.start) throw new Error('This slot has no talk to add slides to.');
  if (is_cancelled_title(row.title)) throw new Error('This talk was cancelled.');
  return row;
}

// its presenters, the tsars of its rota (site_rights.slots: the tea tsar and unit admins have all), and, for a talk
// with nobody from the rotas presenting (a guest's), any member: the host usually has the file
function slides_may(rights, row){
  if (!rights.person || !rights.member) return false;
  if (row.presenter_ids.indexOf(rights.person) >= 0) return true;
  if (rights.slots.indexOf(row.type) >= 0) return true;
  return row.presenter_ids.length === 0;
}

function slides_editor(token, slot_id){
  var constants = get_global_constants();
  var rights = site_rights(String(token || ''), constants);
  if (!rights.person || !rights.member) throw new Error('This link is not valid any more. You can ask for a new one on the tea page.');
  var row = slides_slot(slot_id, constants);
  if (!slides_may(rights, row)) throw new Error('Only the speaker, the organisers and the tea tsar can change the slides of this talk.');
  var people = load_people(constants);
  // a speaker of a talk with several speakers has a file of their own; everyone else changes the talk's slides
  var own = row.presenter_ids.length > 1 && row.presenter_ids.indexOf(rights.person) >= 0 ? rights.person : null;
  return {constants: constants, rights: rights, row: row, people: people, own: own, name: slides_name(row, people, own),
          who: (people[rights.person] || {}).name || rights.person};
}

// ---- uploading (tea page, site, cluster) ----

// Starts an upload of `size` bytes: a Drive upload session, kept for six hours under a code. Answers {code, chunk, name}.
function api_slides_start(token, slot_id, size){
  var ed = slides_editor(token, slot_id);
  return slides_begin(SLIDES.dirs[ed.row.type], ed.name, size, {slot: ed.row.id, by: ed.rights.person, who: ed.who, whole: !ed.own});
}

// One piece: `offset` (bytes so far) and the piece as base64; every piece but the last is exactly `chunk` bytes.
// The last answers {done, id, name, message}.
function api_slides_chunk(token, code, offset, data){
  var rights = site_rights(String(token || ''), get_global_constants());
  return slides_put(code, offset, data, function(up){ return !!rights.person && up.by === rights.person; });
}

function slides_begin(dir, name, size, meta){
  size = Number(size);
  if (!(size > 0)) throw new Error('That file is empty.');
  if (size > SLIDES.max_bytes) throw new Error('That file is over ' + Math.round(SLIDES.max_bytes / 1048576) + ' MB. Please make it smaller (embedded videos are the usual reason).');
  var res = drive_fetch('post', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,md5Checksum,description,createdTime', {
    contentType: 'application/json; charset=UTF-8',
    payload: JSON.stringify({name: name, parents: [slides_dir(dir).getId()], mimeType: 'application/pdf',
                             description: (meta.slot ? 'slot:' + meta.slot + ' · ' : '') + 'added by ' + meta.who}),
    headers: {'X-Upload-Content-Type': 'application/pdf', 'X-Upload-Content-Length': String(size)}
  });
  var h = res.getHeaders(), url = h.Location || h.location;
  if (!url) throw new Error('Google Drive did not start the upload. Please try again.');
  var code = new_token().slice(0, 32);
  CacheService.getScriptCache().put('slidesup:' + code, JSON.stringify({url: url, size: size, got: 0, name: name, dir: dir, slot: meta.slot || '', by: meta.by || '', who: meta.who, whole: !!meta.whole}), 6 * 3600);
  return {code: code, chunk: SLIDES.chunk, name: name};
}

function slides_put(code, offset, data, owner){
  var cache = CacheService.getScriptCache();
  var raw = /^[0-9a-f]{32}$/.test(String(code)) ? cache.get('slidesup:' + code) : null;
  if (!raw) throw new Error('This upload has expired. Please start it again.');
  var up = JSON.parse(raw);
  if (!owner(up)) throw new Error('This upload is someone else\'s.');
  offset = Number(offset);
  var bytes = Utilities.base64Decode(String(data || ''));
  if (offset < up.got && offset + bytes.length === up.got) return {got: up.got};   // sent again: its answer got lost
  if (offset !== up.got) throw new Error('A piece went missing. Please start the upload again.');
  var last = offset + bytes.length === up.size;
  if (!bytes.length || offset + bytes.length > up.size || (!last && bytes.length !== SLIDES.chunk)) throw new Error('A piece did not fit. Please start the upload again.');
  if (offset === 0 && !slides_is_pdf(bytes)){
    cache.remove('slidesup:' + code);
    throw new Error('That is not a PDF. Please export your slides as PDF (PowerPoint, Keynote, Google Slides: File → Export / Download → PDF).');
  }
  var res = drive_fetch('put', up.url, {payload: bytes, contentType: 'application/pdf', any_status: true,
                                        headers: {'Content-Range': 'bytes ' + offset + '-' + (offset + bytes.length - 1) + '/' + up.size}});
  var status = res.getResponseCode();
  if (!last){
    if (status !== 308) throw new Error('Google Drive did not take a piece (' + status + '). Please try again.');
    up.got = offset + bytes.length;
    cache.put('slidesup:' + code, JSON.stringify(up), 6 * 3600);
    return {got: up.got};
  }
  if (status !== 200 && status !== 201) throw new Error('Google Drive did not finish the upload (' + status + '). Please try again.');
  cache.remove('slidesup:' + code);
  var file = JSON.parse(res.getContentText());
  slides_added(slides_entry(up.dir, file) || {id: file.id, name: file.name, dir: up.dir, slot: up.slot}, up.who, up.whole);
  return {done: true, id: file.id, name: file.name,
          message: 'Saved as ' + file.name + '. Members see it under the talk on the Gatsby Rotas site; the cluster copy follows within the hour.'};
}

// After a new file: the older file of the same name goes to the bin, and with `whole` (the talk's slides, not one
// speaker's part) every other file of the talk; the cluster is told
function slides_added(entry, who, whole){
  slides_forget();
  var old = slides_index(true).filter(function(e){
    return e.id !== entry.id && ((whole && entry.slot && e.slot === entry.slot) || (e.dir === entry.dir && e.name === entry.name));
  });
  old.forEach(function(e){
    try { DriveApp.getFileById(e.id).setTrashed(true); } catch (err) { Logger.log('slides bin: ' + err); }
    if (e.name !== entry.name) slides_removed_add(e);
  });
  if (old.length) slides_forget();
  slides_log('slides added', entry.dir + '/' + entry.name + ' by ' + who + (old.length ? ' (replacing ' + old.map(function(e){ return e.name; }).join(', ') + ')' : ''));
}

// Takes the talk's slides off (bin, the site, and the cluster within the hour)
function api_slides_remove(token, slot_id){
  var ed = slides_editor(token, slot_id);
  var gone = slides_for_row(ed.row, slides_index(true)).filter(function(e){ return !ed.own || e.name === ed.name; });
  if (!gone.length) return 'There were no slides for this talk.';
  gone.forEach(function(e){
    DriveApp.getFileById(e.id).setTrashed(true);
    slides_removed_add(e);
  });
  slides_forget();
  slides_log('slides removed', gone.map(function(e){ return e.dir + '/' + e.name; }).join(', ') + ' by ' + ed.who);
  return 'Removed from the site. The cluster copy goes within the hour.';
}

// files taken off, so that the cluster mirror takes its copy off too and does not bring them back: [{path, size, at}]
function slides_removed(){
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('slides:removed') || '[]'); } catch (e) { return []; }
}

function slides_removed_add(e){
  var list = slides_removed().filter(function(r){ return r.path !== e.dir + '/' + e.name; });
  list.push({path: e.dir + '/' + e.name, size: e.size || 0, at: Date.now()});
  PropertiesService.getScriptProperties().setProperty('slides:removed', JSON.stringify(list.slice(-SLIDES.removed_max)));
}

function slides_log(action, detail){
  try { ensure_log_sheet().getSheetByName(LOG_TAB).appendRow([new Date(), 'slides', 'live', '', '', action, detail]); }
  catch (e) { Logger.log('slides log: ' + e); }
}

// ---- reading (the site) ----

// a piece of a file for the site's visitors (key or token, as for the site itself): {name, size, offset, data (base64)}
function api_site_slides(key, token, id, offset){
  var constants = get_global_constants();
  var visitor = site_visitor(key, token, constants);
  if (!visitor) throw new Error('Please sign in again.');
  if (!slides_visible_to(visitor)) throw new Error('Talk slides are for members of the Unit.');
  var e = slides_index().filter(function(x){ return x.id === String(id); })[0];
  if (!e) throw new Error('These slides are no longer there.');
  return slides_read(e, offset);
}

function slides_read(e, offset){
  offset = Math.max(0, Math.floor(Number(offset) || 0));
  if (offset >= e.size) return {name: e.name, size: e.size, offset: offset, data: ''};
  var end = Math.min(e.size, offset + SLIDES.read_chunk) - 1;
  var res = drive_fetch('get', 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(e.id) + '?alt=media',
                        {headers: {Range: 'bytes=' + offset + '-' + end}});
  return {name: e.name, size: e.size, offset: offset, data: Utilities.base64Encode(res.getContent())};
}

// Slides are for the Unit, as on the cluster (only the gtalks group could read /nfs/gcommon/talks): members (their own
// code or the unit key) and unit admins, not the site's readers from outside (Access.js)
function slides_visible_to(visitor){
  if (visitor.identity || visitor.key) return true;
  return !!(visitor.entry && access_roles(visitor.entry.id, visitor.entry.email).indexOf('Unit admin') >= 0);
}

// ---- the tea page: your recent talks ----

function my_recent_talks(ctx){
  var from = add_days(start_of_today(), -SLIDES.recent_days);
  var pages = notion_query(ctx.constants['notion_talk_db_id'], {and: [
    {property: 'Date', date: {on_or_after: fmt_iso_date(from)}},
    {property: 'Date', date: {on_or_before: fmt_iso_date(add_days(start_of_today(), 1))}},
    {property: 'Presenter', relation: {contains: hyphenate_id(ctx.me.id)}}
  ]}, [{property: 'Date', direction: 'descending'}], ctx.constants);
  var index = null;
  try { index = slides_index(); } catch (err) { Logger.log('slides index: ' + err); }
  return pages.map(to_row).filter(function(row){
    return row.start && SLIDES.dirs[row.type] && !is_tentative(row) && !is_cancelled_title(row.title) && row.start.getTime() < Date.now() + 864e5;
  }).map(function(row){
    var all = index ? slides_for_row(row, index) : [];
    var mine = row.presenter_ids.length > 1 ? slides_name(row, ctx.people, ctx.me.id) : '';
    var s = all.filter(function(e){ return e.name === mine; })[0] || all[0] || null;
    return {row_id: row.id, type: row.type + (row.csnjc ? ' (CSNJC)' : ''), when: fmt_day(row.start), title: row.title, description: row.description,
            slides: s ? {id: s.id, name: s.name, size: s.size} : null, unknown: !index};
  });
}

// ---- the email after a talk ----

// Hourly (run_sync): the presenters of a research or tea talk that has just ended, once, unless the slides are up
// already. Replaces the old Cron Jobs' "Please upload your slides" reminder.
function slides_mail_due(ctx){
  if (ctx.settings.dry_run) return 0;
  var props = PropertiesService.getScriptProperties();
  var now = Date.now(), sent = 0, index = null;
  SLIDES.mail_types.forEach(function(type){
    load_rows(type, add_days(start_of_today(), -1), start_of_today(), ctx).forEach(function(row){
      if (is_tentative(row) || is_cancelled_title(row.title)) return;
      var over = row.start.getTime() + SLIDES.talk_minutes[type] * 60e3;
      if (now < over || now > over + SLIDES.mail_window_hours * 3600e3) return;
      row.presenter_ids.forEach(function(pid){
        var key = SLIDES_MAIL_PREFIX + row.id + ':' + pid;
        if (props.getProperty(key)) return;
        props.setProperty(key, String(now));   // once, even if sending fails
        var person = ctx.people[pid];
        if (!person || !person.email) return;
        index = index || slides_index();
        if (slides_for_row(row, index).length) return;
        slides_ask(row, person, ctx);
        sent++;
      });
    });
  });
  return sent;
}

function slides_ask(row, person, ctx){
  var code = new_token().slice(0, 12);
  PropertiesService.getScriptProperties().setProperty(SLIDES_REQ_PREFIX + code, JSON.stringify({slot: row.id, person: person.id, at: Date.now()}));
  var link = slides_page_link(person.id, row.id, ctx);
  var what = {'Research Talk': 'research talk', 'Tea Talk': 'tea talk'}[row.type] || 'talk';
  var name = slides_name(row, ctx.people, row.presenter_ids.length > 1 ? person.id : null);
  var blocks = [
    'Thank you for your ' + what + ' today! If you are happy to share your slides with the Unit (**PDF only**, please), either',
    {items: ['**reply to this email** with the PDF attached (up to about ' + SLIDES.mail_mb + ' MB), or',
             '**upload the PDF on your tea page**, any size: [Upload my slides](' + link + ')']},
    'Any file name will do: the bot renames it to **' + name + '** (the date and your name, as on the cluster).',
    'Members see them under your talk on the Gatsby Rotas site (sign-in only), and they are copied to the cluster (/nfs/gcommon/talks/' + SLIDES.dirs[row.type] + '). You can replace or remove them on your tea page at any time.'
  ];
  if (!row.title) blocks.push('Your talk has no title on the site yet: you can add it there too.');
  send_mail(person.email, with_emoji(row, 'presenter', 'Your slides from today\'s ' + what + '?'), blocks, ctx.constants, {reply_to: slides_reply_address(code)});
  log_row(ctx, 'slides', row.type, row.start, 'asked for slides', person.name);
}

// the person's tea page, opened at this talk (?slides=<slot>)
function slides_page_link(person_id, slot_id, ctx){
  var link = tea_page_link_for(person_id, ctx);
  return link + (link.indexOf('?') >= 0 ? '&' : '?') + 'slides=' + slot_id;
}

// gatsby.teabot+slides-<code>@gmail.com: a reply says whose talk it is, whatever the subject
function slides_reply_address(code){
  var me = bot_email();   // the bot's own account (WebApp.js); Session would need one more permission
  var at = me.lastIndexOf('@');
  return at > 0 ? me.slice(0, at) + '+slides-' + code + me.slice(at) : '';
}

// {code: {slot, person, at}} for the last inbox_days; older ones are dropped, with the "asked" markers
function slides_requests(){
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), out = {};
  var cutoff = Date.now() - SLIDES.inbox_days * 864e5;
  Object.keys(all).forEach(function(k){
    if (k.indexOf(SLIDES_REQ_PREFIX) === 0){
      var r = JSON.parse(all[k]);
      if (r.at < cutoff) props.deleteProperty(k);
      else out[k.slice(SLIDES_REQ_PREFIX.length)] = r;
    } else if (k.indexOf(SLIDES_MAIL_PREFIX) === 0 && Number(all[k]) < cutoff){
      props.deleteProperty(k);
    }
  });
  return out;
}

// ---- replies: the bot's inbox ----

// The Gmail API (not GmailApp, which the Cron Jobs would then need to be allowed too, through the TeaBot library)
function gmail_api(method, path, body){
  var params = {method: method, muteHttpExceptions: true, headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}};
  if (body){ params.contentType = 'application/json'; params.payload = JSON.stringify(body); }
  var res = UrlFetchApp.fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, params);
  if (res.getResponseCode() >= 300) throw new Error('Gmail said ' + res.getResponseCode() + ': ' + String(res.getContentText()).slice(0, 200));
  return JSON.parse(res.getContentText() || '{}');
}

function slides_label_id(){
  var cached = PropertiesService.getScriptProperties().getProperty('SLIDES_LABEL_ID');
  if (cached) return cached;
  var found = (gmail_api('get', 'labels').labels || []).filter(function(l){ return l.name === SLIDES_LABEL; })[0];
  var id = found ? found.id : gmail_api('post', 'labels', {name: SLIDES_LABEL, labelListVisibility: 'labelHide', messageListVisibility: 'show'}).id;
  PropertiesService.getScriptProperties().setProperty('SLIDES_LABEL_ID', id);
  return id;
}

// Hourly: replies to the slides emails. Each message is looked at once (label teabot-seen). Returns what it did.
function slides_inbox(ctx){
  var reqs = slides_requests();
  if (!Object.keys(reqs).length) return [];   // nobody was asked lately: nothing to look for
  var label = slides_label_id();
  var q = 'newer_than:' + SLIDES.inbox_days + 'd -from:me -label:' + SLIDES_LABEL;
  var ids = (gmail_api('get', 'messages?maxResults=50&q=' + encodeURIComponent(q)).messages || []).map(function(m){ return m.id; });
  var done = [];
  ids.forEach(function(id){
    var outcome;
    try {
      outcome = slides_message(gmail_api('get', 'messages/' + id + '?format=full'), reqs, ctx);
    } catch (err) {
      outcome = 'failed: ' + err;
      Logger.log('slides reply ' + id + ': ' + err);
    }
    gmail_api('post', 'messages/' + id + '/modify', {addLabelIds: [label]});
    if (outcome) done.push(outcome);
  });
  return done;
}

function gmail_headers(msg){
  var h = {};
  ((msg.payload && msg.payload.headers) || []).forEach(function(x){ h[x.name.toLowerCase()] = (h[x.name.toLowerCase()] ? h[x.name.toLowerCase()] + ', ' : '') + x.value; });
  return h;
}

function gmail_parts(part, out){
  out = out || [];
  if (!part) return out;
  out.push(part);
  (part.parts || []).forEach(function(p){ gmail_parts(p, out); });
  return out;
}

function gmail_text(parts){
  var plain = parts.filter(function(p){ return p.mimeType === 'text/plain' && p.body && p.body.data && !p.filename; });
  var html = parts.filter(function(p){ return p.mimeType === 'text/html' && p.body && p.body.data && !p.filename; });
  var decode = function(p){ return Utilities.newBlob(Utilities.base64DecodeWebSafe(p.body.data)).getDataAsString('UTF-8'); };
  // links in the HTML part keep their address (href) even where the text shows only a label
  return plain.map(decode).join('\n') + '\n' + html.map(decode).join('\n');
}

// What a reply holds, without fetching anything: the request it answers, and what to do with it
//   {req, from, kind: 'pdf' | 'link' | 'drive' | 'other-file' | 'auto' | 'text', part, parts, link}
function slides_classify(msg, reqs, people){
  var h = gmail_headers(msg);
  var from = String((String(h.from || '').match(/<([^>]+)>/) || [null, h.from || ''])[1]).trim().toLowerCase();
  var to = [h.to, h.cc, h['delivered-to'], h['x-original-to']].join(',');
  var m = to.match(/\+slides-([0-9a-f]{12})@/i);
  var req = m ? reqs[m[1].toLowerCase()] : null;
  if (!req && from){
    // a mail program that dropped the +slides part: the sender's latest open request
    Object.keys(reqs).map(function(k){ return reqs[k]; }).sort(function(a, b){ return b.at - a.at; }).some(function(r){
      var p = people[r.person];
      if (p && p.email && p.email.toLowerCase() === from){ req = r; return true; }
      return false;
    });
  }
  if (!req) return null;
  var out = {req: req, from: from, subject: h.subject || ''};
  if (/auto-(replied|generated)/i.test(h['auto-submitted'] || '') || /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|abwesenheit)/i.test(out.subject)) return Object.assign(out, {kind: 'auto'});
  var parts = gmail_parts(msg.payload);
  var files = parts.filter(function(p){ return p.filename && p.body && p.body.attachmentId; });
  var pdfs = files.filter(function(p){ return p.mimeType === 'application/pdf' || /\.pdf$/i.test(p.filename); })
    .sort(function(a, b){ return (b.body.size || 0) - (a.body.size || 0); });
  if (pdfs.length) return Object.assign(out, {kind: 'pdf', part: pdfs[0], count: pdfs.length});
  var text = gmail_text(parts);
  var drive = text.match(/https:\/\/(?:drive|docs)\.google\.com\/(?:file|presentation)\/d\/([\w-]{20,})/);
  if (drive) return Object.assign(out, {kind: 'drive', file_id: drive[1], link: drive[0]});
  var cloud = text.match(/https?:\/\/[^\s"'<>]*(?:1drv\.ms|onedrive\.live\.com|sharepoint\.com|dropbox\.com|wetransfer\.com|we\.tl|box\.com|icloud\.com\/iclouddrive|filesender)[^\s"'<>]*/i);
  if (cloud) return Object.assign(out, {kind: 'link', link: cloud[0]});
  var others = files.filter(function(p){ return !/^image\//.test(p.mimeType) || (p.body.size || 0) > 300 * 1024; });
  if (others.length) return Object.assign(out, {kind: 'other-file', names: others.map(function(p){ return p.filename; })});
  return Object.assign(out, {kind: 'text'});
}

function slides_message(msg, reqs, ctx){
  var c = slides_classify(msg, reqs, ctx.people);
  if (!c) return null;                       // not about slides
  if (c.kind === 'auto' || c.kind === 'text') return c.kind + ' from ' + c.from;   // an out-of-office, a "thanks": nothing to do
  var row = slides_slot(c.req.slot, ctx.constants);
  var person = ctx.people[c.req.person] || {name: c.from};
  var upload = slides_page_link(c.req.person, row.id, ctx);
  var what = {'Research Talk': 'research talk', 'Tea Talk': 'tea talk', 'External Seminar': 'seminar'}[row.type] || row.type;
  var answer = function(blocks){ send_mail(c.from, 'Your slides for the ' + what + ' on ' + fmt_day(row.start), blocks, ctx.constants); };
  var blob = null, note = '';
  if (c.kind === 'pdf'){
    var att = gmail_api('get', 'messages/' + msg.id + '/attachments/' + c.part.body.attachmentId);
    blob = Utilities.newBlob(Utilities.base64DecodeWebSafe(att.data), 'application/pdf');
    if (c.count > 1) note = 'There were ' + c.count + ' PDFs; the bot kept the biggest, ' + c.part.filename + '. To use another, upload it on your tea page.';
  } else if (c.kind === 'drive'){
    try {
      var f = DriveApp.getFileById(c.file_id);
      blob = f.getMimeType() === 'application/pdf' ? f.getBlob() : f.getAs('application/pdf');
    } catch (err) { blob = null; }
    if (!blob){
      answer(['The bot could not open the Google Drive link in your reply (it is probably not shared with "anyone with the link"). Please upload the PDF on your tea page instead, any size:',
              {link: 'Upload my slides', url: upload}]);
      return 'drive link it could not open, from ' + person.name;
    }
  }
  if (blob){
    var bytes = blob.getBytes();
    if (!slides_is_pdf(bytes)){
      answer(['What came with your reply is not a PDF the bot can read. Please upload a PDF on your tea page instead:', {link: 'Upload my slides', url: upload}]);
      return 'not a PDF, from ' + person.name;
    }
    var several = row.presenter_ids.length > 1 && row.presenter_ids.indexOf(c.req.person) >= 0;
    var name = slides_name(row, ctx.people, several ? c.req.person : null), dir = SLIDES.dirs[row.type];
    var file = slides_dir(dir).createFile(blob.setName(name).setContentType('application/pdf'));
    file.setDescription('slot:' + row.id + ' · added by ' + person.name + ' (email)');
    slides_added({id: file.getId(), name: name, dir: dir, slot: row.id}, person.name + ' (email)', !several);
    answer(['Thank you! Your slides are saved as ' + name + ': members see them under your talk on the Gatsby Rotas site, and the cluster copy follows within the hour.',
            note, 'To replace or remove them, use your tea page:', {link: 'My tea page', url: upload}].filter(Boolean));
    return 'saved ' + name + ' from ' + person.name;
  }
  if (c.kind === 'link'){
    // the file was too big to attach, so the mail program sent a link (OneDrive's usually needs a UCL sign-in)
    answer(['Your slides came as a link, which mail programs send when a file is too big to attach. The tea bot can\'t open those. Please upload the PDF on your tea page instead: any size, no sign-in.',
            {link: 'Upload my slides', url: upload}]);
    return 'link instead of a file (too big?), from ' + person.name;
  }
  answer(['The tea bot takes slides as **PDF only**, and your reply had ' + c.names.join(', ') + '. Please reply with a PDF (PowerPoint, Keynote: File → Export → PDF), or upload it on your tea page:',
          {link: 'Upload my slides', url: upload}]);
  return 'not a PDF (' + c.names.join(', ') + '), from ' + person.name;
}

// Hourly, after the calendar sync: the emails after talks, then the replies. Never stops the sync.
function slides_hourly(ctx){
  try {
    var n = slides_mail_due(ctx);
    if (n) Logger.log('slides: asked ' + n);
    clear_failures('Slides email');
  } catch (err) { notify_error('Slides email', err, ctx.constants, 3); }
  tick('slides email');
  try {
    slides_inbox(ctx).forEach(function(what){ log_row(ctx, 'slides', '', null, 'reply', what); });
    clear_failures('Slides replies');
  } catch (err) { notify_error('Slides replies', err, ctx.constants, 3); }
  tick('slides replies');
}

// Run once from the editor after deploying the Gmail permission (28 Nov 2026), so Google asks to allow it; the hourly
// sync can't run until then.
function authorize_slides(){
  Logger.log('Gmail API: ' + gmail_api('get', 'profile').emailAddress);
  Logger.log('Drive API: ' + drive_list(slides_root().getId()).length + ' files at the top of ' + slides_root().getUrl());
}
