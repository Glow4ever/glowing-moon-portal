// api/onboarding.js
//
// The welcome wizard for new Pulse clients (Session 6c).
//
//   GET  ?clientId=...   questions, answers and every step's status.
//                        Clients get their own client only; the team can
//                        pass any clientId.
//
// Client actions (POST):
//   {action:'save', answers}       save answers as they type
//   {action:'submit', answers}     submit the questionnaire (all answered);
//                                  answers are then locked
//   {action:'skip_booking'}        "I'll book later"
//   {action:'platforms', platforms}  pick the plan's platforms (exactly the
//                                  plan's number, from the allowed list)
//   {action:'platform_done', platform, done}  tick a platform as connected
//   {action:'stuck', platform}     email the producer that the client is
//                                  stuck connecting a platform
//   {action:'finish'}              finish the wizard; the client then gets
//                                  the normal portal
//
// Clients have read-only access to client_intake in the database; every
// write goes through here, so a client can only write their own row.

const { createClient } = require('@supabase/supabase-js')
const { Resend } = require('resend')
const { requireAuth } = require('./_auth')
const { loadTeam, routingFor, responsibleId } = require('./_team')
const { QUESTIONS, PLATFORMS, PLATFORM_LIMIT, MAX_ANSWER, linksFor, producerEmail } = require('./_intake')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const resend = new Resend(process.env.RESEND_API_KEY)
const PLATFORM_KEYS = PLATFORMS.map(p => p.key)
const STUCK_COOLDOWN_MIN = 30

async function whoIs(userId) {
  const { data } = await supabase.from('user_roles').select('role, client_id').eq('user_id', userId)
  const rows = data || []
  const team = rows.find(r => !r.client_id && ['admin', 'editor'].includes(r.role))
  if (team) return { team: true }
  const member = rows.find(r => r.client_id && ['member', 'viewer'].includes(r.role))
  if (member) return { team: false, clientId: member.client_id, role: member.role }
  return null
}

function cleanAnswers(input) {
  const out = {}
  for (const q of QUESTIONS) {
    const v = input && typeof input[q.key] === 'string' ? input[q.key] : ''
    out[q.key] = v.slice(0, MAX_ANSWER)
  }
  return out
}

