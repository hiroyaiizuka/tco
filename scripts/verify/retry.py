"""Bounded interleavings of two successful marked adds to an empty folder."""
import json
import sys
from pathlib import Path

from z3 import And, Bool, Distinct, If, Implies, Int, Not, Or, Solver, get_version_string, sat, unsat


def check(table, keys, variant):
    solver = Solver()
    n = len(keys)
    request = [Int('A'), Int('B')]
    writes = [Bool('writeA'), Bool('writeB')]
    events = ['first', 'acquire', 'recheck', 'publish', 'release']
    times = [{e: Int(str(i) + e) for e in events} for i in range(2)]
    clock = [t for actor in times for t in actor.values()]
    solver.add(Distinct(clock))
    for t in clock:
        solver.add(t >= 0, t < len(clock))

    def decision(i, field, visible):
        # Column n is the empty read. Other columns hold the peer's one visible note.
        column = If(visible, request[1-i], n)
        return Or([And(request[i] == r, column == c)
                   for r, row in enumerate(table) for c, cell in enumerate(row) if cell[field]])

    fast = []
    for i, own in enumerate(times):
        other = 1-i
        solver.add(request[i] >= 0, request[i] < n)
        for left, right in zip(events, events[1:]):
            solver.add(own[left] < own[right])

        def visible_at(event):
            return And(writes[other], times[other]['publish'] < own[event])

        hit = decision(i, 'hit', visible_at('first'))
        fast.append(hit)
        solver.add(writes[i] == And(Not(hit), decision(i, 'write', visible_at('recheck'))))

    a, b = times
    if variant != 'noLock':
        solver.add(Implies(Not(Or(fast)), Or(a['release'] < b['acquire'], b['release'] < a['acquire'])))
    same = request[0] == request[1]
    # A dead model must not count as a proof. Exercise both paths and a genuine race.
    for scenario in [And(same, a['first'] < b['acquire'], b['first'] < a['acquire']),
                     And(same, b['first'] > a['release']), Not(same)]:
        if solver.check(scenario) != sat:
            raise RuntimeError('unreachable schedule: ' + str(scenario))
    count = sum(If(w, 1, 0) for w in writes)
    solver.add(count != If(same, 1, 2))
    result = solver.check()
    if result == unsat:
        return None
    if result != sat:
        raise RuntimeError(solver.reason_unknown())
    model = solver.model()
    trace = []
    for i, actor in enumerate(times):
        for event, time in actor.items():
            if event != 'first' and model.eval(fast[i]):
                continue
            if event == 'recheck' and variant == 'noRecheck':
                continue
            if event == 'publish' and not model.eval(writes[i]):
                continue
            trace.append((model.eval(time).as_long(), str(request[i]) + '.' + event))
    return dict(requests=[keys[model.eval(r).as_long()] for r in request],
                writes=model.eval(count).as_long(), order=[event for _, event in sorted(trace)])


data = json.loads(Path(sys.argv[1]).read_text())
print('Z3', get_version_string(), 'sync', data['sync'])
if get_version_string() != '4.13.4' or len(data['keys']) != 8:
    raise RuntimeError('check solver version and bounds')
for variant, expected in [('noRecheck', 2), ('noDay', 1), ('noLock', 2), ('current', None)]:
    table = data['current' if variant == 'noLock' else variant]
    failure = check(table, data['keys'], variant)
    print(variant, failure or 'UNSAT: no count violation')
    if (failure and failure['writes']) != expected:
        raise SystemExit('unexpected verification result: ' + variant)
