// The bot's sheets, kept in the script cache.
//
// Opening a spreadsheet and reading it takes Apps Script up to a second, and every call of the site and the tea page
// read several: the constants book, the identity sheet, the rota data's people and access list, the site's pages.
// That was most of what a visitor waited for. What the bot reads from them is now kept in the script cache with the
// Drive version of the file it came from. Each run asks Drive for the versions of these files once (a fraction of a
// second) and reads a sheet again only when its file has changed since, whoever changed it: a hand edit, the Cron
// Jobs or the bot. The bot's own writes also drop what they change at once (sheet_forget), in case Drive takes a
// moment to count a change. Without a version (Drive did not answer) a sheet is read as before.
//
// The versions come in one batch request to the Drive API: one URL fetch per run, as the Rotas site asks every minute
// while it is open and URL fetches have a daily quota.

const SHEET_CACHE_SECONDS = 6 * 3600;   // the most CacheService keeps; the hourly sync reads the sheets again anyway
const DRIVE_BATCH_URL = 'https://www.googleapis.com/batch/drive/v3';
var bot_sheet_ids_cache = null;         // this run's
var drive_versions_cache = null;        // {file id: version, '' when unknown}, this run's

// The files of the bot's sheets. The identity sheet's id is in the constants; the one seen last is kept in the Script
// Property IDENTITY_SHEET_ID, so that its version is asked for together with the others.
function bot_sheet_ids(){
  if (!bot_sheet_ids_cache){
    var p = PropertiesService.getScriptProperties().getProperties();
    bot_sheet_ids_cache = {constants: CONST_SHEET_ID, store: p.STORE_SHEET_ID || '', pages: p.SITE_PAGES_SHEET_ID || '', identity: p.IDENTITY_SHEET_ID || ''};
  }
  return bot_sheet_ids_cache;
}

function note_identity_file(id){
  id = String(id || '');
  if (!id || bot_sheet_ids().identity === id) return;
  try { PropertiesService.getScriptProperties().setProperty('IDENTITY_SHEET_ID', id); } catch (err) { /* asked for on its own then */ }
  bot_sheet_ids_cache.identity = id;
}

// The Drive version of a file ('' if Drive did not say); the first call of a run asks for all the bot's sheets at once.
function drive_version(file_id){
  file_id = String(file_id || '');
  if (!file_id) return '';
  if (!drive_versions_cache){
    var ids = bot_sheet_ids();
    drive_versions_cache = drive_versions_fetch([ids.constants, ids.store, ids.pages, ids.identity, file_id]);
  }
  if (!(file_id in drive_versions_cache)) Object.assign(drive_versions_cache, drive_versions_fetch([file_id]));
  return drive_versions_cache[file_id];
}

function drive_versions_fetch(ids){
  var out = {};
  ids = ids.filter(function(id, i){ return id && ids.indexOf(id) === i; });
  ids.forEach(function(id){ out[id] = ''; });
  if (!ids.length) return out;
  try {
    var boundary = 'teabot_versions';
    var body = ids.map(function(id, i){
      return '--' + boundary + '\r\nContent-Type: application/http\r\nContent-ID: <' + i + '>\r\n\r\n' +
             'GET /drive/v3/files/' + encodeURIComponent(id) + '?fields=version&supportsAllDrives=true\r\n\r\n';
    }).join('') + '--' + boundary + '--';
    var res = UrlFetchApp.fetch(DRIVE_BATCH_URL, {method: 'post', contentType: 'multipart/mixed; boundary=' + boundary, payload: body,
                                                 headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions: true});
    if (res.getResponseCode() !== 200) throw new Error('Drive answered ' + res.getResponseCode());
    Object.assign(out, drive_batch_versions(res.getContentText(), ids));
  } catch (err) {
    Logger.log('Drive versions: ' + err);
  }
  return out;
}

// {file id: version} from the parts of a batch answer that went well (Content-ID <response-i> answers the i-th file)
function drive_batch_versions(text, ids){
  var out = {};
  String(text).split(/Content-ID:\s*<response-/i).slice(1).forEach(function(part){
    var id = ids[parseInt(part, 10)];
    var status = /HTTP\/[\d.]+\s+(\d{3})/.exec(part);
    var version = /"version"\s*:\s*"?(\d+)/.exec(part);
    if (id && status && status[1] === '200' && version) out[id] = version[1];
  });
  return out;
}

// What read() gives for these files: from the cache while none of them has changed since it was read, else read now
// (and kept). Without versions, kept for fallback_seconds if given (the old time-limited caches), else read every
// time. Goes through JSON on the way; dates stay dates.
function sheet_cached(key, file_ids, read, fallback_seconds){
  var versions = file_ids.map(drive_version);
  var tag = versions.every(Boolean) ? file_ids.map(function(id, i){ return id + '@' + versions[i]; }).join(' ') : '';
  var keep = tag ? SHEET_CACHE_SECONDS : fallback_seconds || 0;
  if (keep){
    var hit = null;
    try { hit = cache_get_big(key); } catch (err) { hit = null; }
    if (hit && hit.tag === tag && 'data' in hit) return unpack_dates(hit.data);
  }
  var data = read();
  if (keep){
    try { cache_put_big(key, {tag: tag, data: pack_dates(data)}, keep); } catch (err) { /* too big for the cache: read again next time */ }
  }
  return data;
}

// after the bot changed a sheet: what was kept of it goes at once
function sheet_forget(key){
  try { CacheService.getScriptCache().remove(key); } catch (err) { /* it is checked against the file's version anyway */ }
}

function pack_dates(v){
  if (v instanceof Date) return {$date: v.getTime()};
  if (Array.isArray(v)) return v.map(pack_dates);
  if (v && typeof v === 'object'){
    var o = {};
    Object.keys(v).forEach(function(k){ o[k] = pack_dates(v[k]); });
    return o;
  }
  return v;
}

function unpack_dates(v){
  if (Array.isArray(v)) return v.map(unpack_dates);
  if (v && typeof v === 'object'){
    var keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$date' && typeof v.$date === 'number') return new Date(v.$date);
    var o = {};
    keys.forEach(function(k){ o[k] = unpack_dates(v[k]); });
    return o;
  }
  return v;
}
