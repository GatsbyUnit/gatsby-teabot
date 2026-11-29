// Where things live:
//  - the shared constants sheet, first tab: IDs and emails (read by the old scripts too)
//  - the same spreadsheet, "Automation" tab: this project's switches, one row per setting with a
//    description; "Automation reminders" tab: dated reminders for organisers. Edit them there.
//  - Script Properties: only things the script manages itself (IDs of the form and log it created,
//    last-seen calendar state). Nobody needs to edit these.

const CONST_SHEET_ID = '1ZH80lgLYGEfc4d_lp4awKlKyMEUqnbMS122Cgf4wyl4';
const SETTINGS_TAB = 'Automation';
const REMINDERS_TAB = 'Automation reminders';

// response sheet of the "Edit Talk Title / Description" form, used to find the form itself
const TITLE_FORM_RESPONSE_SHEET_ID = '1XeSjwN9z9WnkW4_4E8Cocbr-bmGHIMwEPfKshbxKOCw';

// old swap form, used for links until the dropdown form is live
const OLD_SWAP_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdhhA06B3jW4vdns7FTCop02oyIrW40PzaouHNrSN09aWn49Q/viewform';
const OLD_SWAP_FORM_ENTRIES = { date: 'entry.1526923741', slot_type: 'entry.129875296', duty: 'entry.918272115' };

// [key, default, description shown in the Automation tab]
const SETTINGS = [
  ['DRY_RUN', 'TRUE', 'TRUE = the bot only watches and emails what it would do. FALSE = it updates the rota data and the calendar. Set back to TRUE to pause it at any time.'],
  ['SYNC_TYPES', 'TNJC', 'Rotas the bot watches: it compares the calendar with the site and emails the rota organiser about differences (comma-separated slot types, e.g. TNJC, MLJC, Coffee Cleaning).'],
  ['LIVE_TYPES', 'TNJC', 'Of the watched rotas, the ones the bot may actually change (fix titles, record hand edits, add links). The others are only reported. Ignored while DRY_RUN is TRUE.'],
  ['LOOKBACK_DAYS', '60', 'How far back hand edits of past calendar events are copied into the site (keeps the rota fair).'],
  ['SWAP_HORIZON_DAYS', '120', 'How far ahead the swap form lists slots.'],
  ['INVITE_TYPES', '', 'Rotas whose people on duty get a calendar invitation for their slot (comma-separated, e.g. TNJC, MLJC; live rotas only). Declining does not take anyone off the rota: the bot emails them how to swap instead.'],
  ['LINKS_IN_EVENTS', 'TRUE', 'Add "swap your slot" and "edit title" links to upcoming calendar events.'],
  ['GO_LIVE_ON', '', 'Optional date (YYYY-MM-DD). While DRY_RUN is TRUE, the bot switches itself live on this date and emails the organiser. Clear it to cancel.'],
  ['HANDBOOK_URL', '', 'Link to the organiser handbook, included in reminder emails.'],
  ['PAGE_URL', '', 'Address of the tea page (GitHub Pages: https://gatsbyunit.github.io/gatsby-teabot/; also read by the reminder emails of the old Cron Jobs).'],
  ['PAGE_KEY', '', 'Unit key in the general tea-page link (calendar events, emails to several people); without it, the page shows nothing to someone who only knows its public address. Any random letters and digits. Changing it breaks the general links already sent; the calendar events get the new one within the hour.'],
  ['FAVICON_URL', '', 'Optional browser-tab icon of the tea page: an image address ending in .png (a Drive image shared by link: https://lh3.googleusercontent.com/d/<file id>#.png). Kept here rather than in the public repo.'],
  ['AUTO_TYPES', '', 'Rotas the bot schedules by itself (comma-separated: TNJC, MLJC, Coffee Cleaning, talks). Every Monday it plans and fills the slots up to AUTO_WEEKS ahead and emails the organiser the list; three days later they go on the calendar and the people on duty are told. Empty = organisers plan by hand on their tea page.'],
  ['AUTO_WEEKS', '6', 'How many weeks ahead the autopilot keeps a rota planned.'],
  ['CLOSED_DATES', '12-24..01-01', 'Days no slots are planned on, for every rota (bank holidays are skipped anyway): dates or ranges, comma-separated. MM-DD repeats every year, YYYY-MM-DD is one date. E.g. 12-24..01-01 (UCL Christmas closure), 2027-03-15..2027-03-19 (retreat).']
];

