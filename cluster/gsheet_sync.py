#!/usr/bin/env python3
"""Hands the away dates saved with the cluster's awaydate tool to the Gatsby tea bot.

Drop-in for /nfs/gcommon/tealist/gsheetsync/gsheet_sync.py: /nfs/gcommon/tealist/awaydate runs it as
    gsheet_sync.py <cluster id> <away-dates file>
when someone quits it. The version before looked people up in Notion and overwrote their away-dates sheet with a
Google service account; that broke when the rota data left Notion (November 2026). This one sends the dates to the
tea bot (apps-script/automation/Cluster.js), which merges them with what was added on the tea page, backs up the old
version and emails the person what changed. Python 3.6+, standard library only.

The key is in teabot_key next to this file (the tea tsar's tea page, "Cluster connection"). It can do nothing but
this. Try it without changing anything:  gsheet_sync.py --dry-run <cluster id> <file>
"""
import json
import os
import sys
import urllib.request

EXEC = 'https://script.google.com/macros/s/AKfycbxjB4wiJ-jluRobucTdMruvxRofOwb1TXVIxgIe_vnPr06t2gg3hybxrV8Rmfp9Ufmx/exec'
HERE = os.path.dirname(os.path.abspath(__file__))


def read_dates(path):
    """awaydate's file: one range per line, "YYYY/MM/DD<TAB>YYYY/MM/DD<TAB>where"."""
    out = []
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            parts = line.rstrip('\n').split('\t')
            if len(parts) >= 2 and parts[0].strip() and parts[1].strip():
                out.append({'from': parts[0].strip(), 'to': parts[1].strip(), 'reason': parts[2].strip() if len(parts) > 2 else ''})
    return out


def call(fn, *args):
    # The web app answers a POST with a redirect to the result, which urllib follows with a GET.
    req = urllib.request.Request(EXEC, data=json.dumps({'fn': fn, 'args': list(args)}).encode(), headers={'Content-Type': 'text/plain'})
    with urllib.request.urlopen(req, timeout=120) as r:
        res = json.loads(r.read().decode('utf-8'))
    if not res.get('ok'):
        raise RuntimeError(res.get('error') or 'no reason given')
    return res['result']


def main(argv):
    dry = '--dry-run' in argv
    args = [a for a in argv if a != '--dry-run']
    if len(args) != 2:
        print('usage: gsheet_sync.py [--dry-run] <cluster id> <away-dates file>')
        return 2
    cluster_id, path = args
    try:
        with open(os.path.join(HERE, 'teabot_key')) as f:
            key = f.read().strip()
        print('Sending your away dates to the tea bot...')
        print(call('api_cluster_away', key, cluster_id, read_dates(path), dry))
        return 0
    except Exception as e:  # tell the person, never leave them wondering
        print('The tea bot could not take your away dates (%s).\nPlease add them on your tea page instead, or tell the tea tsar.' % e)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
