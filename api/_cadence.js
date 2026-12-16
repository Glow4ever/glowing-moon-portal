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
// PULSE clients (service_tier = 'pulse') do not follow the 4-week cycle.
// Their week is built from their calls (opts.calls): each call starts a chain
//   call (day 0) -> edit and schedule by day E -> client review to day E+R
//   -> first post the day after
// with E = edit_window_days (default 3) and R = review_window_days
// (default 4), so the first post lands on day 8. A missed call does not
// skip its delivery: it is built from bank content instead. Cover is how
// many weeks of posting the bank can carry (opts.coverWeeks, worked out by
// _weekitems.js). The monthly report follows the calendar month as for
// everyone else.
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

// Which cadence template a client follows.
function templateFor(client) {
  if (client?.service_tier === 'pulse') return 'pulse'
  return client?.primary_frame === 'operations' ? 'operational' : 'standard'
}

// Text for the monthly recap item, per template.
const RECAP_TEXT = {
  pulse: { text: 'Monthly report goes out (draft arrives by email)', short: 'monthly report week' },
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


// ---------- Pulse ----------

const PULSE_POSTS_PER_WEEK = 4      // the posting floor; cover is measured in it
const COVER_WARN_WEEKS = 2          // flag when cover drops below this
const UNMARKED_GRACE_HOURS = 3      // after a call ends, before asking if it happened
const LIVE_STATUSES = ['scheduled', 'done', 'missed']
const MIN_CALLS_AHEAD = 2            // flag when fewer regular calls are booked ahead
const CALLS_NOTICE_DAYS = 5         // monthly calls email: prompt this many days before renewal

// The next renewal date on or after `today` for a billing day of the month.
function nextRenewal(today, billingDay) {
  if (!billingDay) return null
  const y = today.getUTCFullYear(), m = today.getUTCMonth()
  const thisMonth = new Date(Date.UTC(y, m, billingDay))
  return thisMonth >= today ? thisMonth : new Date(Date.UTC(y, m + 1, billingDay))
}

// The calendar day a call falls on in the client's own time zone.
function callDay(call, tz) {
  const parts = {}
  new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(call.scheduled_at)).forEach(p => { parts[p.type] = p.value })
  return parseDate(parts.year + '-' + parts.month + '-' + parts.day)
}

function dayName(d) {
  return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + shortDate(d)
}

// The chain of dates that hangs off one call.
function chainFor(call, client) {
  const edit = client.edit_window_days ?? 3
  const review = client.review_window_days ?? 4
  const day = callDay(call, client.call_timezone)
  const editBy = addDays(day, edit)
  const reviewTo = addDays(editBy, review)
  return { call, day, editBy, reviewTo, firstPost: addDays(reviewTo, 1) }
}

// A missed call counts as made up once a later call points back at it.
function makeupFor(missed, calls) {
  return calls.find(c => c.rescheduled_from === missed.id && (c.status === 'scheduled' || c.status === 'done')) || null
}

function coverText(w) {
  return 'Cover ' + w + ' wk' + (w === 1 ? '' : 's')
}

