// The tea page's back end (web app, runs as the bot, open to anyone). The page itself is static, on GitHub Pages
// (site/index.html), because Apps Script web pages don't open for people signed in to several Google accounts;
// it calls the api_* functions below through doPost. Old links to this address get a link to the same place there.
//
// SECURITY: a web page can call every top-level function of this project through google.script.run, so this
// project must contain only doGet, doPost and these thin wrappers. All logic lives in "Gatsby Tea Automation", used
// as the library TeaBot; each api_* function there checks the visitor's personal code or the unit key.

const PAGE_PARAMS = {t: /^[0-9a-f]{40}$/, confirm: /^[0-9a-f]{32}$/, swap: /^[0-9a-f]{32}$/, undo: /^[0-9a-f]{32}$/, cancel: /^[0-9a-f]{32}$/, leave: /^1$/, slides: /^[0-9a-f]{32}$/, k: /^[\w-]{6,64}$/};

function doGet(e){
  var p = (e && e.parameter) || {};
  var settings = {};
  try { settings = TeaBot.get_settings(); } catch (err) { console.log('settings: ' + err); }
  var q = Object.keys(PAGE_PARAMS).filter(function(k){ return PAGE_PARAMS[k].test(p[k] || ''); }).map(function(k){ return k + '=' + p[k]; });
  var url = (settings.PAGE_URL || '') + (q.length ? '?' + q.join('&') : '');
  return HtmlService.createHtmlOutput('<style>body{font:16px/1.5 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;max-width:560px;margin:40px auto;padding:0 16px}</style>' +
      '<p>The tea page has moved.</p><p><a href="' + url + '" target="_top">Open the tea page</a></p>')
    .setTitle('Gatsby tea')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// The page calls the api_* functions below with an anonymous POST. Only the api_* functions of this project can
// be called; each one checks the visitor's personal code or the unit key.
function doPost(e){
  var t0 = Date.now(), out;
  try {
    var req = JSON.parse(e.postData.contents);
    var fn = /^api_\w+$/.test(req.fn) ? globalThis[req.fn] : null;
    if (typeof fn !== 'function') throw new Error('Unknown call.');
    out = {ok: true, result: fn.apply(null, req.args || [])};
  } catch (err) {
    out = {ok: false, error: String(err && err.message ? err.message : err)};
  }
  out.ms = Date.now() - t0;   // the bot's own time; the rest of what a call takes is Google's
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function api_state(token){ return TeaBot.api_state(token); }
function api_swap(token, row_id, duty, to_id){ return TeaBot.api_swap(token, row_id, duty, to_id); }
function api_swap_request(code){ return TeaBot.api_swap_request(code); }
function api_answer_swap(code, accept){ return TeaBot.api_answer_swap(code, accept); }
function api_answer_swap_mine(token, code, accept){ return TeaBot.api_answer_swap_mine(token, code, accept); }
function api_withdraw_swap(token, code){ return TeaBot.api_withdraw_swap(token, code); }
function api_takeable(token){ return TeaBot.api_takeable(token); }
function api_take_over(token, row_id, duty, from_id){ return TeaBot.api_take_over(token, row_id, duty, from_id); }
function api_swap_undo_info(code){ return TeaBot.api_swap_undo_info(code); }
function api_undo_swap(code){ return TeaBot.api_undo_swap(code); }
function api_title(token, row_id, title, description){ return TeaBot.api_title(token, row_id, title, description); }
function api_cancel(token, row_id, reason, duty, announce){ return TeaBot.api_cancel(token, row_id, reason, duty, announce); }
function api_cancel_preview(token, row_id, duty){ return TeaBot.api_cancel_preview(token, row_id, duty); }
function api_withdraw_cancellation(token, code){ return TeaBot.api_withdraw_cancellation(token, code); }
function api_cancel_request(code){ return TeaBot.api_cancel_request(code); }
function api_answer_cancellation(code, approve){ return TeaBot.api_answer_cancellation(code, approve); }
function api_cant_make_it(token, row_id, duty){ return TeaBot.api_cant_make_it(token, row_id, duty); }
function api_add_away(token, from, to, reason){ return TeaBot.api_add_away(token, from, to, reason); }
function api_remove_away(token, row_number){ return TeaBot.api_remove_away(token, row_number); }
function api_set_unavailable(token, days){ return TeaBot.api_set_unavailable(token, days); }
function api_change_email(token, new_email){ return TeaBot.api_change_email(token, new_email); }
function api_confirm_email(code){ return TeaBot.api_confirm_email(code); }
function api_link_people(key){ return TeaBot.api_link_people(key); }
function api_request_link(key, person_id){ return TeaBot.api_request_link(key, person_id); }
function api_page_icon(){ return TeaBot.api_page_icon(); }
function api_request_link_by_email(email){ return TeaBot.api_request_link_by_email(email); }
function api_leave_info(token){ return TeaBot.api_leave_info(token); }
function api_leave(token){ return TeaBot.api_leave(token); }
function api_leave_by_name(key, person_id){ return TeaBot.api_leave_by_name(key, person_id); }
function api_site_leave(token, person_id){ return TeaBot.api_site_leave(token, person_id); }
function api_rotas(token){ return TeaBot.api_rotas(token); }
// the Gatsby Rotas site (site/rotas/)
function api_site_people(){ return TeaBot.api_site_people(); }
function api_site_request_link(person_id){ return TeaBot.api_site_request_link(person_id); }
function api_site_sign_in(code){ return TeaBot.api_site_sign_in(code); }
function api_site_sign_in_token(token){ return TeaBot.api_site_sign_in_token(token); }
function api_site_bundle(key, token){ return TeaBot.api_site_bundle(key, token); }
function api_site_edit_page(token, slug, ops){ return TeaBot.api_site_edit_page(token, slug, ops); }
function api_site_talks(key, token){ return TeaBot.api_site_talks(key, token); }
function api_site_slot(key, token, id){ return TeaBot.api_site_slot(key, token, id); }
function api_site_save_slot(token, slot){ return TeaBot.api_site_save_slot(token, slot); }
function api_site_delete_slot(token, id){ return TeaBot.api_site_delete_slot(token, id); }
function api_site_cancel_slot(token, id, reason, options){ return TeaBot.api_site_cancel_slot(token, id, reason, options); }
function api_site_save_person(token, person){ return TeaBot.api_site_save_person(token, person); }
function api_site_save_rule(token, rule){ return TeaBot.api_site_save_rule(token, rule); }
function api_site_import_pages(token, pages, replace){ return TeaBot.api_site_import_pages(token, pages, replace); }
function api_site_photos(key, token){ return TeaBot.api_site_photos(key, token); }
function api_site_save_photo(token, person_id, uri, large){ return TeaBot.api_site_save_photo(token, person_id, uri, large); }
function api_site_set_rota(token, rota, on, off){ return TeaBot.api_site_set_rota(token, rota, on, off); }
function api_site_access(token){ return TeaBot.api_site_access(token); }
function api_site_save_access(token, entry){ return TeaBot.api_site_save_access(token, entry); }
function api_site_remove_access(token, id){ return TeaBot.api_site_remove_access(token, id); }
function api_debug_state(token, person_id){ return TeaBot.api_debug_state(token, person_id); }
// talk slides (Slides.js) and the SWC cluster (Cluster.js)
function api_slides_start(token, slot_id, size){ return TeaBot.api_slides_start(token, slot_id, size); }
function api_slides_chunk(token, code, offset, data){ return TeaBot.api_slides_chunk(token, code, offset, data); }
function api_slides_remove(token, slot_id){ return TeaBot.api_slides_remove(token, slot_id); }
function api_site_slides(key, token, id, offset){ return TeaBot.api_site_slides(key, token, id, offset); }
function api_set_cluster_id(token, cluster_id){ return TeaBot.api_set_cluster_id(token, cluster_id); }
function api_site_set_cluster_ids(token, list){ return TeaBot.api_site_set_cluster_ids(token, list); }
function api_cluster_setup(token){ return TeaBot.api_cluster_setup(token); }
function api_cluster_away(key, cluster_id, ranges, dry){ return TeaBot.api_cluster_away(key, cluster_id, ranges, dry); }
function api_slides_mirror(key, op, a, b, c){ return TeaBot.api_slides_mirror(key, op, a, b, c); }
// anonymous diagnostics from both pages (site/telemetry.js)
function api_telemetry(batch){ return TeaBot.api_telemetry(batch); }

// run once from the editor after creating the project, to grant it the bot's permissions. (The page's
// address is the PAGE_URL setting in the Automation tab of the constants sheet.)
function authorize(){
  Logger.log('Tea page address known to the automation: ' + TeaBot.get_settings().PAGE_URL);
}
