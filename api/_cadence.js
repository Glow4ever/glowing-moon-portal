// api/_cadence.js
//
// One weekly rhythm per client, shared by the report job, the team reminder
// job and the Admin screen so they can never disagree about what is due.
//
// Two dates per client, each with one job:
//   delivery_start_date  ("Delivery week 1")  starts the weekly rhythm.
//   retainer_start_date  ("Onboard date")     starts the quarters.
//
// A client with no delivery_start_date is ONBOARDING: the delivery clock is
// off, so no reports are drafted and no delivery reminders go out.
//
// Weeks run Monday to Sunday. Review sends follow a 4-week cycle:
//   W1 delivery | W2 quiet | W3 delivery | W4 quiet
// The monthly report (recap for operational clients) follows the CALENDAR
// month, not the cycle: it goes out the week of the first Monday of each
// month and covers the whole previous month. It can land in any cycle week,
// including a delivery week. Every 12 weeks of the client's own quarter, the quarterly call reminder
// starts at week 9 and clears once the call is marked booked.
//
// Everything else should call weekPlan(client, today) and never work out the
// week itself. The browser never works out the week: it asks api/week-plan.js.

const DAY = 24 * 60 * 60 * 1000

function parseDate(s) { return new Date(String(s).slice(0, 10) + 'T00:00:00Z') }
function iso(d) { return d.toISOString().slice(0, 10) }
function addDays(d, n) { return new Date(d.getTime() + n * DAY) }
function todayUTC() { return parseDate(iso(new Date())) }
function mondayOnOrBefore(d) { return addDays(d, -((d.getUTCDay() + 6) % 7)) }

// Position within the 4-week cycle, counted from the delivery start.
function cadenceFor(anchorStr, today) {
  if (!anchorStr) return null
  const start = mondayOnOrBefore(parseDate(anchorStr))
  const days = Math.floor((today - start) / DAY)
  if (days < 0) return null
  const weekIndex = Math.floor(days / 7)
  const cycleIndex = Math.floor(weekIndex / 4)
  const weekStart = addDays(start, weekIndex * 7)
  return {
    start,
    weekIndex,
    weekInCycle: (weekIndex % 4) + 1,
    cycleIndex,
    cycleStart: addDays(start, cycleIndex * 28),
    weekStart,
    weekEnd: addDays(weekStart, 6),
  }
}

// Position within the client's 12-week quarter, counted from the onboard date.
function quarterFor(anchorStr, today) {
  if (!anchorStr) return null
  const start = mondayOnOrBefore(parseDate(anchorStr))
  const days = Math.floor((today - start) / DAY)
  if (days < 0) return null
  const weekIndex = Math.floor(days / 7)
  const quarterIndex = Math.floor(weekIndex / 12)
  const quarterStart = addDays(start, quarterIndex * 84)
  return {
    quarterIndex,
    quarterNumber: quarterIndex + 1,
    quarterStart,
    quarterEnd: addDays(quarterStart, 83),
    weekInQuarter: (weekIndex % 12) + 1,
  }
}

// The rhythm is anchored on delivery week 1 only. No fallback: a client
// without it is onboarding.
function anchorFor(client) {
  return client?.delivery_start_date || null
}

// Quarters count from the onboard date. If it is missing, fall back to the
// delivery start so the call reminder still works.
function quarterAnchorFor(client) {
  return client?.retainer_start_date || client?.delivery_start_date || null
}

// Which cadence template a client follows. Pulse gets its own in Session 6.
function templateFor(client) {
  return client?.primary_frame === 'operations' ? 'operational' : 'standard'
}

// Text for the monthly recap item, per template.
const RECAP_TEXT = {
  standard: { text: 'Monthly report goes out (draft arrives by email)', short: 'monthly report week' },
  operational: { text: 'Monthly recap goes out (write your summary first)', short: 'monthly recap week' },
}

const TEMPLATES = {
  standard: {
    1: { kind: 'delivery', text: 'Send review cycle', short: 'delivery week' },
    // Two-week note switched off Nov 12, 2026: review cycles in weeks 1 and 3
    // already keep clients hearing from us. To bring it back, restore:
    // 2: { kind: 'note', text: 'Two-week note goes out', short: 'two-week note week' },
    2: null,
    3: { kind: 'delivery', text: 'Send review cycle', short: 'delivery week' },
    4: null,
  },
  operational: {
    1: { kind: 'delivery', text: 'Send review cycle', short: 'delivery week' },
    2: null,
    3: { kind: 'delivery', text: 'Send review cycle', short: 'delivery week' },
    4: null,
  },
}

