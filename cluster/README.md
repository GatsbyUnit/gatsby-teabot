# The SWC cluster's side of the tea system

Two small programs connect the cluster to the tea bot. Both talk to the bot's web app over HTTPS (the same address
as the tea page uses), each with its own key, and need only Python 3.6+ and its standard library. The bot's side is
`apps-script/automation/Cluster.js` and `Slides.js`. The tea tsar finds both keys on their tea page under
"Cluster connection".

## Away dates: `gsheet_sync.py`

The old away-dates tool, `/nfs/gcommon/tealist/awaydate`, keeps everyone's dates in a file on the cluster and, when
they quit it, runs `/nfs/gcommon/tealist/gsheetsync/gsheet_sync.py <cluster id> <file>`. The version of that script
from 2022 looked the person up in the old Notion database and overwrote their away-dates sheet with a Google service
account. When the rota data left Notion (11 Nov 2026) the lookup lost its source, so dates entered there stopped
reaching the bot. (Nobody had used the tool since December 2025.)

`gsheet_sync.py` here is a drop-in replacement: it sends the dates to the bot, which merges them into the person's
sheet: new ranges are added, ranges taken off on the cluster since last time are taken off, ranges added or taken
off on the tea page are left alone. Where the two disagree it keeps the safer version (away rather than not), tells
the person in the terminal, and keeps a copy of the sheet as it was in the "Away-date backups" tab of the bot's log
sheet. The person gets an email whenever the cluster changed their dates (anyone on the cluster could type their
cluster ID). People need a cluster ID on the Gatsby Rotas site (People → their entry) to use it.

Installing it needs write access to `/nfs/gcommon/tealist/gsheetsync` (the `gtealist` group) and, for the key's group,
membership of `gtalks`: I-Chun Lin (`ilin`) is in both; Barry is in `gtealist` only; Jan in `gtalks` only.

```sh
cd /nfs/gcommon/tealist/gsheetsync
# writes into the existing file (Kevin's, group-writable), so the old one with its Notion token is gone
curl -fsSL https://raw.githubusercontent.com/GatsbyUnit/gatsby-teabot/main/cluster/gsheet_sync.py > gsheet_sync.py
printf %s '<away-dates key from the tea tsar>' > teabot_key
chgrp gtalks teabot_key && chmod 640 teabot_key      # unit members only (see Permissions)
python3 gsheet_sync.py --dry-run <your cluster id> /dev/null   # says "No change …" or what it would do
```

Then the old secrets can go (see Permissions).

## Slides: `slides_mirror.py`

Keeps `/nfs/gcommon/talks` and the bot's "Talk slides" folder in step, hourly: slides added on the bot (a tea page,
a reply to the bot's email after a talk) are copied to the cluster; PDFs put on the cluster the old way (scp into
`Research/`, `Tea/`, `MLJC/`, `TNJC/`, named `YYYY-MM-DD_Name.pdf`) go to the bot, so the Gatsby Rotas site shows
them; slides a speaker removed on the bot are deleted on the cluster too. Nothing else is ever deleted, and a file
deleted on the cluster stays on the bot. The first run sends the whole existing archive. (Slides added on the bot can
have any file name: the bot renames them; files copied in by hand need the YYYY-MM-DD_Name.pdf form.)

It runs from the crontab of someone in the `gtalks` group (for now Jan Bauer, `jbauer`, on u435d):

```sh
mkdir -p ~/gatsby-teabot ~/.config/gatsby-teabot ~/.cache/gatsby-teabot
curl -fsSL https://raw.githubusercontent.com/GatsbyUnit/gatsby-teabot/main/cluster/slides_mirror.py -o ~/gatsby-teabot/slides_mirror.py
(umask 077; printf %s '<slides key from the tea tsar>' > ~/.config/gatsby-teabot/slides_key)
python3 ~/gatsby-teabot/slides_mirror.py --dry-run   # what it would do
( crontab -l; echo '23 * * * * /usr/bin/python3 $HOME/gatsby-teabot/slides_mirror.py >> $HOME/.cache/gatsby-teabot/slides_mirror.log 2>&1' ) | crontab -
```

When whoever runs it leaves, someone else in `gtalks` repeats this with their own account (and the old key is
changed: the tea tsar can ask a maintainer to delete `CLUSTER_SLIDES_KEY` in the automation's Script Properties; a
new one is made on the next look at the tea page).

## Permissions

What is sensitive on the cluster, and how it should be locked (`docs/swc-it.md` has the list for SWC IT):

| What | Now | Should be |
| --- | --- | --- |
| `tealist/gsheetsync/gsheet_credentials.json`: a Google service-account key that can edit everyone's away-dates sheet | readable by every cluster user (`hhuang:gtealist 644`) | deleted (any `gtealist` member can: the folder is group-writable; only Kevin or root could `chmod` it), and the key revoked in its Google Cloud project. The bot's Cron Jobs (`remove_cluster_service_account`) take the account off the sheets. |
| the Notion token written into the 2022 `gsheet_sync.py` | readable by every cluster user | gone once the new script is written over it; the Notion integration revoked by a Notion workspace owner |
| `tealist/gsheetsync/teabot_key` (new) | – | `chgrp gtalks; chmod 640`: unit members only. It can only merge away dates by cluster ID, and every change is emailed to the person and backed up |
| `tealist/` away-date history (`away_archive*`, `away_dates*`, `secret/`, `data/`, `derived_files/`, the 2020 lists): names, dates and where people went, 2005–2023 | readable by every cluster user (except `secret/`) | `chmod -R o-rwx` on everything but `awaydate`, `set_paths`, `code/` and `gsheetsync/gsheet_sync.py` (which everyone running awaydate needs) — or archived and removed |
| `talks/` | `gtalks` only | as is; the mirror writes `0664` files with the folder's group |
| `~/.config/gatsby-teabot/slides_key`, `~/.cache/gatsby-teabot/` | – | `0600` / `0700` (the commands above do that) |
