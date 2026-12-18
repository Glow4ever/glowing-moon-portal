// api/week-plan.js
//
// The one place the browser asks "what is due?". Reads the same source as
// the Monday email (_weekitems.js, built on weekPlan in _cadence.js), so the
// This Week page and the email always match item for item.
//
//   GET                       the plan for every client. Each row says
//                             whether the signed-in person manages it, so
//                             the page can list theirs first.
//   POST {action:'mark_call_booked', clientId}
//                             clears the quarterly call reminder. Admin or
//                             editor.
//   POST {action:'preview', client:{...}}
//                             admin only. One line describing this week for
//                             the dates typed into the Edit panel.
//
// Pulse call actions (admin or editor):
//   POST {action:'mark_call', callId, status:'done'|'missed', recordingUrl?}
//   POST {action:'makeup_draft', callId}
//                             returns a subject and message for the producer
//                             to edit. Nothing is sent.
//   POST {action:'send_makeup', callId, subject, body}
//                             emails the client's notification address from
//                             noreply, with replies going to the sender, and
//                             records when it was sent.
//   POST {action:'calls_notice_draft', clientId, renewsOn}
//   POST {action:'send_calls_notice', clientId, renewsOn, subject, body}
//                             the monthly "your calls for the month ahead"
//                             email for a Pulse client, drafted from their
//                             booked calls, reviewed and sent by the team.
//   POST {action:'dismiss_calcom', id}
//                             hides a Cal.com booking from "Cal.com bookings
//                             to check" once it has been dealt with.
//   POST {action:'add_makeup', callId, when:'YYYY-MM-DDTHH:mm'}
//                             books the makeup call, `when` being wall-clock
//                             time in the client's call time zone.

const { requireAuth } = require('./_auth')
const { createClient } = require('@supabase/supabase-js')
const { Resend } = require('resend')
const { iso, addDays, todayUTC, mondayOnOrBefore, weekPlan, shortDate, callDay } = require('./_cadence')
const { buildWeek } = require('./_weekitems')
const { loadTeam, responsibleId } = require('./_team')
const { ensureBanks } = require('./_quarter-history')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const resend = new Resend(process.env.RESEND_API_KEY)

// ---------- Pulse call helpers ----------

// Makeup calls are booked on the producer's own Cal.com makeup page
// (see _intake.js). Bookings come back through calcom-webhook.js and are
// linked to the missed call automatically.
const { linksFor, producerEmail } = require('./_intake')

// "ev@glowingmoonmedia.com" -> "Ev"
function nameFromEmail(email) {
  const local = String(email || '').split('@')[0].split(/[._-]/)[0]
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : ''
}

// "Tuesday, January 5, 2:00 PM EST" in the client's time zone.
function callWhen(scheduledAt, tz) {
  return new Date(scheduledAt).toLocaleString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: tz || 'America/New_York', timeZoneName: 'short',
  })
}

function addMonthsUtc(d, n) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()))
}

function dayLong(d) {
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

// Wall-clock "YYYY-MM-DDTHH:mm" in a time zone -> the real moment (Date).
function zonedToUtc(local, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local || '')
  if (!m) return null
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  let guess = asUtc
  for (let i = 0; i < 2; i++) {
    const shown = wallClock(new Date(guess), tz)
    const sm = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(shown)
    const shownUtc = Date.UTC(+sm[1], +sm[2] - 1, +sm[3], +sm[4], +sm[5])
    guess += asUtc - shownUtc
  }
  return new Date(guess)
}

