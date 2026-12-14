# Gatsby tea bot: organiser handbook

For the tea tsar and the rota organisers. What unit members need (rules, how to swap, add a title, set away
dates) is on the Gatsby Rotas site (https://gatsbyunit.github.io/gatsby-teabot/rotas/); point people there rather
than repeating it. How the code is deployed is in the [README](../README.md).

## How it fits together
- **The Gatsby Rotas site** (schedule, people, rota rules) is the source of truth: who presents / does tea when.
  Its data lives in the bot's "Gatsby Rotas data" sheet (moved off Notion on 2026-11-11; Notion is no longer used).
  The bot's own sheets ("Gatsby Rotas data", "Gatsby Rotas pages") have red tabs and ask "Edit anyway?" before
  a hand edit: never edit them by hand, a wrong cell can break the site or the rota.
- **The gatsby.tea calendar** is generated from the site's data. Edits made by hand to an event's people are copied back into the site every hour, so the rota stays fair. Relabelled events ("UPGRADE TALK: …") are left alone; cancelled ones are recorded as cancellations (see Everyday). A talk title or description edited on the site or the tea page is copied into the event description too (text typed straight into the calendar is kept until the slot's text changes).
- **The personal tea page** is where members swap slots, add titles and set away dates; you schedule from it too. Its link is at the end of every calendar event, and reminder emails include each person's own link. Page: https://script.google.com/macros/s/AKfycbxjB4wiJ-jluRobucTdMruvxRofOwb1TXVIxgIe_vnPr06t2gg3hybxrV8Rmfp9Ufmx/exec (without a personal link it lists everyone by name and emails the chosen person their link, showing the address half hidden).
- **Settings** are in the constants sheet: first tab = emails and IDs (the old scripts read it too); tab **Automation** = the bot's switches; tab **Automation reminders** = dated reminders for organisers.
- **Registered emails and tea-page tokens** are in the identity sheet (columns C, D); away dates on the tea page or in each person's away-date sheet (the `away_dates` folder in the bot's Drive). The Cron Jobs share each sheet with the person's registered address without Drive's "shared with you" email; an address with no Google account behind it (many UCL ones) can't be shared with, so those people use their tea page.

## Everyday
- **Someone can't do their slot: "Can't make it"** on their tea page (since 26 Nov 2026 the normal way). Until 12 days before a talk (3 days before tea or coffee duty; both after the two-week reminder, which says until when, as do the later reminders), the bot hands the duty straight away to the next free person in line, by the same rules as planning (fairness queue, away dates, nobody presenting within a week of it, nobody already on the slot). The one who handed it on keeps their turn; the new person's counts. Both are emailed, the one who handed it on with an undo link; you only hear about it when nobody is free (then nothing changes and they are asked to swap). The new person can press "Can't make it" too: it passes on down the queue and never back to anyone who passed it on (Script Properties "passed:<slot>|<duty>", until the slot is over). Works on pencilled-in (tentative) slots too. Code: `CantMakeIt.js`.
- **Closer to the date, swap:** they agree it with a colleague and hand the slot over with Swap on their tea page. It goes through straight away: the site and the calendar change, and both get one email with an "Undo this swap" link (a page with an Undo button), in case it was a mistake. Either of them can undo until the slot starts, unless the slot has changed since; undo links wait in the automation's Script Properties ("swapundo:…") until used or the slot has passed. Someone can also step in from their own tea page ("Take over a slot": confirmed slots of the next 8 weeks with a duty they could be scheduled for); that goes through at once too, and the email (the same one, with the undo link) says they took it over. The email also says how it counts: the colleague has had their turn (if they are on the rota), the one who handed it over keeps theirs. (Until 26 Nov 2026 a swap waited for the colleague to accept; requests made before then, "swapreq:…", can still be answered until their slot has passed.) Changing the slot on the site, or the calendar event by hand, still works too; the bot copies calendar edits across within the hour.
- **Talk titles and abstracts:** every member can add or change the title and description of any upcoming talk, not only their own: "✎ Add title / Edit title" on the slot on the Rotas site (their own talks also on the tea page). The host of a guest speaker usually does it. Not for tentative or cancelled slots; a title cannot cancel a talk. Each change is a line in the log with who made it.
- **Guest speaker (TNJC / MLJC):** put their name in the event title ("TNJC: Jane Doe") or in the slot's "Guest speaker" field on the site. The bumped presenter keeps their turn. To show who hosts them, add "Host: <name>" to the slot's description.
- **Upgrade talks:** on the site, give the slot the title "Upgrade talk" and the person as presenter, whichever rota they are on (an MLJC person in a TNJC slot is fine). The calendar event is then labelled as upgrade talks always were, "UPGRADE TALK: Name TEA: Name" (in a TNJC or MLJC slot, which has no tea, "UPGRADE TALK: Name"). The slot keeps its type, so the autopilot plans nothing else for that rota on that date; it counts as the presenter's turn on that rota if they are on it, and as nobody's if they are not. A date that is not planned yet works the same: add the slot by hand, with the presenter on it and the tea left empty; when the autopilot's planning reaches the date (about six weeks ahead) it fills the tea fairly and emails that person. A title the presenter adds keeps it an upgrade talk ("Upgrade talk: <their title>"), unless it says "upgrade" itself. The talk stays with its presenter: the bot never hands it on (not for away dates, which people often enter for their upgrade day, and not with "Can't make it"), and it can't be swapped or taken over; if it moves, change the slot on the site. Its tea duty is an ordinary duty.
- **Rotation and other special talks (research / tea talk slots):** rename the calendar event, e.g. "ROTATION TALK: Name TEA: Name". Any label works; the bot only compares the names, and keeps the label if names change later. Same presenter as on the site: nothing else happens. A different presenter is recorded on the site like a swap, so it counts as their talk and the bumped person keeps their turn (both get an email). A presenter who is not on the People list (an intern, a visitor) is recorded as the speaker not on the rotas; whoever was presenting comes off, keeps their turn and gets one email (in a journal club too: a guest presenter). If it should not count for the rota (the tea tsar's call), cancel the slot (below) and put the special talk on the calendar as a separate event: the bot never touches events that are not linked to a slot.
- **Cancelling (a last resort):** on the tea page, a red Cancel button sits next to Swap on every duty; it asks first (a reason and a tick) and points to "Can't make it" or a swap. A presenter cancels the talk (tea goes ahead: just tea); someone on tea or coffee duty comes off it with nobody in their place (you can put someone on it on the site; a just tea is cancelled as a whole). Either way they keep their turn. **Tentative until a tsar signs it off:** a member cancelling their own duty on the tea page only asks. The rota's tsar (you; the tea tsar for talks and tea) gets an email with the reason and the announcement as it would go out, and a link to sign it off or turn it down (also under "Cancellations to sign off" on your tea page; MCP `sign_off_cancellation`). Until then the slot stays as it is and the member is on duty; if you don't answer, it goes ahead (requests lapse when the slot starts; Script Properties `cancelreq:*`). Cancelling a duty of your own rota, or on the Rotas site, needs no signature. **Announcement:** once signed off, cancelling a confirmed slot sends one email to the people it affects: a talk or just tea goes to the group's list (unit-wide list; TNJC, CSNJC or MLJC list), with whoever cancelled and the tea people in cc; tea duty goes to the presenter. By default it includes the reason and, for someone cancelling their own duty, what they could have done instead ("Can't make it" by its deadline, a swap) and how they knew in advance (pencilled-in email, calendar since, reminders). A genuinely private reason (health, family) is a small tick, not an equal choice: it sends a neutral note instead (that it is cancelled and by whom), and only the tsar sees the reason. The dialog shows the email before it goes. On the site, tsars choose the same (or no announcement); their emails are signed with their title. Tentative slots are never announced. The announcement is signed, like a letter, with the title of the tsar who signed it off or cancelled it ("— the TNJC Tsar"). **Cancellation league:** signed-off cancellations of one's own duties are counted per person (Script Property `cancelcount`, from its first hourly run). Once it has counted for 90 days and at least 10 cancellations, the announcement (with the reason) says where the person ranks among the active members, as "top N%", rounded up to 10%. Constants at the end of `Announce.js`. Emails name members by first name (surname initial when two active members share it). Organisers (and the tea tsar) cancel with "Cancel talk…" in the slot's form on the Rotas site: choose only the talk (tea still happens, i.e. just tea; the default) or the talk and the tea, tick who gets the email (everyone on the slot by default) and give a reason (for an AI agent: `cancel_slot` with `keep_tea` and `email`); or by deleting the calendar event or renaming it to "… CANCELLED"; a deleted event is acted on once it is still gone an hour later. Every way the slot stays on the site, titled "Cancelled", without its presenter, so they keep their turn and are scheduled again soon; tea duty stays (just tea) unless you chose to cancel the tea too, and then the tea person also comes off and keeps their turn; the presenter and tea person get one email (with the reason, when there is one; on the site only those you ticked); the organiser is not in cc (nobody ticked or nobody with an address: the organiser alone, unless you are the organiser); there is no group reminder. Writing "Cancelled" in the title of a slot with people on it is refused, as it would tell nobody; on a slot with nobody on it, it only makes the bot leave the slot alone. **Back on after all** (e.g. a visitor takes the slot): put the people back on the site and remove "Cancelled" from the title, or rename the calendar event back to the usual form ("TEA TALK: Jane Doe TEA: Name"). The hourly sync then puts the slot back on the site: names of members are recorded as presenter (or tea), an unknown speaker as a guest, text typed into the event becomes the slot's description, and the presenter (for a guest: the organiser) gets one email. A name it can't place goes to the tea tsar and the slot stays cancelled.
- **A talk becomes a leaving tea** (or a just tea becomes one): rename its calendar event, e.g. "Leaving Tea - Jane Doe", "Leaving tea for Jane Doe", "Jane's leaving tea" or "LEAVING TEA: Jane Doe TEA: Name" (also when the talk was already cancelled). The hourly sync makes the slot a Leaving Tea for that person (someone no longer on the People list is kept by name), takes the slot's times from the event and clears the talk's title and description on the site; text typed into the event stays. Nobody is on tea duty for a leaving tea (everyone brings something), so the tea people come off too. The presenter and the tea people keep their turn and get one email; the person leaving does not (it may be a surprise). A name it can't place goes to the tea tsar and nothing changes. Renaming a talk to "JUST TEA: Name" cancels the talk and keeps the tea, like "Cancel talk…".
- **Cancelling a just tea:** "Cancel this tea…" in its form, or delete or rename its calendar event the same way. The tea person is taken off (keeping their turn) and gets one email. Other tea-only slots (leaving tea, external seminars, coffee) are not cancelled this way; a deleted event is only reported.
- **Duty reminders** (Cron Jobs, made by `Reminders.js`): two weeks, one week and on the day. The one on the day reads "🍵 TODAY! Tea duty at the research talk, 15:00" and is marked important (X-Priority 2, one step below the highest; Outlook shows it as high importance). That needs a Gmail scope in the script sending it; without one (the Cron Jobs until they get it) it goes out as a normal email with the same subject. Coffee's daily emails stay normal.
- **Coffee is not on the calendar** (since 24 Nov 2026; `OFF_CALENDAR_TYPES` in Schedule.js): finalising a coffee week only confirms it, and the hourly sync removes the events of upcoming coffee weeks (past ones stay). The person on duty gets the usual reminders one and two weeks before and an email every day of their week; the site's "Next up" shows who is on this week.
- **Calendar invitations:** for the rotas in `INVITE_TYPES` (Automation tab), the presenter and the tea person are guests of their slot's event, so it shows up in their own calendar. The bot keeps the guest list in step: after a swap or cancellation Google sends the old person a cancellation and the new one an invitation; guests you add by hand are left alone. **Declining changes nothing in the rota** (Outlook's out-of-office and deleting the invitation decline on their own): whoever declines gets one email that the slot is still theirs and how to swap, with the organiser in cc if the slot is less than a week away. Anyone who can see the gatsby.tea calendar's event details can see the guests' registered emails. Safety cap: one person gets at most 10 invitations or cancellations from the bot in any 24 hours; more would be a bug, so the rest is held back and the tea tsar is emailed. To stop invitations altogether, empty `INVITE_TYPES`.
- **Someone leaves the unit:** the tea tsar or a unit admin unticks "On the rotas" on the site (see People below).
- **Someone leaves the tea system:** every bot email ends with "Leave the tea system", which opens a page explaining that this is only about the tea system (not Gatsby's mailing lists) and asks them to confirm. Leaving marks them inactive, clears their registered email and tea-page code, drops their swap requests, and tells the organisers about any upcoming slots they still hold (else the tea tsar). To undo: tick Active on their page on the site and put their email back in column C of the identity sheet.
- **Who is on which rota:** on your tea page, "Who is on which rota" (below the Organiser section): everyone active with the rotas they can be scheduled for (the same rules as scheduling and the swap list), their upcoming slots and whether an email is registered.
- **Zoom:** every talk's calendar event carries the unit's Zoom link (constants sheet, row 11): in the description, and as the event's location unless someone typed a room there. There are no Zoom requests any more.
- **Talk slides** (since 28 Nov 2026, `Slides.js`): about an hour after a research or tea talk, its speakers get one email asking for their slides, unless they are up already. They reply with the PDF attached (up to about 15 MB) or upload it on their tea page ("Your recent talks": any size, sent in 4 MB pieces); any file name will do, the bot renames it to YYYY-MM-DD_Name.pdf. The bot reads replies hourly: a PDF is saved; a OneDrive/Dropbox/WeTransfer link (what Outlook and Gmail send when a file is too big to attach) gets a reply with the upload link, since the bot can't open those; a Google Drive link is taken if it is shared by link; a .pptx or .key gets a reply asking for a PDF; out-of-office replies are ignored. The reply address is `gatsby.teabot+slides-<code>@gmail.com`, so the bot knows whose talk it is whatever the subject; replies it has looked at get the Gmail label `teabot-seen`. Files are in the bot's Drive, "Talk slides/<Research|Tea|MLJC|TNJC|External>/YYYY-MM-DD_Name.pdf" (the cluster's layout), private to the bot: the site fetches them through the bot for members (not for invited readers). On the site they show under each talk, in the timeline next to "Next up", and under Schedule → Past talks. Speakers replace or remove theirs on their tea page; tsars and unit admins on the talk's page on the site (and anyone for a guest's talk, like titles). Each of several speakers has a file of their own.
- **The SWC cluster** (`cluster/README.md`, `Cluster.js`): `slides_mirror.py` keeps `/nfs/gcommon/talks` and the slides folder in step hourly (from Jan Bauer's crontab on u435d for now); the cluster's `awaydate` tool sends people's dates to the bot, which merges them into their sheet (cluster and tea page both count; disagreements keep the safer version and are described), backs up the sheet first ("Away-date backups" tab of the log sheet) and emails the person. Both use keys from the tea tsar's tea page ("Cluster connection"). People need a cluster ID (their SWC username) for `awaydate`: they set it on their tea page ("Your SWC cluster ID", near the top until it is set, so newcomers see it on their first visit), tsars in the person form on the site, and the tea tsar or unit admins in bulk with the MCP tool `set_cluster_ids` (only fills empty ones; one ID per person). What SWC IT still has to do: `docs/swc-it.md`.
- **Past talks:** Schedule → Past talks lists every talk since 2004 (the rota data's whole history, fetched when the tab opens: `api_site_talks`, cached six hours; closures, retreats and similar calendar placeholders left out), a section per year with a row of years to jump to, filters by kind and "only with slides", and the search box (title, speaker). Old talks' abstracts load when their Details are opened. A person's page links to all their talks; the timeline under "Next up" links here.
- **All the slides at once:** Schedule → Past talks → "Download all" makes a zip of the slides listed (search and the slides filter apply), with the cluster's folders inside. Agents: the MCP tools `past_talks`, `slides`, `download_slides` (one, filtered, or `all`), `upload_slides` (a PDF from disk, any size) and `remove_slides`. On the cluster, `/nfs/gcommon/talks` has them too.
- **Pause the bot:** set `DRY_RUN` to `TRUE` in the Automation tab. Nothing else is needed.
- **Something odd:** the bot emails the rota organiser (or the tea tsar, if it can't tell who a name refers to). Errors in the bot itself go to the tea tsar (only when a job keeps failing). Everything it does is in the "Gatsby Tea Automation log" sheet in gatsby.teabot's Drive, with open calendar/site differences on its Mismatches tab.

## The Gatsby Rotas site
https://gatsbyunit.github.io/gatsby-teabot/rotas/ is where the guides live now (Gatsby Rotas, Gatsby Tea System,
the TNJC and MLJC guides, the Coffee Rulebook, the three toolbox pages; moved off Notion on 2026-10-31), together
with the schedule, people and rota rules (moved off Notion on 2026-11-11). Every slot has its own address
(`?slot=<id>`), which the bot's emails link to. Members sign in by
picking their name; the bot emails a link that works for an hour, and their browser then remembers them for six
months. Anyone who has used their tea page on the same browser is signed in already. People on the site access list
(below) who are not on the rotas sign in the same way.

The site only shows what the bot has just confirmed. Opening it waits for the bot, with a bar that fills over
the time it usually takes (3–4 seconds). Moving between pages within a minute is instant; after that, or when
coming back to the tab, the bot is asked again first, and a page left open checks every minute and updates
itself ("Checked" at the bottom says when). The bot keeps a ready copy of the rota data, rebuilt by the hourly sync
and after every change it makes, so edits made on the site or the tea page show straight away.

**Editing (tsars and unit admins).** Signed in as the tea tsar, a rota organiser or a unit admin, you see ✎ buttons:
- **Pages:** "Edit this page", then click any text and type. The bar at the top makes text bold, italic, struck
  through or a link, changes the kind of block (text, headings, lists, to-do, quote, toggle), adds a block below
  or deletes one. Enter starts a new block, Shift+Enter a new line. Nothing changes for anyone else until you
  click "Save". Not editable yet: images, columns and their layout, moving blocks around, colours (kept on text
  you don't touch). Every saved version is in the version history of the "Gatsby Rotas pages" sheet in the bot's
  Drive (File → Version history), should something need restoring; don't edit that sheet by hand.
- **Slots** (✎ on a slot, "＋ Add a slot"): day and time, title, presenter(s), tea, guest speaker, CSNJC, water
  filter, description. Saved at once; the calendar and invitations follow within the hour. Rota organisers edit their own rota's slots; the tea tsar and the unit admins all of them.
  An intern's or guest's talk in a research or tea talk slot: their name in "Speaker not on the rotas", speaker left
  empty (the calendar event shows their name); the bumped speaker keeps their turn.
  "Remove slot" (in the slot's form) is for slots that aren't needed (bank holidays, closures): the row is
  marked removed in the rota data (still in the sheet, so it can be brought back) and the calendar event is
  deleted with it. Guests the bot invited get
  Google's cancellation; nobody else is emailed. To tell the people on duty, use "Cancel talk" instead (see Everyday).
- **People** (✎ on a card or a person's page): the tea tsar and the unit admins edit everything and add people;
  rota organisers tick or untick their own rota (TNJC also CSNJC). Searching the people list shows inactive people
  too, so you can bring someone back.
  - **Newcomers** ("＋ Add a person"): name, position, joined date and email. They start exempt from research talks,
    tea talks and tea; the weekly Cron Job takes the exemptions off when the rota rules say (by position, counted
    from the joined date). The email goes into the identity sheet, so reminders reach them from the start.
  - **Exemptions** (someone who can't do research talks, say): tick it in their form. It stays until someone unticks
    it (only a newcomer's own exemptions come off by the rota rules: the "Newcomer exemptions" column). The bot hands
    the slots they hold for that duty to the next person in line and emails them both; slots closer than 12 days
    (3 for tea), upgrade talks and slots nobody is free for stay theirs, and the site lists them to sort out.
  - **Email:** the form shows the registered address half hidden; type a new one to change it (the old address gets
    a note). Members can still change their own on their tea page.
  - **Leavers:** untick "On the rotas". Their open swap requests are dropped, and the site lists the slots they still
    hold, each linked, to hand over. (The Cron Jobs' people sync then removes their identity-sheet row.)
  - **Several people onto a rota** ("＋ Put people on a rota", e.g. a new cohort onto TNJC): pick the rota, tick
    everyone who should be on it (search by name, position or year), save. Organisers only for their own rota.
  - **Mailing lists:** the TNJC, CSNJC and MLJC lists are consumer Google Groups, which no Google API can change
    (the coffee list, constants row 26, is handled the same way). So whenever someone joins or leaves a rota (ticked or unticked on the site, a leaver,
    someone leaving the tea system, or a new registered address), the rota's organiser gets one email saying whom
    to add to or remove from which list, with their address and a link to the group's members page. Someone
    unticked but still in the unit is marked "keep them if they still want its emails".
- **Rota rules** (tea tsar): pick from the list, saved at once. The coffee duties are text on the Coffee page.
- **Photos:** in a person's ✎ form, "Photo" (any picture; it is cut to a small square) or "No photo". Everyone
  signed in can change their own photo on their page ("Change my photo"). Photos are files in the "Gatsby Rotas
  photos" folder in the bot's Drive: "<Name> (<person id>)" at full size, and in "small" the 160px square the site
  shows. Change them on the site and the folder follows; a small copy replaced or removed in the folder by hand
  reaches the site within the hour. People without a small copy show their initials.

**Site access: readers and unit admins** (People → "Site access"; tsars and unit admins). Everyone on the rotas can
read the site. Add others by name and email (only the tea tsar and the unit admins make, change or remove unit
admins; rota organisers add and remove readers):
- **Reader:** reads everything members read (schedule, people, guides; also the toolbox's internal Zoom link),
  changes nothing. For colleagues not on the rotas, e.g. SWC's newsletter.
- **Unit admin:** unit staff who look after the rotas without asking the tsars: switches on any slot, newcomers,
  leavers, who is on which rota, emails, and this list. Not the guide pages or the rota rules.

"Email them a link" sends a welcome email with a link that signs them in (replies go to you). Someone on the rotas is
matched by their registered address, or else by their exact name, and keeps signing in as themselves; anyone else
gets their own code and picks their name on the sign-in page like members. Removing someone signs them out at once.
The list is the "Site access" tab of the rota data sheet (bot-managed; don't edit by hand).

**Debug view (tea tsar and the bot's own account).** On a person's page on the site, "Debug: view their tea page"
opens their tea page as they see it, framed in red and read-only: nothing can be changed from it, and their away
dates, address and swap codes are left out. For checking what someone sees when they report a problem; every look is
a line in the log sheet (job "debug view"). The bot's account (the owner of the rota data sheet) signs in through a
Reader entry in Site access.

Every edit is a line in the automation log sheet (job "site edit", with who did it).

## Scheduling
The bot plans every rota itself (autopilot, below); there are no planning tools by hand any more. If the autopilot
ever fails, add slots and put people on them by hand on the Gatsby Rotas site.

**Autopilot (rotas in AUTO_TYPES, Automation tab; all four rotas since Nov 2026).** The bot schedules the rotas by
itself, every morning at 8:00:
- **Every Monday** (and on the first morning after a rota is switched on) it creates the rota's missing slots from
  10 days ahead to the end of the week AUTO_WEEKS (default 6) ahead and fills them with Kevin's fairness algorithm and
  everyone's away dates (port checked against the original by `tests/crosscheck_scheduler.py`).
  "Missing" = the date never had a slot while the autopilot was looking: it remembers every slot it has seen, so
  dates nobody planned yet are filled (also before a slot added far ahead), and removed ones are not. Everyone it
  pencilled in gets one email (their duty, the tea-page link, and the away-date deadline below); the organiser only
  hears about slots nobody was available for.
- **Three days later** the slots go on the calendar. Only people who were not told yet get an email then (someone
  the organiser put on by hand).
- **Away dates hand a slot on.** Every morning the bot reads the away dates of everyone on duty in a slot that is
  still at least 3 weeks away (any slot of a rota on autopilot, on the calendar or not; not cancelled slots, not a
  guest speaker's talk). Whoever is away then is replaced by the next free person in line, by the same fairness
  rules as planning (not away, not presenting within a week, not already on the slot). Both get an email, the
  organiser a summary; the person who handed it on keeps their place in the queue. If the new person adds away
  dates too, it moves on again the next morning. If nobody is free, nothing changes and the organiser is told once.
  Closer than 3 weeks, it is a swap on the tea page as before. The tea page says which of your slots new away dates
  hand on and which need a swap. The deadline in the emails is the day before the last check (slot − 22 days).
- **Weekly days off** ("Never available on", e.g. a clinic every Monday afternoon): the person ticks the weekdays on
  their tea page (or a tsar / unit admin in their form on the site; MCP `set_unavailable_days`, `save_person`
  unavailable). Every such day then counts as an away day (`sched_away`, People column "Not available on"):
  planning, "Can't make it" and the morning away check go round it, for talks and tea; a coffee week can still
  include it. Exemptions are for a duty someone never does; a weekly day off is for a day they never can.
- **Before a slot goes on the calendar, on the site:** change anyone, or remove a slot you don't need: it is not
  planned again. To keep a date free before it is planned, add a slot titled "Cancelled: <reason>"; a guest
  speaker goes in the slot's guest field (or add the guest's slot before the autopilot gets there).
- **Days off for every rota:** CLOSED_DATES in the Automation tab (default `12-24..01-01`, the UCL Christmas
  closure; add retreat weeks etc. as `2027-03-15..2027-03-19`). Bank holidays are skipped anyway; a coffee week only
  when the whole week is off. Manual planning skips them too.
- A slot nobody could be found for stays off the calendar; the organiser gets one email about it, and the next
  Monday's run tries again.
- Reminders that belonged to batch planning are not sent for rotas on autopilot: the organisers' Monday "time to
  schedule", and with the talks on autopilot the unit-wide away-dates email on the 11th and the tea tsar's
  "schedule talks" on the 18th (Cron Jobs). To switch a rota back to manual, take it out of AUTO_TYPES. State:
  Script Properties `auto:<rota>` (what it planned and who was told, every slot it has seen, "nobody free" already
  reported).

**Who counts for whom:** turns are counted per rota from the site's data. The swap list shows the people on that rota first (TNJC / CSNJC / MLJC / Coffee ticks, the "Excluded from …" boxes, "Included only for JCs / coffee"), then everyone else. Whoever is recorded as doing a duty has had their turn; if someone outside the rota steps in, the slot counts for nobody and the person who handed it over keeps their turn.

## Once a year
- **October:** tick TNJC for the new students on the site and untick TNJC/CSNJC for people who left; the bot then emails you whom to add to and remove from the gatsby-tnjc Google Group (see Mailing lists above). The bot reminds the TNJC organiser on 1 Oct.
- **Third term:** add the first years as presenters (tick TNJC / CSNJC on their page on the site). Reminder on 22 Apr.

## Handing over: a guide for new organisers and tea tsars
The bot looks up who organises what by email, so most of a handover is changing one cell and checking that the
new person can see their tools. Work through it together with the person you take over from.

**1. Make the bot know you (outgoing and incoming together)**
1. In the constants sheet, first tab, column B, replace the outgoing address with yours: row 2 = tea tsar (also
   gets the research / tea talk, just tea, leaving tea and external seminar mail, and the bot's error emails),
   3 = MLJC, 4 = TNJC, 5 = coffee. This decides who gets reminders, digests and cancellations, and who sees
   the Organiser section on the tea page.
2. Use the same address in the identity sheet (column C, your row): the tea page shows organiser tools only when
   your registered email matches column B. Then get your link from the tea page (pick your name).
3. Open your tea page and check that the Organiser section shows your rota, and "Show the table" under "Who is on which rota" works.
4. Update the Contact box on the home page of the Gatsby Rotas site (names only; people message organisers on Slack).

**2. Access you need**
- **The Gatsby Rotas site:** nothing to give; the site lets you edit once your address is in the constants sheet
  (step 1).
- **The bot accounts:** the tea tsar holds the gatsby.tea (calendar) and gatsby.teabot (scripts, Drive, sheets)
  logins and their 2FA. Organisers rarely need them; the tea tsar does.
- **Mailing lists:** TNJC: owner of the gatsby-tnjc Google Group. The unit-wide list and access to the calendar
  for members are run by the unit's admin, not the bot.
- **Code (only whoever maintains the bot):** Admin on the GitHub repo GatsbyUnit/gatsby-teabot, given by the
  outgoing maintainer (repo Settings → Collaborators and teams → Add people, role Admin; if nobody with admin is
  left, a GatsbyUnit owner can do it). Then the steps in the README.

**3. Learn the routine (first weeks)**
- Read Everyday and Scheduling above; for members' questions, point them to the guides on the site.
- Look at the Automation tab of the constants sheet (switches, with explanations) and the Automation reminders
  tab (dated reminders; change the rota column if duties move between organisers).
- Skim the "Gatsby Tea Automation log" sheet now and then; its Mismatches tab lists open calendar / site
  differences.
- Scheduling: nothing to do; the bot plans your rota and emails you the list every Monday (see Scheduling).

**4. Before the outgoing person leaves**
- Hand over open items: tentative slots not yet finalised, anything on the Mismatches tab, unanswered emails.
- Outgoing maintainer: make the new one Admin on the GitHub repo (see Access) before you remove yourself.
- If they leave Gatsby altogether, they can use "Leave the tea system" on their tea page (or untick Active on
  their page on the site) once their slots are handed over.
- New tea tsar: change the bot accounts' passwords and 2FA.

**Good to know**
- **AI agents:** organisers can let an agent (Claude and the like) read and change the rotas for them through the tea bot's MCP server, with their own rights, instead of driving a browser. Setup is in the README ("Agents"); the code it needs is under "Copy my code for an AI agent" at the bottom of your tea page.
- **The tea page** is a static page on GitHub Pages (`PAGE_URL`). Personal links carry the person's code, the general link (calendar events, emails to several people) carries the unit key `PAGE_KEY` (Automation tab). Without a personal code, the page lists the registered names to pick from (like the Rotas site's sign-in) and emails the chosen person their link at their registered address; "Get your link by email address" is the fallback. The unit key still opens the Rotas site without signing in and lets people leave the tea system by picking their name. If the general link ever spreads beyond the Unit, put new random letters and digits in `PAGE_KEY`: the calendar events get the new link within the hour, and links already sent stop working. Old links to the script.google.com address show a link to the new page.
- **The bot's Drive:** everything at the top level of My Drive is live, plus the `away_dates` folder (everyone's away-date sheets and their template) and `people_files` (people lists the Cron Jobs still write in the old cluster format), "Talk slides" (see Everyday), and "Gatsby Rotas photos" (everyone's photo at full size, the site's small copies in "small", and the old Notion pages' covers). Everything else, from the scripts, forms and notebooks the bot replaced to the files of the systems before them, is in the folder "Gatsby tea – archive (superseded 2026-10-27)". "Shared with me" holds other people's files; leave them be. The Apps Script dashboard (script.google.com) lists every project regardless of folder: the starred ones (Automation, Page, Cron Jobs) are live, the archive helper only ran the clean-up, and everything named "[archived] …" belongs to the archive. Projects marked "empty, can be deleted" hold nothing but the default `myFunction`.
