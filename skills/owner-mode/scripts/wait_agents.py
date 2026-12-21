"""Observe Paseo agents, never infer delivery from process state."""
import argparse
import json
import subprocess
import sys
import time


def query(*args):
    output = subprocess.check_output(['paseo', *args, '--json'], timeout=30)
    rows = json.loads(output)
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError('unexpected Paseo list')
    return rows


def poll(ids):
    agents = query('ls', '--all', '--global')
    pending = query('permit', 'ls')
    events = {}
    for target in ids:
        matches = [row for row in agents if target in (row['id'], row['id'][:7])]
        if len(matches) != 1:
            raise ValueError(f'{target}: {len(matches)} matches')
        agent = matches[0]
        identity = agent['id']
        if agent.get('archivedAt') or agent['status'] not in ('running', 'idle'):
            raise ValueError(f'{identity}: archived or {agent["status"]}')
        for request in pending:
            if request['agentId'] == identity:
                kind = 'ASK' if request['name'] in ('request_user_input', 'AskUserQuestion') else 'PERMIT'
                events[identity] = f'{kind} {identity} {request["id"]}'
                break
        else:
            background = (agent.get('backgroundWork') or {}).get('count')
            busy = agent['status'] == 'running' or background or agent['waitingOn']
            events[identity] = ('RUNNING ' if busy else 'IDLE ') + identity
    return events


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--once', action='store_true')
    parser.add_argument('ids', nargs='+')
    args = parser.parse_args()
    counts = {}
    while True:
        events = poll(args.ids)
        if args.once:
            print(*events.values(), sep='\n')
            return
        requests = [event for event in events.values() if event.startswith(('ASK ', 'PERMIT '))]
        if requests:
            print(*requests, sep='\n')
            return
        for identity, event in events.items():
            counts[identity] = counts.get(identity, 0) + 1 if event.startswith('IDLE ') else 0
            if counts[identity] >= 4:
                print(event)
                return
        args.ids = list(events)
        time.sleep(60)


if __name__ == '__main__':
    try:
        main()
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError) as error:
        sys.exit(f'ERR {error}')
