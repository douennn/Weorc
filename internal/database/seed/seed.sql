-- Dev/demo seed data (unversioned — applied on demand only; product installs
-- never contain demo tasks). Up = INSERT; Down = DELETE all app data — the
-- dev DB is disposable, and rows the seed never created must go too so the
-- next Up starts clean.
-- Schema and the migration-seeded static defaults (statuses, sizes) stay.
--
-- Dates are relative to the apply day (date('now', …)), so the demo stays
-- alive: something is always overdue, due today, held, and just done.
--
-- The Performance page reads this data as metrics, so the dates are shaped
-- deliberately at apply time:
--   * created_at is spread over ~12 weeks — volume bars across the window,
--     burn down scope rising, and all four freshness buckets populated
--     (0–7, 8–30, 31–90, 90+).
--   * completions spread over the last ~3 weeks — a real pace for the
--     28-day forecast, and a stepped burn-down decline.
--   * completed tasks are goal-tagged — the by-goal distribution has bars.
--   * work-log blocks anchor to the CURRENT week (Mon–Sun) — time
--     logged/planned always renders, with past, today-split, and future
--     blocks plus one midnight-crossing interval.

-- +goose Up
INSERT INTO goals (id, name, color, notes) VALUES
    ('01JDVZ00000000000000000000', 'Home', '#4caf50', NULL),
    ('01JDVY00000000000000000000', 'Work', '#2196f3',
     'Beta scope: stability and the on-hold build. No new surface until the reno mental model settles.'),
    ('01JDVGT0000000000000000000', 'Travel', '#ff9800', NULL),
    ('01JDVGF0000000000000000000', 'Finance', '#9c27b0',
     'Self-assessment window closes in January — file early, ignore the December rush.');