function pulseWeek(client, today, opts) {
  const now = opts.now || new Date()
  const weekStart = mondayOnOrBefore(today)
  const weekEnd = addDays(weekStart, 6)
  const calls = (opts.calls || [])
    .filter(c => LIVE_STATUSES.includes(c.status))
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))
  const chains = calls.map(c => chainFor(c, client))
  const coverWeeks = typeof opts.coverWeeks === 'number' ? opts.coverWeeks : null

  const items = []
  const lines = []

  // One line per call whose chain touches this week.
  for (const ch of chains) {
    if (ch.firstPost < weekStart || ch.day > weekEnd) continue
    if (ch.call.rescheduled_from) {
      lines.push('Makeup call ' + dayName(ch.day) + (ch.call.status === 'done' ? ' · done, footage adds to the bank' : ' · footage adds to the bank'))
    } else if (ch.call.status === 'missed') {
      const mk = makeupFor(ch.call, calls)
      lines.push('Missed ' + dayName(ch.day) +
        ' · ' + (mk ? 'makeup ' + dayName(callDay(mk, client.call_timezone)) : 'makeup not booked') +
        ' · delivery from bank due ' + dayName(ch.editBy))
    } else {
      lines.push('Call ' + dayName(ch.day) + ' · edit by ' + dayName(ch.editBy) +
        ' · review to ' + dayName(ch.reviewTo) + ' · first post ' + dayName(ch.firstPost))
    }
  }
  if (lines.length && coverWeeks !== null) lines[lines.length - 1] += ' · ' + coverText(coverWeeks)
  for (const t of lines) items.push({ kind: 'pulse', text: t })

  // A delivery is due this week for every regular call whose edit deadline
  // falls in it, including missed calls (built from the bank). Makeup calls
  // do not add a delivery: the missed call's delivery already went out on
  // time from the bank, and the makeup footage refills the bank.
  const regular = chains.filter(ch => !ch.call.rescheduled_from)
  regular.forEach((ch, i) => {
    if (ch.editBy < weekStart || ch.editBy > weekEnd) return
    const next = regular.slice(i + 1).find(n => n.day > ch.day)
    items.push({
      kind: 'delivery',
      text: (ch.call.status === 'missed' ? 'Send delivery from bank' : 'Send delivery') + ' (due ' + dayName(ch.editBy) + ')',
      callId: ch.call.id,
      fromBank: ch.call.status === 'missed',
      since: ch.day,
      until: next ? next.day : addDays(ch.day, 14),
    })
  })

  // Calls that ended a while ago and were never marked.
  for (const c of calls) {
    if (c.status !== 'scheduled') continue
    const end = new Date(c.scheduled_at).getTime() + ((c.duration_minutes || 60) + UNMARKED_GRACE_HOURS * 60) * 60000
    if (end < now.getTime()) {
      items.push({ kind: 'flag', level: 'warn', callId: c.id, action: 'mark_call',
        text: 'Did the ' + dayName(callDay(c, client.call_timezone)) + ' call happen? Mark it done or missed' })
    }
  }

  // Missed calls in the last two weeks with no makeup booked.
  for (const c of calls) {
    if (c.status !== 'missed' || makeupFor(c, calls)) continue
    if (new Date(c.scheduled_at) < addDays(today, -14)) continue
    const missedOn = dayName(callDay(c, client.call_timezone))
    items.push(c.makeup_sent_at
      ? { kind: 'flag', level: 'warn', callId: c.id, action: 'add_makeup',
          text: 'Makeup message sent ' + shortDate(new Date(c.makeup_sent_at)) + ' (' + missedOn + ' call missed). Add the makeup call once the client picks a time' }
      : { kind: 'flag', level: 'warn', callId: c.id, action: 'send_makeup',
          text: 'Makeup call not booked (' + missedOn + ' call missed). Review and send the makeup message' })
  }

  // At risk until a call actually happens; red after two misses in a row.
  const past = calls.filter(c => (c.status === 'done' || c.status === 'missed') && new Date(c.scheduled_at) <= now)
  const last = past[past.length - 1]
  const prev = past[past.length - 2]
  let risk = null
  if (last && last.status === 'missed') {
    risk = prev && prev.status === 'missed' ? 'two_missed' : 'at_risk'
    items.push(risk === 'two_missed'
      ? { kind: 'flag', level: 'alert', text: 'Two calls missed in a row' + (coverWeeks !== null ? ' · ' + coverText(coverWeeks) + ' left' : '') + '. Decide next steps with the client' }
      : { kind: 'flag', level: 'warn', text: 'At risk: last call missed. Reach out personally before the next call' })
  }

  // Monthly calls email: from 5 days before the plan renews until it does,
  // unless already sent for that renewal.
  const renewsOn = nextRenewal(today, client.billing_day)
  if (renewsOn && today >= addDays(renewsOn, -CALLS_NOTICE_DAYS)) {
    const sent = (opts.noticesSent || []).some(n => n.kind === 'calls_month' && n.period_start === iso(renewsOn))
    if (!sent) {
      items.push({ kind: 'flag', action: 'send_calls_notice', renewsOn: iso(renewsOn),
        text: 'Monthly calls email due (plan renews ' + dayName(renewsOn) + '). Review and send' })
    }
  }

  // The standing series is running out: fewer than 2 regular calls booked
  // in the next six weeks (calls are loaded that far ahead).
  const ahead = calls.filter(c => c.status === 'scheduled' && !c.rescheduled_from && new Date(c.scheduled_at) > now).length
  if (ahead < MIN_CALLS_AHEAD) {
    items.push({ kind: 'flag', level: 'warn',
      text: (ahead === 0 ? 'No calls booked' : 'Only 1 call booked') + ' in the next 6 weeks. Book the next series in Cal.com' })
  }

  if (coverWeeks !== null && coverWeeks < COVER_WARN_WEEKS) {
    items.push({ kind: 'flag', level: 'alert', text: 'Cover low: ' + coverWeeks + ' wk' + (coverWeeks === 1 ? '' : 's') + ' of posts left in the bank' })
  }

  const upcoming = regular.filter(ch => ch.editBy > weekEnd)
  const callThisWeek = chains.some(ch => ch.day >= weekStart && ch.day <= weekEnd)
  return {
    items,
    callThisWeek,
    risk,
    coverWeeks,
    nextDelivery: upcoming.length ? upcoming[0].editBy : null,
  }
}

