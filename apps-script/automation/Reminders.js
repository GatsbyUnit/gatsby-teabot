// Daily: reminders for organisers, then the autopilot (Autopilot.js).
//  - fixed dates from the "Automation reminders" tab of the constants sheet (seeded with DEFAULT_DATE_REMINDERS)
// The reminders for people on duty are made here too (send_duty_reminder, below), but sent when the old Cron Jobs
// say so (two weeks, one week and on the day; coffee every day of the week).

const DEFAULT_DATE_REMINDERS = [
  {month: 4, day: 22, type: 'TNJC', subject: 'Add the first years as TNJC presenters',
   body: 'Third term has started. Add this year\'s first years as TNJC presenters on the site: open their page (People) and tick TNJC (and CSNJC if they want).'},
  {month: 10, day: 1, type: 'TNJC', subject: 'New academic year: update the TNJC mailing list and presenters',
   body: 'Add the new students to the gatsby-tnjc Google Group (Group → People → Add members; direct adding only works for Gmail addresses, others need an invite). On the site, untick TNJC / CSNJC for people who have left.'}
];

function run_daily_reminders(){
  var constants = get_global_constants();
  var failed = null;
  try {
    daily_reminders(constants, get_settings());
    clear_failures('Organiser reminders');
  } catch (err) {
    notify_error('Organiser reminders', err, constants);
    failed = err;
  }
  try {
    run_autopilot(constants, get_settings());
  } catch (err) {
    notify_error('Autopilot', err, constants);
    failed = failed || err;
  }
  try { telemetry_prune(); } catch (err) { Logger.log('telemetry prune: ' + err); }
  if (failed) throw failed;
}

function daily_reminders(constants, settings){
  var today = start_of_today();
  var handbook = settings.HANDBOOK_URL ? [{link: 'Organiser handbook', url: settings.HANDBOOK_URL}] : [];

  settings.date_reminders.forEach(function(r){
    if (today.getMonth() + 1 === r.month && today.getDate() === r.day){
      send_mail(admin_email_for_type(r.type, constants), r.subject, [r.body].concat(handbook), constants, {as: r.type});
    }
  });
}

// ---- reminders for people on duty ----
// The Cron Jobs (TalkReminder*.js) decide when and whom, and call send_duty_reminder; the email is made here, so it
// reads like every other email of the bot: HTML and plain text, the duty named as on the tea page ("Tea duty at the
// research talk", duty_label; "Research Talk Tea Duty" read as a research talk at first sight), and the talk's own
// times (event_end), not the calendar event's.

// How long a talk itself lasts, in minutes, with questions (the Gatsby Tea System guide: about 40 + 10, and 10 + 5;
// after that the audience is free to leave). The calendar event is longer (SLOT_PLANS: 15:00-16:00, 15:30-16:00):
// slack that stays on the calendar. Other slots (journal clubs, just tea, seminars, upgrade talks) keep their
// calendar times.
const TALK_MINUTES = {'Research Talk': 50, 'Tea Talk': 15};
const TALK_AIM = {'Research Talk': [40, 10], 'Tea Talk': [10, 5]};   // talk, then questions

// minutes the talk itself lasts, 0 when it has no fixed length (see TALK_MINUTES)
function talk_minutes(row){
  return TALK_MINUTES[row.type] && !is_cancelled_title(row.title) && !is_upgrade(row) ? TALK_MINUTES[row.type] : 0;
}

// when the event itself ends: a talk talk_minutes after its start (never after the calendar end), else the calendar end
function event_end(row){
  var m = talk_minutes(row);
  if (!m || !row.start) return row.end;
  var end = new Date(row.start.getTime() + m * 60e3);
  return row.end && row.end.getTime() < end.getTime() ? row.end : end;
}

// "Mon 14 Dec 2026, 15:00-15:50" (an en dash); a coffee week "Mon 14 Dec 2026 - Fri 18 Dec 2026"
function event_when(row){
  if (row.type === 'Coffee Cleaning') return fmt_day(row.start) + (row.end && fmt_day(row.end) !== fmt_day(row.start) ? ' \u2013 ' + fmt_day(row.end) : '');
  var end = event_end(row);
  var same_day = end && fmt_iso_date(end) === fmt_iso_date(row.start) && end.getTime() > row.start.getTime();
  return fmt_day(row.start) + ', ' + fmt_time(row.start) + (same_day ? '\u2013' + fmt_time(end) : '');
}

function hhmm_before(date, minutes){
  return fmt_time(new Date(date.getTime() - minutes * 60e3));
}

