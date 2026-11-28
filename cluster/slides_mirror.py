#!/usr/bin/env python3
"""Keeps the cluster's talk slides (/nfs/gcommon/talks) and the tea bot's "Talk slides" folder in step.

Run it hourly from cron, as someone in the gtalks group:
    23 * * * * /usr/bin/python3 /path/to/slides_mirror.py >> ~/.cache/gatsby-teabot/slides_mirror.log 2>&1

- Slides added on the bot (a tea page, a reply to the bot's email) are copied to /nfs/gcommon/talks/<folder>/.
- PDFs put on the cluster the old way (scp into Research/, Tea/, MLJC/, TNJC/) go to the bot, so the Gatsby Rotas site
  shows them. Names must look like YYYY-MM-DD_Name.pdf; others are left alone (and listed once in the log).
- Slides their speaker removed on the bot are deleted here too: the copy this script made, or one of the same size.
Nothing else is ever deleted. A file deleted on the cluster stays on the bot (and is not copied back here).

The key is in ~/.config/gatsby-teabot/slides_key (the tea tsar's tea page, "Cluster connection"). What it has copied
is in ~/.cache/gatsby-teabot/slides_mirror.json. Python 3.6+, standard library only. --dry-run says what it would do.
"""
import base64
import fcntl
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

EXEC = 'https://script.google.com/macros/s/AKfycbxjB4wiJ-jluRobucTdMruvxRofOwb1TXVIxgIe_vnPr06t2gg3hybxrV8Rmfp9Ufmx/exec'
ROOT = os.environ.get('TALKS_DIR', '/nfs/gcommon/talks')
DIRS = ['Research', 'Tea', 'MLJC', 'TNJC', 'External']
KEY_FILE = os.path.expanduser('~/.config/gatsby-teabot/slides_key')
STATE_FILE = os.path.expanduser('~/.cache/gatsby-teabot/slides_mirror.json')
NAME_RE = re.compile(r'^(\d{4})[-_](\d{2})[-_](\d{2})(?:[_ -]+(.*?))?\.pdf$', re.I)  # as SLIDES_NAME_RE in Slides.js
SAFE_RE = re.compile(r'^[\w.\- ]+$')
MAX_BYTES = 200 * 1024 * 1024
UPLOADS_PER_RUN = 200  # enough for the whole archive in the first run (about 60 files in Nov 2026)
SETTLE_SECONDS = 600   # a file changed in the last ten minutes may still be arriving
DRY = '--dry-run' in sys.argv


def log(msg):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), ('[dry run] ' if DRY else '') + msg, flush=True)


def call(fn, *args, tries=3):
    body = json.dumps({'fn': fn, 'args': list(args)}).encode()
    for attempt in range(1, tries + 1):
        try:
            req = urllib.request.Request(EXEC, data=body, headers={'Content-Type': 'text/plain'})
            with urllib.request.urlopen(req, timeout=300) as r:
                res = json.loads(r.read().decode('utf-8'))
            if not res.get('ok'):
                raise RuntimeError(res.get('error') or 'no reason given')
            return res['result']
        except (urllib.error.URLError, TimeoutError, ConnectionError, json.JSONDecodeError):
            if attempt == tries:
                raise
            time.sleep(10 * attempt)