// What is due for a client this week. Returns:
//   status    'onboarding' (no delivery week 1), 'upcoming' (starts later), 'active'
//   template  'standard' | 'operational' | 'pulse'
//   cycle     cycle position (active, non-Pulse only)
//   quarter   quarter position (null if no onboard/delivery date yet)
//   items     [{ kind: 'delivery' | 'note' | 'report' | 'call', text }]
//   recap     this week's monthly recap window (or null): periodStart, periodEnd, partial
//   weekLabel short name of this week, e.g. 'two-week note week'
//   nextDelivery  Date of the next delivery week's Monday (active only)
//   chip      one line for the client card
//   pulse     Pulse only: { callThisWeek, risk, coverWeeks }
// opts (Pulse): calls (rows from the calls table), coverWeeks, now.
function weekPlan(client, today, opts = {}) {
  const template = templateFor(client)
  const anchor = anchorFor(client)
  const quarter = quarterFor(quarterAnchorFor(client), today)
  const base = { template, quarter, items: [], cycle: null, weekLabel: null, nextDelivery: null, recap: null }

  if (!anchor) {
    return { ...base, status: 'onboarding', chip: 'Onboarding' }
  }
  if (template === 'pulse') {
    const startsOn = mondayOnOrBefore(parseDate(anchor))
    if (today < startsOn) {
      return { ...base, status: 'upcoming', startsOn, chip: 'Delivery starts ' + shortDate(startsOn) }
    }
    const pw = pulseWeek(client, today, opts)
    const items = [...pw.items]
    const recap = recapFor(mondayOnOrBefore(today), startsOn)
    if (recap) items.push({ kind: 'report', text: RECAP_TEXT.pulse.text })
    if (quarterlyCallDue(quarter, opts.quarterlyCallBookedAt ?? client.quarterly_call_booked_at)) {
      items.push({ kind: 'call', text: 'Book quarterly call (quarter ends ' + shortDate(quarter.quarterEnd) + ')' })
    }
    const parts = [pw.callThisWeek ? 'call week' : 'between calls']
    if (recap) parts.push('monthly report')
    const weekLabel = parts.join(' + ')
    const chip = (quarter ? 'Q' + quarter.quarterNumber + ', week ' + quarter.weekInQuarter + ', ' : '') + 'Pulse, ' + weekLabel +
      (pw.coverWeeks !== null ? ' · ' + coverText(pw.coverWeeks) : '')
    return {
      ...base,
      status: 'active',
      items,
      recap,
      weekLabel,
      nextDelivery: pw.nextDelivery,
      chip,
      pulse: { callThisWeek: pw.callThisWeek, risk: pw.risk, coverWeeks: pw.coverWeeks },
    }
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
  callDay, chainFor, nextRenewal, PULSE_POSTS_PER_WEEK, COVER_WARN_WEEKS,
}