// The reminder for one person: {subject, blocks} for send_mail. role: 'presenter' or 'tea' (coffee cleaning: 'tea');
// when: the Cron Jobs' words, 'today', 'next week' or 'the week after next' (coffee: 'today', every day of its week);
// names: {presenters: [...], tea: [...]}, as the Cron Jobs read them (a guest speaker among the presenters); link:
// the person's tea page; today: yyyy-MM-dd; zoom: the unit's Zoom link.
function reminder_message(row, role, when, names, link, today, zoom){
  var coffee = row.type === 'Coffee Cleaning';
  var what = duty_label(row, role);
  var subject = reminder_subject(row, role, when);
  var blocks = [];
  var m = talk_minutes(row);
  var jc = row.type === 'TNJC' || row.type === 'MLJC';
  if (coffee){
    blocks.push('You are on coffee cleaning ' + (when === 'today' ? 'this week' : when) + ': **' + event_when(row) + '**.');
  } else if (role === 'tea'){
    var at = {'Research Talk': ' for the research talk', 'Tea Talk': ' for the tea talk', 'External Seminar': ' for the external seminar', 'Leaving Tea': ' for the leaving tea',
              'TNJC': ' for TNJC', 'MLJC': ' for MLJC'}[row.type] || '';
    if (row.type === 'Just Tea' || is_cancelled_title(row.title)) at = ' (just tea' + (row.type === 'Just Tea' ? '' : ': the talk is cancelled') + ')';
    blocks.push('You are on tea duty' + at + ' ' + when + ': **' + event_when(row) + '**.');
    if (m) blocks.push('Have the tea ready by **' + hhmm_before(row.start, 5) + '**, 5 minutes before the talk, and start the blue timer at ' + fmt_time(row.start) + ': **' + m + ' minutes** (the countdown button).');
    else if (row.type !== 'Just Tea' && !is_cancelled_title(row.title)) blocks.push('Have the tea ready by **' + hhmm_before(row.start, 5) + '**, 5 minutes before the start.');
  } else {
    blocks.push('You are ' + what.charAt(0).toLowerCase() + what.slice(1) + ' ' + when + ': **' + event_when(row) + '**.');
    if (m){
      var aim = TALK_AIM[row.type];
      blocks.push(cap(row.type.toLowerCase()) + 's last **' + m + ' minutes** including questions: aim for about ' + aim[0] + ' minutes and leave ' + aim[1] + ' for questions. After ' + m + ' minutes the audience is free to leave.');
    }
    if (!jc) blocks.push('Setting up Zoom in the seminar room is up to you; ask the tea tsar if you need help.');
    if (jc && (!row.title || is_tentative(row) || !row.description)) blocks.push('Add the paper (title and link) on your tea page in advance, so people can read it beforehand.');
    else if (!jc && (!row.title || is_tentative(row))) blocks.push('Add your title on your tea page when you have one: it goes on the calendar.');
  }
  var table = [];
  if (coffee){
    if (names.tea.length > 1) table.push(['In charge', names.tea.join(', ')]);
  } else {
    if (row.type !== 'Just Tea' && row.type !== 'Leaving Tea' && row.title && !is_tentative(row)) table.push(['Title', row.title]);
    if (names.presenters.length) table.push([names.presenters.length > 1 ? 'Presenters' : 'Presenter', names.presenters.join(', ')]);
    if (names.tea.length) table.push(['Tea', names.tea.join(', ')]);
    if (zoom) table.push(['Zoom', '[Join on Zoom](' + zoom + ')']);
  }
  if (table.length) blocks.push({table: table});
  if (coffee && row.description) blocks.push({heading: 'Duties'}, row.description.trim());
  if (is_own_talk(row, role)) blocks.push('Your upgrade talk stays yours; if you can\'t make it, please ask the organiser.');
  else if (can_hand_on(row, role, today)) blocks.push('Can\'t make it? Press **Can\'t make it** on your tea page by **' + fmt_day(parse_iso_date(handon_deadline(row, role))) + '**, and the bot hands it to the next person in line (you keep your turn). After that, agree it with a colleague and hand it over with Swap.');
  else blocks.push('If you can\'t make it, agree it with a colleague and hand it over with Swap on your tea page.');
  if (link) blocks.push({link: 'Open my tea page', url: link});
  return {subject: subject, blocks: blocks, priority: same_day_reminder(row, when) ? 'high' : undefined};
}

// on the day of the duty itself; not coffee, whose reminder comes every day of its week
function same_day_reminder(row, when){
  return when === 'today' && row.type !== 'Coffee Cleaning';
}

// "🍵 Reminder: tea duty at the research talk on Mon 14 Dec 2026"; on the day itself "🍵 TODAY! Tea duty at the
// research talk, 15:00" (and the email is marked important, send_mail priority)
function reminder_subject(row, role, when){
  var what = duty_label(row, role);
  if (same_day_reminder(row, when)){
    var at = row.start ? fmt_time(row.start) : '';
    return with_emoji(row, role, 'TODAY! ' + what + (at && at !== '00:00' ? ', ' + at : ''));
  }
  return with_emoji(row, role, 'Reminder: ' + what.charAt(0).toLowerCase() + what.slice(1) + (row.type === 'Coffee Cleaning' ? ' in the week of ' : ' on ') + fmt_day(row.start));
}

// Called by the Cron Jobs (TeaBot.send_duty_reminder): page, the slot as they read it from the rota data; role and
// when as for reminder_message; to: [{id, email}], the people to remind; names as for reminder_message. Each person
// gets their own email (with their own tea page link), all made before any goes out. Returns the addresses it went
// to: the Cron Jobs send their own plain reminder to anyone left out, so nobody misses one.
function send_duty_reminder(page, role, when, to, names){
  var row = to_row(page);
  var ctx = {constants: get_global_constants(), settings: get_settings()};
  var today = fmt_iso_date(start_of_today());
  var organiser = auto_organiser(rota_of_type(row.type), ctx).split(',')[0].trim();
  var mails = to.map(function(p){
    return {email: p.email, m: reminder_message(row, role, when, names, tea_page_link_for(normalise_id(p.id), ctx), today, ctx.constants['gatsby_zoom_link'])};
  });
  var sent = [];
  mails.forEach(function(x){
    try {
      send_mail(x.email, x.m.subject, x.m.blocks, ctx.constants, Object.assign(organiser ? {reply_to: organiser} : {}, x.m.priority ? {priority: x.m.priority} : {}));
      sent.push(x.email);
    } catch (err) {
      Logger.log('duty reminder to ' + x.email + ': ' + err);
    }
  });
  return sent;
}