// Booked counts for the current quarter only if it was marked after the
// quarter began, so last quarter's booking never silences this quarter.
function quarterlyCallDue(quarter, bookedAt) {
  if (!quarter || quarter.weekInQuarter < 9) return false
  return !(bookedAt && new Date(bookedAt) >= quarter.quarterStart)
}

// The monthly recap for the week starting weekStart (a Monday). It goes out
// the week whose Monday is the first Monday of a calendar month (day 1 to 7)
// and covers the whole previous month. If the client's delivery started
// during that month the period starts at their first week and is partial.
// Nothing is due if delivery started after the month ended.
function recapFor(weekStart, deliveryStart) {
  if (weekStart.getUTCDate() > 7) return null
  const y = weekStart.getUTCFullYear()
  const m = weekStart.getUTCMonth()
  const monthFirst = new Date(Date.UTC(y, m - 1, 1))
  const monthLast = new Date(Date.UTC(y, m, 0))
  if (deliveryStart > monthLast) return null
  const partial = deliveryStart > monthFirst
  return {
    periodStart: partial ? deliveryStart : monthFirst,
    periodEnd: monthLast,
    partial,
    monthLabel: monthFirst.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }),
  }
}

// Monday of the next delivery week after the current one.
function nextDeliveryStart(cad, template) {
  for (let i = 1; i <= 4; i++) {
    const w = ((cad.weekInCycle - 1 + i) % 4) + 1
    if (TEMPLATES[template][w]?.kind === 'delivery') return addDays(cad.weekStart, i * 7)
  }
  return null
}

// What is due for a client this week. Returns:
//   status    'onboarding' (no delivery week 1), 'upcoming' (starts later), 'active'
//   template  'standard' | 'operational'
//   cycle     cycle position (active only)
//   quarter   quarter position (null if no onboard/delivery date yet)
//   items     [{ kind: 'delivery' | 'note' | 'report' | 'call', text }]
//   recap     this week's monthly recap window (or null): periodStart, periodEnd, partial
//   weekLabel short name of this week, e.g. 'two-week note week'
//   nextDelivery  Date of the next delivery week's Monday (active only)
//   chip      one line for the client card
function weekPlan(client, today, opts = {}) {
  const template = templateFor(client)
  const anchor = anchorFor(client)
  const quarter = quarterFor(quarterAnchorFor(client), today)
  const base = { template, quarter, items: [], cycle: null, weekLabel: null, nextDelivery: null, recap: null }

  if (!anchor) {
    return { ...base, status: 'onboarding', chip: 'Onboarding' }
  }
  const cycle = cadenceFor(anchor, today)
  if (!cycle) {
    const startsOn = mondayOnOrBefore(parseDate(anchor))
    return { ...base, status: 'upcoming', startsOn, chip: 'Delivery starts ' + shortDate(startsOn) }
  }

  const slot = TEMPLATES[template][cycle.weekInCycle]
  const items = []
  if (slot) items.push({ kind: slot.kind, text: slot.text })
  const recap = recapFor(cycle.weekStart, cycle.start)
  if (recap) items.push({ kind: 'report', text: RECAP_TEXT[template].text })
  if (quarterlyCallDue(quarter, opts.quarterlyCallBookedAt ?? client.quarterly_call_booked_at)) {
    items.push({ kind: 'call', text: 'Book quarterly call (quarter ends ' + shortDate(quarter.quarterEnd) + ')' })
  }
  const recapShort = recap ? RECAP_TEXT[template].short : null
  const weekLabel = slot && recap ? slot.short.replace(/ week$/, '') + ' + ' + recapShort
    : slot ? slot.short
    : recap ? recapShort
    : 'quiet week'
  const chip = (quarter ? 'Q' + quarter.quarterNumber + ', week ' + quarter.weekInQuarter + ', ' : '') + weekLabel

  return {
    ...base,
    status: 'active',
    cycle,
    items,
    recap,
    weekLabel,
    nextDelivery: nextDeliveryStart(cycle, template),
    chip,
  }
}

function shortDate(d) {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

module.exports = {
  DAY, parseDate, iso, addDays, todayUTC, mondayOnOrBefore,
  cadenceFor, quarterFor, anchorFor, quarterAnchorFor, templateFor,
  quarterlyCallDue, recapFor, weekPlan, shortDate,
}