function esc(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function bookingUrlFor(base, user, clientName) {
  const u = new URL(base)
  if (user.email) u.searchParams.set('email', user.email)
  if (clientName) u.searchParams.set('name', clientName)
  return u.toString()
}

// Everything the wizard and the onboarding board need about one client.
async function statusFor(client, row) {
  const { data: calls } = await supabase
    .from('calls').select('scheduled_at, status')
    .eq('client_id', client.id).in('status', ['scheduled', 'done'])
    .order('scheduled_at')
  const now = Date.now()
  const upcoming = (calls || []).filter(c => c.status === 'scheduled' && new Date(c.scheduled_at).getTime() > now)
  return {
    answers: (row && row.answers) || {},
    startedAt: (row && row.started_at) || null,
    submittedAt: (row && row.submitted_at) || null,
    pickedPlatforms: (row && row.platforms) || [],
    platformsDone: (row && row.platforms_done) || [],
    stuck: (row && row.stuck) || {},
    bookingSkippedAt: (row && row.booking_skipped_at) || null,
    wizardDoneAt: (row && row.wizard_done_at) || null,
    callBooked: (calls || []).length > 0,
    callDone: (calls || []).some(c => c.status === 'done'),
    nextCallAt: upcoming.length ? upcoming[0].scheduled_at : null,
    metricoolConnectUrl: client.metricool_connect_url || null,
  }
}

module.exports = async (req, res) => {
  const user = await requireAuth(req, res)
  if (!user) return
  const who = await whoIs(user.id)
  if (!who) return res.status(403).json({ error: 'Forbidden' })

  const clientId = who.team ? (req.query.clientId || (req.body && req.body.clientId)) : who.clientId
  if (!clientId) return res.status(400).json({ error: 'clientId required' })

  const { data: client } = await supabase
    .from('clients').select('id, name, service_tier, metricool_connect_url, producer_id, account_manager_id, footage_upload_url')
    .eq('id', clientId).maybeSingle()
  if (!client) return res.status(404).json({ error: 'Client not found' })

  const { data: row } = await supabase.from('client_intake').select('*').eq('client_id', clientId).maybeSingle()

  if (req.method === 'GET') {
    const pulseUrl = linksFor(await producerEmail(supabase, client)).pulse
    return res.status(200).json({
      clientName: client.name,
      questions: QUESTIONS,
      platforms: PLATFORMS,
      platformLimit: PLATFORM_LIMIT[client.service_tier] || 2,
      bookingUrl: who.team ? pulseUrl : bookingUrlFor(pulseUrl, user, client.name),
      hasFootageLink: !!client.footage_upload_url,
      ...(await statusFor(client, row)),
    })
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (who.team) return res.status(403).json({ error: 'Only the client fills in the welcome steps' })
  if (who.role === 'viewer') return res.status(403).json({ error: 'View-only logins cannot edit' })

  const body = req.body || {}
  const now = new Date().toISOString()
  const action = body.action

  // ---------- questionnaire ----------
  if (action === 'save' || action === 'submit') {
    if (row && row.submitted_at) return res.status(409).json({ error: 'Already submitted' })
    const answers = cleanAnswers(body.answers)
    const update = { client_id: clientId, answers, updated_at: now, updated_by: user.id }
    if (action === 'submit') {
      const missing = QUESTIONS.filter(q => !answers[q.key].trim())
      if (missing.length) return res.status(400).json({ error: 'Please answer every question', missing: missing.map(q => q.key) })
      update.submitted_at = now
    }
    const { error } = await supabase.from('client_intake').upsert(update, { onConflict: 'client_id' })
    if (error) return res.status(500).json({ error: error.message })
    return res.status(200).json({ ok: true, submittedAt: update.submitted_at || null })
  }

  // Every later step needs the questionnaire submitted first.
  if (!row || !row.submitted_at) return res.status(409).json({ error: 'Please finish the questionnaire first' })
  const save = async (fields) => {
    const { error } = await supabase.from('client_intake')
      .update({ ...fields, updated_at: now, updated_by: user.id }).eq('client_id', clientId)
    if (error) { res.status(500).json({ error: error.message }); return false }
    return true
  }

  if (action === 'skip_booking') {
    if (!(await save({ booking_skipped_at: now }))) return
    return res.status(200).json({ ok: true })
  }

  if (action === 'platforms') {
    const limit = PLATFORM_LIMIT[client.service_tier] || 2
    const picked = [...new Set((Array.isArray(body.platforms) ? body.platforms : []).filter(p => PLATFORM_KEYS.includes(p)))]
    if (picked.length !== limit) return res.status(400).json({ error: `Please pick ${limit} platforms` })
    const done = (row.platforms_done || []).filter(p => picked.includes(p))
    if (!(await save({ platforms: picked, platforms_done: done }))) return
    return res.status(200).json({ ok: true })
  }

  if (action === 'platform_done') {
    const p = body.platform
    if (!(row.platforms || []).includes(p)) return res.status(400).json({ error: 'Not one of your platforms' })
    const set = new Set(row.platforms_done || [])
    if (body.done) set.add(p); else set.delete(p)
    if (!(await save({ platforms_done: [...set] }))) return
    return res.status(200).json({ ok: true })
  }

  if (action === 'stuck') {
    const p = body.platform
    if (!(row.platforms || []).includes(p)) return res.status(400).json({ error: 'Not one of your platforms' })
    const last = (row.stuck || {})[p]
    if (last && Date.now() - new Date(last).getTime() < STUCK_COOLDOWN_MIN * 60000) {
      return res.status(200).json({ ok: true, alreadySent: true })
    }
    const label = (PLATFORMS.find(x => x.key === p) || {}).label || p
    const team = await loadTeam(supabase)
    const routing = routingFor(team, responsibleId(client))
    const text = `${client.name} is stuck connecting ${label} during onboarding. Reach out to help.\n\nClient email: ${user.email || 'unknown'}`
    const sent = await resend.emails.send({
      from: 'Glowing Moon Media Portal <noreply@glowingmoonmedia.com>',
      to: routing.to,
      cc: routing.cc.length ? routing.cc : undefined,
      replyTo: user.email || undefined,
      subject: `${client.name} is stuck connecting ${label}`,
      text,
      html: `<div style="font-family:Helvetica,Arial,sans-serif;font-size:15px;color:#222;line-height:1.6;"><p><strong>${esc(client.name)}</strong> is stuck connecting <strong>${esc(label)}</strong> during onboarding. Reach out to help.</p><p>Client email: ${esc(user.email || 'unknown')}</p><p style="color:#888;font-size:13px;">Reply to this email to write to the client directly.</p></div>`,
    })
    if (sent && sent.error) return res.status(502).json({ error: 'Could not send. Please email your producer directly.' })
    if (!(await save({ stuck: { ...(row.stuck || {}), [p]: now } }))) return
    return res.status(200).json({ ok: true })
  }

  if (action === 'finish') {
    if (!(await save({ wizard_done_at: now }))) return
    return res.status(200).json({ ok: true })
  }

  return res.status(400).json({ error: 'Unknown action' })
}