// managed by the script itself, kept in Script Properties
const MACHINE_KEYS = ['LOG_SHEET_ID', 'SWAP_FORM_ID', 'LAST_BACKUP_ID', 'SITE_PAGES_SHEET_ID', 'STORE_SHEET_ID', 'SITE_PHOTOS_FOLDER_ID'];

var settings_cache = null;
var constants_cache = null;
var const_book_cache = null;

// the constants spreadsheet, opened once per run (the constants, settings and reminders all live in it)
function const_book(){
  return const_book_cache || (const_book_cache = SpreadsheetApp.openById(CONST_SHEET_ID));
}

// What the bot reads from the constants book, in one go: column B of the first tab (the constants), the Automation tab
// (settings) and the Automation reminders tab. Kept in the cache while the book hasn't changed (SheetCache.js).
const CONST_CACHE_KEY = 'sheets:constants';
var const_values_cache = null;

function const_values(){
  return const_values_cache || (const_values_cache = sheet_cached(CONST_CACHE_KEY, [CONST_SHEET_ID], function(){
    var book = const_book();
    var rows = function(name, width){
      var sheet = book.getSheetByName(name);
      return sheet && sheet.getLastRow() >= 2 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
    };
    var first = book.getSheets()[0];
    return {constants: first ? first.getRange(1, 2, 28, 1).getValues() : [], settings: rows(SETTINGS_TAB, 2), reminders: rows(REMINDERS_TAB, 5)};
  }));
}

// after the bot wrote to the constants book
function const_changed(){
  const_values_cache = constants_cache = settings_cache = null;
  sheet_forget(CONST_CACHE_KEY);
}

function get_global_constants(){
  if (!constants_cache){
    var b = const_values().constants;
    var row = function(n){ return b[n - 1] ? b[n - 1][0] : ''; };
    constants_cache = {
      'admin_email': row(2),
      'mljc_admin_email': row(3),
      'tnjc_admin_email': row(4),
      'coffee_admin_email': row(5),
      'unit_wide_email': row(7),
      'mljc_email': row(8),
      'tnjc_email': row(9),
      'csnjc_email': row(10),
      'gatsby_zoom_link': row(11),
      'identity_mapping_id': row(19),
      'google_calendar_id': row(20),
      'notion_people_db_id': row(22),  // 22-24: the old Notion database ids, now names of the rota data tables (Store.js)
      'notion_rota_rules_db_id': row(23),
      'notion_talk_db_id': row(24),
      'coffee_email': row(26),
      'gatsby_admin_email': row(28),   // unit admin (Zoom set-up)
    };
  }
  return Object.assign({}, constants_cache);
}

function get_settings(){
  if (settings_cache) return settings_cache;
  var tab = read_settings_tab();
  var props = PropertiesService.getScriptProperties().getProperties();
  var s = {};
  SETTINGS.forEach(function(row){
    var k = row[0];
    s[k] = (k in tab && String(tab[k]).trim() !== '') ? String(tab[k]).trim() : row[1];
  });
  MACHINE_KEYS.forEach(function(k){ s[k] = props[k] || ''; });
  s.dry_run = s.DRY_RUN.toLowerCase() !== 'false';
  s.sync_types = split_list(s.SYNC_TYPES);
  s.live_types = split_list(s.LIVE_TYPES);
  s.invite_types = split_list(s.INVITE_TYPES);
  s.lookback_days = parseInt(s.LOOKBACK_DAYS, 10);
  s.swap_horizon_days = parseInt(s.SWAP_HORIZON_DAYS, 10);
  s.links_in_events = s.LINKS_IN_EVENTS.toLowerCase() === 'true';
  s.auto_rotas = auto_rotas_of(s.AUTO_TYPES);
  s.auto_weeks = parseInt(s.AUTO_WEEKS, 10) || 6;
  s.closed_days = parse_closed(s.CLOSED_DATES);
  s.date_reminders = read_reminders_tab();
  settings_cache = s;
  return s;
}