-- Project 1: Kitchen reno — the tree, the span, a hold with a blocked
-- descendant, and two children already done (cabinet picked, samples in).
INSERT INTO tasks (id, parent_id, title, description, status_id, priority, size_id, due_date, position, completed_at, created_at) VALUES
    ('01JDVA00000000000000000000', NULL, 'Kitchen reno', 'Full kitchen refresh — cabinets, backsplash, the works', '01JT1000000000000000000000', NULL, NULL, NULL, '0000000010', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 days')),
    -- Doing + dated: the parent's computed span (first logged interval /
    -- max due over descendants) has something to show in the tree view.
    -- Overdue on purpose — the ladder's red badge has a live example.
    ('01JDVB00000000000000000000', '01JDVA00000000000000000000', 'Get three tile quotes', NULL, '01JT2000000000000000000000', 2, '01JS2000000000000000000000', date('now', '-1 days'), '0000000010', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-14 days')),
    ('01JDVC00000000000000000000', '01JDVA00000000000000000000', 'Pick cabinet hardware', NULL, '01JT3000000000000000000000', 3, '01JS1000000000000000000000', date('now', '+9 days'), '0000000020', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-9 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-15 days')),
    ('01JDVD00000000000000000000', '01JDVA00000000000000000000', 'Retile the backsplash', NULL, '01JT1000000000000000000000', NULL, '01JS4000000000000000000000', date('now', '+21 days'), '0000000030', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-16 days')),
    ('01JDVE00000000000000000000', '01JDVA00000000000000000000', 'Order tile samples', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000040', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-18 days')),
    -- The hold demo: the task's own status IS the hold (On hold — a blocking
    -- status), its child reads Blocked, and the root picks up Blockers.
    ('01JDVF00000000000000000000', '01JDVA00000000000000000000', 'Book plumber visit', 'Waiting on the plumber to call back', '01JT4000000000000000000000', NULL, '01JS2000000000000000000000', date('now', '+4 days'), '0000000050', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-16 days')),
    ('01JDVG00000000000000000000', '01JDVF00000000000000000000', 'Confirm fixture compatibility', NULL, '01JT1000000000000000000000', NULL, '01JS1000000000000000000000', date('now', '+5 days'), '0000000010', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-18 days')),
    -- More completed history and forward work: the by-goal distribution
    -- and the burn-down need legs beyond the original set.
    ('01JDVA10000000000000000000', '01JDVA00000000000000000000', 'Order the tap', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000060', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-8 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-20 days')),
    ('01JDVA20000000000000000000', '01JDVA00000000000000000000', 'Book the skip', NULL, '01JT1000000000000000000000', NULL, '01JS2000000000000000000000', date('now', '+14 days'), '0000000070', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 days')),

-- Project 2: Ship Weorc beta — the dev-work mirror: an overdue bug that
-- leads Next-up, a due-today note draft, and two just-finished chores with
-- journal + work-log history.
    ('01JDVH00000000000000000000', NULL, 'Ship Weorc beta', NULL, '01JT1000000000000000000000', NULL, NULL, NULL, '0000000020', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-12 days')),
    ('01JDVJ00000000000000000000', '01JDVH00000000000000000000', 'Fix ladder tie-break on overdue', NULL, '01JT1000000000000000000000', 1, '01JS1000000000000000000000', date('now', '-2 days'), '0000000010', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-19 days')),
    ('01JDVK00000000000000000000', '01JDVH00000000000000000000', 'Write beta release notes', 'Covers the On-hold build and the sizing pass', '01JT2000000000000000000000', 2, '01JS1000000000000000000000', date('now'), '0000000020', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-20 days')),
    ('01JDVL00000000000000000000', '01JDVH00000000000000000000', 'Set up e2e CI run', NULL, '01JT3000000000000000000000', 4, '01JS2000000000000000000000', NULL, '0000000030', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-16 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-21 days')),
    ('01JDVM00000000000000000000', '01JDVH00000000000000000000', 'Migrate dev DB to the new schema', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000040', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-22 days')),
    ('01JDVH10000000000000000000', '01JDVH00000000000000000000', 'Fix the CSP header', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000050', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-16 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-24 days')),
    ('01JDVH20000000000000000000', '01JDVH00000000000000000000', 'Write the migration notes', NULL, '01JT1000000000000000000000', NULL, '01JS2000000000000000000000', date('now', '+6 days'), '0000000060', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 days')),

-- Inbox captures: bare roots, nothing set — untriaged by construction,
-- parked on Backlog (capture lands parked; promote to commit).
-- Ages span the freshness buckets: passport and gym are the 90+ examples.
    ('01JDVN00000000000000000000', NULL, 'Renew passport', NULL, '01JT0000000000000000000000', NULL, NULL, NULL, '0000000030', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-95 days')),
    ('01JDVP00000000000000000000', NULL, 'Look into a standing desk mat', NULL, '01JT3000000000000000000000', NULL, NULL, NULL, '0000000040', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-11 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-11 days')),
    ('01JDVR00000000000000000000', NULL, 'Fix the squeaky front door', NULL, '01JT3000000000000000000000', NULL, NULL, NULL, '0000000050', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-21 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-100 days')),
    ('01JDVI00000000000000000000', NULL, 'Cancel the unused gym membership', NULL, '01JT0000000000000000000000', NULL, NULL, NULL, '0000000060', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 days')),
    ('01JDVE30000000000000000000', NULL, 'Compare broadband deals', NULL, '01JT0000000000000000000000', NULL, NULL, NULL, '0000000140', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-13 days')),
    ('01JDVE40000000000000000000', NULL, 'Sort the loft insulation quotes', NULL, '01JT0000000000000000000000', NULL, NULL, NULL, '0000000150', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-36 days')),

-- Project 3: Trip to Portugal — a deadline-shaped project: one leg already
-- booked, one in flight, a second hold (visas — the pattern repeats), and
-- undated nice-to-haves at the tail.
    ('01JDVS00000000000000000000', NULL, 'Trip to Portugal', 'Ten days in October — Lisbon, then the Algarve', '01JT1000000000000000000000', NULL, NULL, date('now', '+40 days'), '0000000070', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-40 days')),
    ('01JDVT00000000000000000000', '01JDVS00000000000000000000', 'Book flights', 'Outbound booked; return still to buy', '01JT3000000000000000000000', 1, '01JS2000000000000000000000', NULL, '0000000010', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-41 days')),
    ('01JDVU00000000000000000000', '01JDVS00000000000000000000', 'Reserve the Alfama apartment', NULL, '01JT2000000000000000000000', 2, '01JS2000000000000000000000', date('now', '+14 days'), '0000000020', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-22 days')),
    -- Second hold: same mechanism, different domain — waiting on the visa
    -- appointment calendar, not a person. Fresh 0–7 example.
    ('01JDVV00000000000000000000', '01JDVS00000000000000000000', 'Apply for the visa', 'Appointment slots open on the 1st', '01JT4000000000000000000000', 1, '01JS1000000000000000000000', date('now', '+21 days'), '0000000030', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 days')),
    ('01JDVW00000000000000000000', '01JDVS00000000000000000000', 'Draft the five-day itinerary', NULL, '01JT1000000000000000000000', 3, '01JS4000000000000000000000', date('now', '+25 days'), '0000000040', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-24 days')),
    ('01JDVX00000000000000000000', '01JDVS00000000000000000000', 'Buy travel insurance', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000050', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-13 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-26 days')),
    ('01JDVS10000000000000000000', '01JDVS00000000000000000000', 'Buy the guidebook', NULL, '01JT3000000000000000000000', NULL, '01JS0000000000000000000000', NULL, '0000000060', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-19 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-28 days')),
    ('01JDVS20000000000000000000', '01JDVS00000000000000000000', 'Reserve the restaurant', NULL, '01JT1000000000000000000000', NULL, NULL, date('now', '+30 days'), '0000000070', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')),

-- Project 4: 2025 tax return — the annual chore with a paper trail: legs
-- done with work-log entries, one in flight with a journal note, the
-- deadline and the payment after it.
    ('01JDTA00000000000000000000', NULL, '2025 tax return', 'Self-assessment; the deadline is the point', '01JT1000000000000000000000', NULL, NULL, date('now', '+28 days'), '0000000080', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-33 days')),
    ('01JDTB00000000000000000000', '01JDTA00000000000000000000', 'Gather P60 and interest statements', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000010', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-34 days')),
    ('01JDTC00000000000000000000', '01JDTA00000000000000000000', 'Reconcile freelance invoices', 'Two clients paid in the wrong tax year — flag both to the accountant', '01JT2000000000000000000000', 1, '01JS4000000000000000000000', date('now', '+6 days'), '0000000020', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-45 days')),
    ('01JDTD00000000000000000000', '01JDTA00000000000000000000', 'Submit the self-assessment', NULL, '01JT1000000000000000000000', 1, '01JS2000000000000000000000', date('now', '+21 days'), '0000000030', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-26 days')),
    ('01JDTE00000000000000000000', '01JDTA00000000000000000000', 'Pay the balancing payment', NULL, '01JT1000000000000000000000', NULL, '01JS2000000000000000000000', date('now', '+28 days'), '0000000040', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-35 days')),
    ('01JDTA10000000000000000000', '01JDTA00000000000000000000', 'Check the tax code changes', NULL, '01JT3000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000050', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-13 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days')),

-- Project 5: Plan the garden build — the parked-project demo: a Backlog
-- parent with every child backlogged except one already in flight. The
-- promotion roll-up adopts the parent the next time a child's status
-- changes (the automation's live case).
    ('01JDVG10000000000000000000', NULL, 'Plan the garden build', 'Parked until the spring — sketch first, spend later', '01JT0000000000000000000000', NULL, NULL, NULL, '0000000110', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-47 days')),
    ('01JDVG20000000000000000000', '01JDVG10000000000000000000', 'Sketch the layout', NULL, '01JT0000000000000000000000', NULL, '01JS1000000000000000000000', NULL, '0000000010', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-47 days')),
    ('01JDVG30000000000000000000', '01JDVG10000000000000000000', 'Price the decking', 'Quoted early while the numbers were being looked at', '01JT2000000000000000000000', NULL, '01JS2000000000000000000000', date('now', '+9 days'), '0000000020', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')),
    ('01JDVG40000000000000000000', '01JDVG10000000000000000000', 'Clear the old patio', NULL, '01JT0000000000000000000000', NULL, '01JS4000000000000000000000', NULL, '0000000030', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-47 days')),

-- Dated standalone roots: actionable work that never needed a project —
-- they sit in Next-up by their own dates, not in the Inbox. Fresh 0–7
-- examples.
    ('01JDVC10000000000000000000', NULL, 'Renew car insurance', 'Comparison site quotes beat the renewal letter two years running', '01JT1000000000000000000000', 1, '01JS1000000000000000000000', date('now', '+8 days'), '0000000090', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-5 days')),
    ('01JDVD10000000000000000000', NULL, 'Book the dentist checkup', NULL, '01JT1000000000000000000000', 2, NULL, date('now', '+35 days'), '0000000100', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days')),
    ('01JDVE10000000000000000000', NULL, 'Service the boiler', 'Annual service — the engineer books up fast', '01JT1000000000000000000000', 3, '01JS2000000000000000000000', date('now', '+12 days'), '0000000120', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-9 days')),
    ('01JDVE20000000000000000000', NULL, 'Book the annual eye test', NULL, '01JT1000000000000000000000', NULL, NULL, date('now', '+45 days'), '0000000130', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-34 days'));

-- Goals tag roots, leaves, and the finished work — the by-goal
-- distribution reads off completions, so the done legs carry tags too
-- (travel insurance is both Travel and Finance: sums may overlap, by
-- contract). Goals attach to any task.
INSERT INTO task_goals (task_id, goal_id) VALUES
    ('01JDVA00000000000000000000', '01JDVZ00000000000000000000'),
    ('01JDVH00000000000000000000', '01JDVY00000000000000000000'),
    ('01JDVK00000000000000000000', '01JDVY00000000000000000000'),
    ('01JDVS00000000000000000000', '01JDVGT0000000000000000000'),
    ('01JDVU00000000000000000000', '01JDVGT0000000000000000000'),
    ('01JDTA00000000000000000000', '01JDVGF0000000000000000000'),
    ('01JDTC00000000000000000000', '01JDVGF0000000000000000000'),
    ('01JDVC00000000000000000000', '01JDVZ00000000000000000000'),
    ('01JDVE00000000000000000000', '01JDVZ00000000000000000000'),
    ('01JDVL00000000000000000000', '01JDVY00000000000000000000'),
    ('01JDVM00000000000000000000', '01JDVY00000000000000000000'),
    ('01JDVT00000000000000000000', '01JDVGT0000000000000000000'),
    ('01JDVX00000000000000000000', '01JDVGT0000000000000000000'),
    ('01JDVX00000000000000000000', '01JDVGF0000000000000000000'),
    ('01JDTB00000000000000000000', '01JDVGF0000000000000000000'),
    ('01JDVA10000000000000000000', '01JDVZ00000000000000000000'),
    ('01JDVH10000000000000000000', '01JDVY00000000000000000000'),
    ('01JDVS10000000000000000000', '01JDVGT0000000000000000000'),
    ('01JDTA10000000000000000000', '01JDVGF0000000000000000000');

-- Work Notes: the journal on real rows — inert prose beside the work.
INSERT INTO task_notes (id, task_id, body, created_at, updated_at) VALUES
    ('01JDVNA0000000000000000000', '01JDVJ00000000000000000000',
     'Tie-break reads position before due date when both tasks are overdue — next-up.go sorts the overdue group as one bucket.',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 days')),
    ('01JDVNB0000000000000000000', '01JDVK00000000000000000000',
     'Draft covers: On-hold build, unitless points, Work Log. Still missing the seed changes.',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('01JDVNC0000000000000000000', '01JDTC00000000000000000000',
     'Acme invoice paid 2 April, Bluebird paid 28 March — both land in the new tax year. Accountant says split by payment date, not invoice date.',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 days')),
    ('01JDVND0000000000000000000', '01JDVT00000000000000000000',
     'Outbound seat 14A booked. Return fares jump after the 20th — decide before then even if the itinerary is unfinished.',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-6 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-5 days'));

-- Work Log: a task's time — pure time, no prose; the journal above owns
-- that. Blocks anchor to the CURRENT week so the Performance page's
-- time chart always has data: past days logged, today split around now,
-- tomorrow planned (planned = logged: a schedule block IS an entry).
-- The week anchor: today minus the days-since-Monday (strftime %w is
-- Sunday-first, so (w+6)%7 walks back to Monday), then +N days within it.
INSERT INTO task_log (id, task_id, start_at, end_at, created_at, updated_at) VALUES
    -- Early-week block (elapsed once the week is underway; still a valid
    -- planned block if the seed applies on Monday morning). Offsets are
    -- printf'd with an explicit sign — '-' || -1 would concatenate to the
    -- invalid "--1 days" on a Monday apply.
    ('01JDVLA0000000000000000000', '01JDVM00000000000000000000',
     strftime('%Y-%m-%dT09:00:00.000Z', 'now', printf('%+d days', -((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT10:30:00.000Z', 'now', printf('%+d days', -((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Tuesday afternoon on the notes draft — this week's Tuesday, which is
    -- behind us from Tuesday on and ahead of us early in the week.
    ('01JDVLB0000000000000000000', '01JDVK00000000000000000000',
     strftime('%Y-%m-%dT14:00:00.000Z', 'now', printf('%+d days', 1 - ((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT15:00:00.000Z', 'now', printf('%+d days', 1 - ((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Midnight-crossing session on the invoices: Tue 23:00 → Wed 01:00 —
    -- the split-across-days contract has a live example.
    ('01JDVLC0000000000000000000', '01JDTC00000000000000000000',
     strftime('%Y-%m-%dT23:00:00.000Z', 'now', printf('%+d days', 1 - ((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT01:00:00.000Z', 'now', printf('%+d days', 2 - ((CAST(strftime('%w', 'now') AS INTEGER) + 6) % 7))),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Today, already elapsed (quotes — the overdue one still got time).
    ('01JDVLD0000000000000000000', '01JDVB00000000000000000000',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-4 hours'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hours'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Today, still ahead — the planned half of today's split.
    ('01JDVLE0000000000000000000', '01JDVK00000000000000000000',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 hours'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+3 hours'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    -- Tomorrow, planned: two blocks ahead of the week's end.
    ('01JDVLF0000000000000000000', '01JDVK00000000000000000000',
     strftime('%Y-%m-%dT09:00:00.000Z', 'now', '+1 days'),
     strftime('%Y-%m-%dT11:00:00.000Z', 'now', '+1 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('01JDVLG0000000000000000000', '01JDVM00000000000000000000',
     strftime('%Y-%m-%dT14:00:00.000Z', 'now', '+1 days'),
     strftime('%Y-%m-%dT15:30:00.000Z', 'now', '+1 days'),
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- +goose Down
-- All app data, in FK-safe order: every table referencing tasks goes before
-- tasks itself — without the task_notes/task_log deletes the reset fails on
-- live journal/work-log rows. task_goals before tasks. Statuses and
-- sizes are migration defaults, not seed data — they survive.
DELETE FROM task_notes;
DELETE FROM task_log;
DELETE FROM task_goals;
DELETE FROM tasks;
DELETE FROM goals;
DELETE FROM settings;