function escapeHtml(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function clientEmailHtml(body) {
  const paras = String(body).split(/\n{2,}/).map(p =>
    `<p style="margin:0 0 16px;font-size:15px;color:#cccccc;line-height:1.6;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0a0a0b;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0b;padding:40px 20px;"><tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#111113;border-radius:12px;overflow:hidden;border-top:2px solid #D3C9A7;">
        <tr><td style="padding:40px;">
          <div style="font-size:13px;letter-spacing:3px;color:#D3C9A7;text-transform:uppercase;font-weight:600;margin-bottom:24px;">Glowing Moon Media</div>
          ${paras}
        </td></tr>
      </table>
    </td></tr></table>
  </body></html>`
}

// A call plus its client, or an error response already sent.
async function loadCall(callId, res) {
  if (!callId) { res.status(400).json({ error: 'callId required' }); return null }
  const { data: call } = await supabase.from('calls').select('*').eq('id', callId).maybeSingle()
  if (!call) { res.status(404).json({ error: 'Call not found' }); return null }
  const { data: client } = await supabase
    .from('clients').select('id, name, notification_email, call_timezone, producer_id, service_tier')
    .eq('id', call.client_id).maybeSingle()
  if (!client) { res.status(404).json({ error: 'Client not found' }); return null }
  return { call, client }
}

// The next regular call after this one, for "before your next session".
async function nextCallAfter(call) {
  const { data } = await supabase
    .from('calls').select('scheduled_at')
    .eq('client_id', call.client_id).eq('status', 'scheduled')
    .is('rescheduled_from', null)
    .gt('scheduled_at', call.scheduled_at)
    .order('scheduled_at').limit(1)
  return data && data[0] ? data[0] : null
}

function previewText(plan) {
  if (plan.status === 'onboarding') return 'Onboarding. Delivery clock is off.'
  if (plan.status === 'upcoming') return 'Delivery starts ' + shortDate(plan.startsOn) + '.'
  if (!plan.cycle) return 'Pulse: this week runs on calls. ' + (plan.weekLabel ? 'This week: ' + plan.weekLabel + '.' : '')
  return 'This week is week ' + plan.cycle.weekInCycle + ' of 4 (' + plan.weekLabel.replace(/ week$/, '') + ').' +
    (plan.nextDelivery ? ' Next delivery: ' + shortDate(plan.nextDelivery) + '.' : '')
}

// Wall-clock "YYYY-MM-DDTHH:mm" in a timezone, matching how publish_date is stored.
function wallClock(date, tz) {
  const parts = {}
  new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).forEach(p => { parts[p.type] = p.value })
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

// Posts in an open delivery that go out within 48 hours and the client has
// not approved. Shown on This Week only. No email: the team decides whether
// to nudge the client, pull the post, or let it publish.
async function postFlags(clientsById) {
  const { data: items } = await supabase
    .from('review_cycle_items')
    .select('client_id, cycle_id, filename, review_status, schedule_draft_id, review_cycles!inner(resolved_at)')
    .not('schedule_draft_id', 'is', null)
    .in('review_status', ['awaiting', 'changes_requested'])
    .is('review_cycles.resolved_at', null)
  if (!items || !items.length) return []
  const { data: drafts } = await supabase
    .from('schedule_drafts').select('id, status, publish_date, timezone')
    .in('id', items.map(i => i.schedule_draft_id))
  const byId = {}
  ;(drafts || []).forEach(d => { byId[d.id] = d })
  const now = new Date()
  const later = new Date(now.getTime() + 48 * 3600 * 1000)
  const out = []
  for (const it of items) {
    const d = byId[it.schedule_draft_id]
    if (!d || d.status !== 'scheduled' || !d.publish_date) continue
    const when = String(d.publish_date).slice(0, 16)
    if (when < wallClock(now, d.timezone) || when > wallClock(later, d.timezone)) continue
    const c = clientsById[it.client_id]
    out.push({
      clientId: it.client_id,
      clientName: c ? c.name : '',
      mine: !!(c && c.mine),
      cycleId: it.cycle_id,
      filename: it.filename,
      when,
      kind: it.review_status === 'changes_requested' ? 'change' : 'unreviewed'
    })
  }
  return out.sort((a, b) => a.when.localeCompare(b.when))
}

function serialize(client, plan, items, owner, draftReady, mine) {
  return {
    clientId: client.id,
    name: client.name,
    slug: client.slug,
    ownerId: client.account_manager_id || null,
    ownerEmail: owner ? owner.email : null,
    ownerRole: client.service_tier === 'pulse' && client.producer_id ? 'producer' : 'owner',
    mine,
    status: plan.status,
    callTimezone: client.call_timezone || null,
    chip: plan.chip,
    weekLabel: plan.weekLabel,
    weekInCycle: plan.cycle ? plan.cycle.weekInCycle : null,
    quarter: plan.quarter ? {
      number: plan.quarter.quarterNumber,
      weekInQuarter: plan.quarter.weekInQuarter,
      endsOn: iso(plan.quarter.quarterEnd),
      endsLabel: shortDate(plan.quarter.quarterEnd),
    } : null,
    nextDelivery: plan.nextDelivery ? iso(plan.nextDelivery) : null,
    nextDeliveryLabel: plan.nextDelivery ? shortDate(plan.nextDelivery) : null,
    startsOnLabel: plan.startsOn ? shortDate(plan.startsOn) : null,
    items: items.map(i => ({
      kind: i.kind,
      text: i.text,
      done: !!i.done,
      level: i.level || undefined,
      action: i.action || undefined,
      callId: i.callId || undefined,
      renewsOn: i.renewsOn || undefined,
      draftReady: i.kind === 'report' ? draftReady : undefined,
    })),
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://portal.glowingmoonmedia.com')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') return res.status(200).end()

  const user = await requireAuth(req, res)
  if (!user) return

  try {
    const { data: roleRows } = await supabase
      .from('user_roles')
      .select('role, client_id')
      .eq('user_id', user.id)
      .is('client_id', null)
    const isAdmin = (roleRows || []).some(r => r.role === 'admin')
    const isEditor = (roleRows || []).some(r => r.role === 'editor')
    if (!isAdmin && !isEditor) return res.status(403).json({ error: 'Forbidden' })

    if (req.method === 'POST') {
      const body = req.body || {}

      if (body.action === 'preview') {
        if (!isAdmin) return res.status(403).json({ error: 'Forbidden' })
        const c = body.client || {}
        const plan = weekPlan({
          primary_frame: c.primary_frame || 'operations',
          service_tier: c.service_tier || null,
          retainer_start_date: c.retainer_start_date || null,
          delivery_start_date: c.delivery_start_date || null,
        }, todayUTC())
        return res.status(200).json({ text: previewText(plan) })
      }

      if (body.action === 'mark_call') {
        const found = await loadCall(body.callId, res)
        if (!found) return
        if (!['done', 'missed'].includes(body.status)) return res.status(400).json({ error: 'status must be done or missed' })
        const update = { status: body.status }
        if (body.status === 'done' && body.recordingUrl) {
          const url = String(body.recordingUrl).trim()
          if (!/^https:\/\/\S+$/.test(url) || url.length > 2000) return res.status(400).json({ error: 'Recording link must start with https://' })
          update.recording_url = url
        }
        const { error } = await supabase.from('calls').update(update).eq('id', found.call.id)
        if (error) return res.status(500).json({ error: error.message })
        return res.status(200).json({ ok: true })
      }

      if (body.action === 'makeup_draft') {
        const found = await loadCall(body.callId, res)
        if (!found) return
        const { call, client } = found
        if (call.status !== 'missed') return res.status(400).json({ error: 'Only a missed call gets a makeup message' })
        const missed = callDay(call, client.call_timezone)
        const next = await nextCallAfter(call)
        const nextLine = next
          ? ` before your next session on ${dayLong(callDay(next, client.call_timezone))}`
          : ''
        const MAKEUP_BOOKING_URL = linksFor(await producerEmail(supabase, client)).makeup
        const subject = `We missed you on ${dayLong(missed)}. Let's find a makeup time`
        const text =
`Hi ${client.name},

We missed you on our call ${dayLong(missed)}. No problem, these things happen. Let's get a makeup call on the calendar${nextLine}, so your content keeps flowing on schedule.

${MAKEUP_BOOKING_URL
  ? `Pick a time that works for you here: ${MAKEUP_BOOKING_URL}\n\nIf none of those times work, just reply to this email and we'll find one together.`
  : `Just reply to this email with a couple of times that work for you, and we'll lock one in.`}

In the meantime, your posts keep going out on time from the content we already have.

The Glowing Moon Media team`
        return res.status(200).json({ to: client.notification_email || null, subject, body: text })
      }

      if (body.action === 'send_makeup') {
        const found = await loadCall(body.callId, res)
        if (!found) return
        const { call, client } = found
        if (call.status !== 'missed') return res.status(400).json({ error: 'Only a missed call gets a makeup message' })
        if (!client.notification_email) return res.status(400).json({ error: `${client.name} has no notification email on file` })
        const subject = String(body.subject || '').trim().slice(0, 200)
        const text = String(body.body || '').trim().slice(0, 5000)
        if (!subject || !text) return res.status(400).json({ error: 'Subject and message are required' })
        const payload = {
          from: 'Glowing Moon Media <noreply@glowingmoonmedia.com>',
          to: [client.notification_email],
          subject,
          html: clientEmailHtml(text),
          text,
        }
        if (user.email) { payload.replyTo = user.email; payload.cc = [user.email] }
        const sent = await resend.emails.send(payload)
        if (sent && sent.error) return res.status(502).json({ error: 'Email could not be sent' })
        await supabase.from('calls')
          .update({ makeup_sent_at: new Date().toISOString(), makeup_sent_by: user.id })
          .eq('id', call.id)
        return res.status(200).json({ ok: true, to: client.notification_email })
      }

      if (body.action === 'add_makeup') {
        const found = await loadCall(body.callId, res)
        if (!found) return
        const { call, client } = found
        if (call.status !== 'missed') return res.status(400).json({ error: 'Only a missed call gets a makeup call' })
        const when = zonedToUtc(body.when, client.call_timezone)
        if (!when || isNaN(when.getTime())) return res.status(400).json({ error: 'Pick a date and time' })
        if (when.getTime() < Date.now() - 24 * 3600 * 1000) return res.status(400).json({ error: 'That time is in the past' })
        const { error } = await supabase.from('calls').insert({
          client_id: client.id,
          producer_id: call.producer_id || client.producer_id || null,
          kind: call.kind === 'first' ? 'first' : 'recurring',
          scheduled_at: when.toISOString(),
          duration_minutes: call.duration_minutes || 60,
          status: 'scheduled',
          booking_source: 'portal',
          rescheduled_from: call.id,
          created_by: user.id,
        })
        if (error) return res.status(error.code === '23505' ? 409 : 500).json({ error: error.code === '23505' ? 'There is already a call at that time' : error.message })
        return res.status(200).json({ ok: true })
      }

      if (body.action === 'calls_notice_draft' || body.action === 'send_calls_notice') {
        if (!body.clientId || !/^\d{4}-\d{2}-\d{2}$/.test(body.renewsOn || '')) return res.status(400).json({ error: 'clientId and renewsOn required' })
        const { data: client } = await supabase
          .from('clients').select('id, name, notification_email, call_timezone, producer_id, service_tier')
          .eq('id', body.clientId).maybeSingle()
        if (!client) return res.status(404).json({ error: 'Client not found' })

        if (body.action === 'send_calls_notice') {
          if (!client.notification_email) return res.status(400).json({ error: `${client.name} has no notification email on file` })
          const subject = String(body.subject || '').trim().slice(0, 200)
          const text = String(body.body || '').trim().slice(0, 5000)
          if (!subject || !text) return res.status(400).json({ error: 'Subject and message are required' })
          const { data: already } = await supabase.from('client_notices').select('id')
            .eq('client_id', client.id).eq('kind', 'calls_month').eq('period_start', body.renewsOn).maybeSingle()
          if (already) return res.status(409).json({ error: 'This month\'s calls email was already sent' })
          const payload = {
            from: 'Glowing Moon Media <noreply@glowingmoonmedia.com>',
            to: [client.notification_email],
            subject,
            html: clientEmailHtml(text),
            text,
          }
          if (user.email) { payload.replyTo = user.email; payload.cc = [user.email] }
          const sent = await resend.emails.send(payload)
          if (sent && sent.error) return res.status(502).json({ error: 'Email could not be sent' })
          await supabase.from('client_notices').insert({ client_id: client.id, kind: 'calls_month', period_start: body.renewsOn, sent_by: user.id })
          return res.status(200).json({ ok: true, to: client.notification_email })
        }

        const renews = new Date(body.renewsOn + 'T00:00:00Z')
        const until = addMonthsUtc(renews, 1)
        const { data: calls } = await supabase
          .from('calls').select('scheduled_at, producer_id')
          .eq('client_id', client.id).eq('status', 'scheduled')
          .gte('scheduled_at', renews.toISOString()).lt('scheduled_at', until.toISOString())
          .order('scheduled_at')
        const { data: roles } = await supabase.from('user_roles').select('user_id, email').is('client_id', null)
        const producerId = (calls && calls[0] && calls[0].producer_id) || client.producer_id
        const producer = nameFromEmail(((roles || []).find(r => r.user_id === producerId) || {}).email)
        const month = renews.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })
        const renewsLabel = renews.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
        const list = (calls || []).map(c => '- ' + callWhen(c.scheduled_at, client.call_timezone)).join('\n')
        const subject = `Your Pulse calls for ${month}`
        const text =
`Hi ${client.name},

${list
  ? `Here are your recording calls for the month ahead:\n\n${list}`
  : `We don't have your calls for the month ahead on the calendar yet. We'll send your times shortly.`}

${producer ? `Your producer is ${producer}. ` : ''}Each call runs about an hour, and the content from it starts going out about a week later.

Your plan renews on ${renewsLabel}.

Need to move a call? Use the reschedule link in your calendar invite, or just reply to this email and we'll sort it out.

See you soon,
The Glowing Moon Media team`
        return res.status(200).json({ to: client.notification_email || null, subject, body: text, callCount: (calls || []).length })
      }

      if (body.action === 'dismiss_calcom') {
        if (!body.id) return res.status(400).json({ error: 'id required' })
        const { error } = await supabase.from('calcom_webhook_events')
          .update({ dismissed_at: new Date().toISOString(), dismissed_by: user.id }).eq('id', body.id)
        if (error) return res.status(500).json({ error: error.message })
        return res.status(200).json({ ok: true })
      }

      if (body.action === 'mark_call_booked') {
        if (!body.clientId) return res.status(400).json({ error: 'clientId required' })
        const { data: client } = await supabase
          .from('clients').select('id').eq('id', body.clientId).maybeSingle()
        if (!client) return res.status(404).json({ error: 'Client not found' })
        const { error } = await supabase
          .from('clients').update({ quarterly_call_booked_at: new Date().toISOString() }).eq('id', client.id)
        if (error) return res.status(500).json({ error: error.message })
        return res.status(200).json({ ok: true })
      }

      return res.status(400).json({ error: 'Unknown action' })
    }

    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

    const today = todayUTC()
    const [week, team, draftsRes] = await Promise.all([
      buildWeek(supabase, today),
      loadTeam(supabase),
      supabase.from('client_report_drafts').select('client_id').eq('status', 'pending'),
    ])
    const draftClients = new Set((draftsRes.data || []).map(d => d.client_id))
    const isMine = c => responsibleId(c) === user.id
    const ownerOf = c => team.find(m => m.user_id === responsibleId(c)) || null

    const rows = []
    for (const r of week.rows) {
      rows.push(serialize(r.client, r.plan, r.items, ownerOf(r.client), draftClients.has(r.client.id), isMine(r.client)))
    }
    for (const o of week.onboarding) {
      rows.push(serialize(o.client, o.plan, [], ownerOf(o.client), false, isMine(o.client)))
    }

    // New Pulse clients still onboarding: a checklist and red flags per
    // client, built from the welcome wizard's progress. This Week only.
    const pulseOnboarding = []
    try {
      const ids = week.onboarding
        .filter(o => o.client.service_tier === 'pulse' && o.plan.status === 'onboarding')
        .map(o => o.client.id)
      if (ids.length) {
        const [{ data: cl }, { data: intakes }, { data: calls }] = await Promise.all([
          supabase.from('clients').select('id, name, created_at, paid_at, metricool_connect_url, service_tier').in('id', ids),
          supabase.from('client_intake').select('*').in('client_id', ids),
          supabase.from('calls').select('client_id, status, scheduled_at').in('client_id', ids).in('status', ['scheduled', 'done']),
        ])
        const { PLATFORMS, PLATFORM_LIMIT } = require('./_intake')
        const label = k => (PLATFORMS.find(p => p.key === k) || {}).label || k
        const hoursSince = t => t ? (Date.now() - new Date(t).getTime()) / 3600000 : 0
        for (const c of cl || []) {
          const row = (intakes || []).find(x => x.client_id === c.id) || null
          const cc = (calls || []).filter(x => x.client_id === c.id)
          const limit = PLATFORM_LIMIT[c.service_tier] || 2
          const picked = (row && row.platforms) || []
          const done = (row && row.platforms_done) || []
          const answered = row ? Object.values(row.answers || {}).filter(v => String(v || '').trim()).length : 0
          const steps = [
            { label: 'Payment received', done: !!c.paid_at },
            { label: row && row.submitted_at ? 'Questionnaire submitted' : `Questionnaire (${answered} answered)`, done: !!(row && row.submitted_at) },
            { label: row && row.booking_skipped_at && !cc.length ? 'Calls booked (client chose to book later)' : 'Calls booked', done: cc.length > 0 },
            { label: 'First call done', done: cc.some(x => x.status === 'done') },
            { label: picked.length === limit ? `Platforms connected (${done.length} of ${limit}: ${picked.map(label).join(', ')})` : `Platforms chosen (${picked.length} of ${limit})`, done: picked.length === limit && done.length === picked.length },
          ]
          const flags = []
          const startRef = c.paid_at || c.created_at
          if (!(row && row.submitted_at) && hoursSince(startRef) > 24) flags.push('Questionnaire not done after 24 hours')
          if (row && row.submitted_at && !cc.length && hoursSince(row.submitted_at) > 24) flags.push('No calls booked 24 hours after the questionnaire')
          for (const [k, t] of Object.entries((row && row.stuck) || {})) {
            if (!done.includes(k)) flags.push(`Stuck connecting ${label(k)} (${new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`)
          }
          if (picked.length === limit && done.length < picked.length && row && row.submitted_at && hoursSince(row.submitted_at) > 48) flags.push('Platforms not connected after 48 hours')
          if (row && row.submitted_at && !c.metricool_connect_url) flags.push('Metricool connect link not set (Admin, Edit, Onboarding)')
          const ready = steps.every(s => s.done)
          pulseOnboarding.push({ clientId: c.id, name: c.name, steps, flags, ready, wizardDone: !!(row && row.wizard_done_at) })
        }
      }
    } catch (e) { console.error('pulseOnboarding error:', e) }

    const clientsById = {}
    for (const r of week.rows) clientsById[r.client.id] = { name: r.client.name, mine: isMine(r.client) }
    for (const o of week.onboarding) clientsById[o.client.id] = { name: o.client.name, mine: isMine(o.client) }
    let flags = []
    try { flags = await postFlags(clientsById) } catch (e) { console.error('postFlags error:', e) }

    // A new quarter with no content bank yet. This Week only, no email.
    const bankPrompts = []
    try {
      const ids = week.rows.map(r => r.client.id)
      if (ids.length) {
        const { data: full } = await supabase.from('clients').select('*').in('id', ids)
        for (const c of full || []) {
          const b = await ensureBanks(supabase, c, today)
          if (b.needsBank) bankPrompts.push({ clientId: c.id, clientName: c.name, mine: isMine(c), quarter: b.quarter.number, hasBank: !!c.schedule_bank_folder_path })
        }
      }
    } catch (e) { console.error('bankPrompts error:', e) }

    // Cal.com bookings the portal could not use (no matching client, or a
    // clash with a call already recorded). Last 14 days, until dismissed.
    const calcomIssues = []
    try {
      const { data: ev } = await supabase
        .from('calcom_webhook_events')
        .select('id, received_at, result, payload')
        .is('dismissed_at', null)
        .gte('received_at', iso(addDays(today, -14)))
        .or('result.like.unmatched*,result.like.clash*,result.like.error*')
        .order('received_at', { ascending: false })
        .limit(30)
      for (const e of ev || []) {
        const p = (e.payload && e.payload.payload) || {}
        const emails = (p.attendees || []).map(a => a && a.email).filter(Boolean)
        calcomIssues.push({
          id: e.id,
          start: p.startTime || null,
          emails,
          kind: e.result.startsWith('unmatched') ? 'unmatched' : e.result.startsWith('clash') ? 'clash' : 'error',
          detail: e.result,
        })
      }
    } catch (e) { console.error('calcomIssues error:', e) }

    const monday = mondayOnOrBefore(today)
    return res.status(200).json({
      pulseOnboarding,
      postFlags: flags,
      calcomIssues,
      bankPrompts,
      weekOf: iso(monday),
      weekOfLabel: shortDate(monday) + ' to ' + shortDate(addDays(monday, 6)),
      role: isAdmin ? 'admin' : 'editor',
      rows,
    })
  } catch (err) {
    console.error('week-plan error:', err)
    return res.status(500).json({ error: err.message })
  }
}