function set_setting(key, value){
  settings_cache = null;
  if (MACHINE_KEYS.indexOf(key) >= 0){
    PropertiesService.getScriptProperties().setProperty(key, String(value));
    bot_sheet_ids_cache = null;
    return;
  }
  var sheet = ensure_settings_tabs().getSheetByName(SETTINGS_TAB);
  var keys = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues().map(function(r){ return r[0]; });
  var i = keys.indexOf(key);
  if (i < 0) throw new Error('Unknown setting ' + key);
  sheet.getRange(i + 1, 2).setValue(value);
  const_changed();
}

function read_settings_tab(){
  var out = {};
  const_values().settings.forEach(function(r){ if (r[0]) out[r[0]] = r[1]; });
  return out;
}

// rows of {month, day, type, subject, body}; blank rows ignored
function read_reminders_tab(){
  return const_values().reminders
    .filter(function(r){ return r[0] && r[1] && r[3]; })
    .map(function(r){ return {month: Number(r[0]), day: Number(r[1]), type: String(r[2]).trim() || 'TNJC', subject: String(r[3]), body: String(r[4])}; });
}

// creates the two tabs in the constants spreadsheet if missing, and adds any settings that are new
function ensure_settings_tabs(){
  var ss = SpreadsheetApp.openById(CONST_SHEET_ID);
  var sheet = ss.getSheetByName(SETTINGS_TAB);
  if (!sheet){
    sheet = ss.insertSheet(SETTINGS_TAB, ss.getSheets().length);
    sheet.appendRow(['Setting', 'Value', 'What it does']);
    sheet.getRange(1, 1, 1, 3).setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.setColumnWidth(1, 190);
    sheet.setColumnWidth(2, 140);
    sheet.setColumnWidth(3, 620);
  }
  var existing = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues().map(function(r){ return r[0]; });
  SETTINGS.forEach(function(row){
    if (existing.indexOf(row[0]) < 0) sheet.appendRow(row);
  });
  sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).setNumberFormat('@');  // keep TRUE/FALSE and lists as typed

  var rem = ss.getSheetByName(REMINDERS_TAB);
  if (!rem){
    rem = ss.insertSheet(REMINDERS_TAB, ss.getSheets().length);
    rem.appendRow(['Month', 'Day', 'Rota (organiser who gets it)', 'Subject', 'Text']);
    rem.getRange(1, 1, 1, 5).setFontWeight('bold');
    rem.setFrozenRows(1);
    rem.setColumnWidth(4, 320);
    rem.setColumnWidth(5, 620);
    DEFAULT_DATE_REMINDERS.forEach(function(r){ rem.appendRow([r.month, r.day, r.type, r.subject, r.body]); });
  }
  const_changed();
  return ss;
}

// The bot's own sheets ("Gatsby Rotas data", "Gatsby Rotas pages") are written by the bot alone: red tabs, a red
// heading row carrying the warning as a note, and warning-only protection, so a hand edit asks first. The bot's
// own writes are not affected.
const BOT_SHEET_WARNING = 'MANAGED BY THE TEA BOT. DO NOT EDIT BY HAND: edit on the Gatsby Rotas site.';

function guard_sheet(sheet){
  sheet.setTabColor('#cc0000');
  sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).setFontColor('#cc0000').setFontWeight('bold').setNote(BOT_SHEET_WARNING);
  if (!sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) sheet.protect().setWarningOnly(true).setDescription(BOT_SHEET_WARNING);
  return sheet;
}

// once, from the editor: guards the bot's sheets made before guard_sheet existed (running it again is harmless)
function guard_bot_sheets(){
  var books = [store_spreadsheet(), site_pages_sheet().getParent()].filter(Boolean);
  var done = [];
  books.forEach(function(ss){
    ss.getSheets().forEach(function(sheet){ guard_sheet(sheet); done.push(ss.getName() + ' / ' + sheet.getName()); });
  });
  Logger.log('Guarded: ' + done.join(', '));
  return done;
}

// whether the bot may write for this rota right now
function is_live(ctx, type){
  return !ctx.settings.dry_run && ctx.settings.live_types.indexOf(type) >= 0;
}

function split_list(str){
  return String(str).split(',').map(function(x){ return x.trim(); }).filter(function(x){ return x !== ''; });
}

function admin_email_for_type(type, constants){
  if (type === 'TNJC') return constants['tnjc_admin_email'];
  if (type === 'MLJC') return constants['mljc_admin_email'];
  if (type === 'Coffee Cleaning') return constants['coffee_admin_email'];
  return constants['admin_email'];
}
