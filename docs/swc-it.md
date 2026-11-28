# To settle with SWC IT

What the tea system needs from the SWC cluster, and what should be tidied there. Background in `cluster/README.md`.
Written 28 Nov 2026 by Jan Bauer (tea tsar); ask him or the current tea tsar.

## Needed

1. **Write access to `/nfs/gcommon/tealist/gsheetsync`** for the tea tsar: add `jbauer` to the `gtealist` group (or,
   once, someone already in it, e.g. Barry Fong or I-Chun Lin, installs the new `gsheet_sync.py` and its key). Without
   it, away dates entered with the cluster's `awaydate` tool don't reach the tea bot (since 11 Nov 2026).
2. **A long-term home for the slides mirror.** `slides_mirror.py` runs hourly from `jbauer`'s crontab on u435d, which
   is fine for now. Before he leaves it should move: a functional account in the `gtalks` group with a crontab on a
   machine that stays up (or a user `scrontab` on the cluster, if SWC prefers that). Please also confirm that user
   crontabs on desktops like u435d are acceptable meanwhile.
3. **Outbound HTTPS to `script.google.com` and `script.googleusercontent.com`** from the machines people run
   `awaydate` on (it works from u435d; `awaydate` itself tells people to use `sgw2`, as `sgw1` lacks Python 3.6+).

## Security (please act on these)

4. **A Google service-account key lies readable by every cluster user:**
   `/nfs/gcommon/tealist/gsheetsync/gsheet_credentials.json` (owner `hhuang`, Kevin Huang, who left). It can edit every
   unit member's away-dates sheet (dates and where they go). Once item 1 is done it is not needed: please `chmod 600`
   it now and delete it after; the key should also be revoked in its Google Cloud project (Kevin's, or whoever owns
   the account in row 6 of the tea system's constants sheet). The bot has already stopped sharing new sheets with it
   and can take it off the existing ones.
5. **A Notion API token is written into `/nfs/gcommon/tealist/gsheetsync/gsheet_sync.py`**, also readable by every
   cluster user. The tea system no longer uses Notion; the token goes with the old script, and a Notion workspace
   owner should revoke the integration.
6. **Old away-date data is world-readable** in `/nfs/gcommon/tealist` (2005–2023: `away_archive*`, `away_dates*`,
   `data/`, `derived_files/`, lists from 2020): names, dates, places. Please `chmod -R o-rwx` all but `awaydate`,
   `set_paths`, `code/` and `gsheetsync/gsheet_sync.py`, or archive it away from `/nfs/gcommon`.
7. **Group memberships:** `gtealist` (44 members) and `gtalks` (48) both hold many people who have left. A tidy-up
   would leave the current unit; `gtalks` decides who can read the talk slides on the cluster and the new away-dates key.

## Small things

8. The folders in `/nfs/gcommon/talks` have no setgid bit, so files people copy in keep their own group and may be
   unreadable to the others; `chmod g+s` on `Research/`, `Tea/`, `MLJC/`, `TNJC/` fixes that (the mirror sets the
   group on its own files anyway).
9. `/nfs/gcommon/talks/2026_11_23_Anish.pdf` sits at the top level (`jbauer:jbauer`); it belongs in `Research/` or
   `Tea/` as `2026-11-23_Anish.pdf` (Jan moves it).
