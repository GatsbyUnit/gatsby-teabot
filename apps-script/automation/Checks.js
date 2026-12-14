// Safe checks, run by hand from the editor (open this file and press Run: it runs the first function).
// Nothing is written to the rota data or the calendar.
//
//   send_examples()  emails the TNJC organiser one example of each kind of bot email, all marked
//                    "[Example]" and built with the real code (nobody else gets anything)
//   preview()  emails the TNJC organiser a sample message in the bot's format (to check how it looks in
//              a normal and in a terminal mail client) and logs the swap / title links the next upcoming
//              slot of each synced type would get

function send_examples(){
  var constants = get_global_constants();
  var ctx = make_context(constants, get_settings());
  var me = String(constants['tnjc_admin_email']);
  var real_send = send_mail;
  var sent = [];
  // every email below goes to the TNJC organiser only, whoever the real code would address
  send_mail = function(to, subject, blocks, c, options){
    real_send(me, '[Example] ' + subject, blocks, constants, {});
    sent.push(subject);
  };
  try {
    // two active people stand in for the example; nobody but the organiser receives anything
    var active = Object.keys(ctx.people).map(function(id){ return ctx.people[id]; }).filter(function(p){ return p.active && p.name; })
      .sort(function(a, b){ return a.name.localeCompare(b.name); });
    var person = active[0], other = active[1];
    var row = {id: 'x', url: site_url(get_settings()) + '?slot=x', type: 'TNJC', title: '', description: '', start: new Date(2026, 10, 10, 13, 30), end: null,
               presenter_ids: [person.id], tea_ids: [], csnjc: false, gcal_id: '', guest: ''};

    // 1. a swap through the tea page (sent to both people)
    send_mail(me, 'Swap done: ' + fmt_day(row.start) + ' TNJC', swap_done_blocks(row, 'presenter', other.name, person.name), constants);
    // 2. a calendar event was edited by hand, so the rota data was updated (sent to both people)
    notify_swap_from_calendar(row, {Presenter: [other.id], Tea: []}, {Presenter: [person.id]}, ['"' + person.name.replace(/e/, '') + '" was read as ' + person.name + '.'],
                              calendar_edit_text({getLastUpdated: function(){ return new Date(2026, 10, 9, 10, 25); }}, 'TNJC: ' + person.name.replace(/e/, '')), ctx);
    // 3. the bot could not tell who a name means (sent to the tea tsar, organiser in cc)
    var f = finding(row, 'uncertain_match', 'The calendar says "TNJC: Sam", but the site says "TNJC: ' + person.name + '". I could not tell for sure who is meant: "Sam" could be Sam Smith or Sam Jones. Nothing was changed. Please record the right person on the site.', false);
    send_mail(me, 'Could not match a name in the TNJC calendar', digest_blocks([f], false, ctx.log.getUrl()), constants, {as: 'tsar'});
    // 4. someone asked for their personal page link
    send_mail(me, 'Your tea page', page_link_blocks(personal_link('0'.repeat(40), ctx.settings)), constants);
    // 5. a reminder before a duty (the Cron Jobs say when and to whom; Reminders.js makes it)
    var rm = reminder_message(row, 'presenter', 'next week', {presenters: [person.name], tea: []}, personal_link('0'.repeat(40), ctx.settings),
                              fmt_iso_date(start_of_today()), constants['gatsby_zoom_link']);
    send_mail(me, rm.subject, rm.blocks, constants);
  } finally {
    send_mail = real_send;
  }
  Logger.log('Sent ' + sent.length + ' examples to ' + me + ':\n' + sent.join('\n'));
}

function preview(){
  var constants = get_global_constants();
  var ctx = make_context(constants, get_settings());
  var today = start_of_today();
  var lines = [];
  var items = [];
  ctx.settings.sync_types.forEach(function(type){
    var row = load_rows(type, today, add_days(today, 60), ctx).filter(function(r){ return !is_tentative(r); })[0];
    if (!row){ lines.push(type + ': no upcoming slot'); items.push(type + ': no upcoming slot'); return; }
    var swap = swap_link(row, ctx);
    var title = PRESENTER_TYPES.indexOf(row.type) >= 0 ? title_link(row, ctx) : null;
    lines.push(type + ' ' + fmt_day(row.start) + ' (' + format_title(row, ctx.people) + ')');
    lines.push('  swap: ' + swap);
    if (title) lines.push('  title: ' + title);
    lines.push('  footer added to the event:' + links_footer(row, ctx, false).replace(/\n/g, '\n    '));
    items.push(fmt_day(row.start) + ', ' + format_title(row, ctx.people) + ': [swap form](' + swap + ')' + (title ? ', [title form](' + title + ')' : ''));
  });
  lines.forEach(function(l){ Logger.log(l); });

  send_mail(constants['tnjc_admin_email'], 'Preview: how bot emails look', [
    'This is a sample of the new email format. Normal mail clients show this formatted version; terminal clients (mutt, alpine) show a plain-text version of the same content.',
    {heading: 'Example: a swap'},
    {table: [['Slot', 'Tue 10 Nov 2026, TNJC'], ['From', 'Ada Lovelace'], ['To', 'Alan Turing']]},
    {items: ['The site and the shared calendar are updated', 'Both people get this email', 'Reply to reach the organiser']},
    {link: 'Open on the site', url: site_url(get_settings())},
    {heading: 'Links the next slot would get'},
    {items: items}
  ], constants);
  Logger.log('Sample email sent to ' + constants['tnjc_admin_email']);
}
