// One-off (2026-12-14): the email Peter Latham should have had when Alaa Salah was typed into the 17 Dec tea talk's
// calendar event at 10:25, before 6ef12fe was live (so the bot only asked the tea tsar). Sends exactly what
// notify_guest_from_calendar sends now. Run once from the editor, then remove this file.
function run_once_notify_peter_17_dec(){
  var ctx = make_context(get_global_constants(), get_settings());
  var day = new Date(2026, 11, 17);
  var row = load_rows('Tea Talk', day, day, ctx)[0];
  if (!row || row.guest !== 'Alaa Salah' || row.presenter_ids.length){
    throw new Error('The 17 Dec tea talk is not as expected: ' + JSON.stringify(row ? {guest: row.guest, presenter: row.presenter_ids} : null));
  }
  var peter = Object.keys(ctx.people).filter(function(id){ return ctx.people[id].name === 'Peter Latham'; });
  if (peter.length !== 1) throw new Error('Peter Latham is not in People exactly once');
  var title = ctx.cal.getEventById(row.gcal_id).getTitle();
  var hand_edit = {getLastUpdated: function(){ return new Date('2026-12-14T10:25:50Z'); }};   // the bot has touched the event since
  notify_guest_from_calendar(row, peter, calendar_edit_text(hand_edit, title), ctx);
  Logger.log('Sent to ' + emails_of(peter, ctx.people).join(', ') + ' about "' + title + '"');
}