def md5_of(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def download(key, f, local):
    folder = os.path.dirname(local)
    if not os.path.isdir(folder):
        os.mkdir(folder)
        os.chmod(folder, 0o2770)
    tmp = os.path.join(folder, '.' + os.path.basename(local) + '.part')
    offset = 0
    with open(tmp, 'wb') as out:
        while offset < f['size']:
            piece = call('api_slides_mirror', key, 'get', f['id'], offset)
            data = base64.b64decode(piece['data'])
            if not data:
                break
            out.write(data)
            offset += len(data)
    if offset != f['size'] or (f.get('md5') and md5_of(tmp) != f['md5']):
        os.remove(tmp)
        raise RuntimeError('%s arrived incomplete' % f['path'])
    os.chmod(tmp, 0o664)
    try:
        os.chown(tmp, -1, os.stat(folder).st_gid)   # the folder's group (gtalks), so everyone there can read it
    except OSError:
        pass
    os.replace(tmp, local)


def upload(key, path, local, size):
    start = call('api_slides_mirror', key, 'put', path, size)
    if 'skip' in start:
        return start['skip']
    with open(local, 'rb') as f:
        offset = 0
        while offset < size:
            data = f.read(start['chunk'])
            call('api_slides_mirror', key, 'chunk', start['code'], offset, base64.b64encode(data).decode('ascii'))
            offset += len(data)
    return ''


def main():
    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    lock = open(STATE_FILE + '.lock', 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return 0   # the last run is still going
    with open(KEY_FILE) as f:
        key = f.read().strip()
    try:
        with open(STATE_FILE) as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {}
    synced = state.setdefault('synced', {})     # path -> {size, md5}: copied, or the same on both sides
    noted = state.setdefault('noted', {})       # path -> why it was left alone (logged once)

    def note(path, why):
        if noted.get(path) != why:
            log('left alone: %s (%s)' % (path, why))
            noted[path] = why

    listing = call('api_slides_mirror', key, 'list')
    remote = {f['path']: f for f in listing['files']}
    removed = {r['path']: r for r in listing['removed']}

    # 1. the bot's slides -> the cluster
    for path, f in sorted(remote.items()):
        local = os.path.join(ROOT, path)
        rec = synced.get(path)
        if not SAFE_RE.match(os.path.basename(path)) or path.split('/')[0] not in DIRS:
            continue
        if os.path.exists(local):
            if rec and rec.get('md5') and rec['md5'] != f['md5'] and md5_of(local) == rec['md5']:
                log('replaced on the bot, copying again: ' + path)
                if not DRY:
                    download(key, f, local)
                    synced[path] = {'size': f['size'], 'md5': f['md5']}
            elif not rec:
                if os.path.getsize(local) == f['size'] and (not f['md5'] or md5_of(local) == f['md5']):
                    synced[path] = {'size': f['size'], 'md5': f['md5']}
                else:
                    note(path, 'a different file of the same name is on the bot')
            continue
        if rec:
            note(path, 'deleted on the cluster; kept on the bot, not copied back')
            continue
        log('copying from the bot: %s (%d KB)' % (path, f['size'] // 1024))
        if not DRY:
            download(key, f, local)
            synced[path] = {'size': f['size'], 'md5': f['md5']}

    # 2. removed by their speaker on the bot -> off the cluster
    for path, r in sorted(removed.items()):
        local = os.path.join(ROOT, path)
        if path not in remote and os.path.isfile(local) and (path in synced or os.path.getsize(local) == r['size']):
            log('removed by its speaker, deleting here: ' + path)
            if not DRY:
                os.remove(local)
        synced.pop(path, None)

    # 3. new PDFs on the cluster -> the bot
    sent = 0
    for d in DIRS:
        folder = os.path.join(ROOT, d)
        if not os.path.isdir(folder):
            continue
        for name in sorted(os.listdir(folder)):
            path = d + '/' + name
            full = os.path.join(folder, name)
            if name.startswith('.') or path in remote or path in removed or path in synced or not os.path.isfile(full):
                continue
            if not NAME_RE.match(name) or not SAFE_RE.match(name):
                note(path, 'name is not YYYY-MM-DD_Name.pdf')
                continue
            size = os.path.getsize(full)
            if size == 0 or size > MAX_BYTES:
                note(path, 'empty or over 200 MB')
                continue
            if time.time() - os.path.getmtime(full) < SETTLE_SECONDS:
                continue
            if sent >= UPLOADS_PER_RUN:
                log('more to send next time')
                break
            log('sending to the bot: %s (%d KB)' % (path, size // 1024))
            if DRY:
                continue
            why = upload(key, path, full, size)
            if why:
                note(path, why)
            else:
                synced[path] = {'size': size, 'md5': md5_of(full)}
                sent += 1

    if not DRY:
        tmp = STATE_FILE + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(state, f, indent=1, sort_keys=True)
        os.replace(tmp, STATE_FILE)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:
        log('failed: %s' % e)
        sys.exit(1)
