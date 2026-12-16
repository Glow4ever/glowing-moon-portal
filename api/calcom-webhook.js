// api/calcom-webhook.js
//
// Receives Cal.com webhook messages and keeps the portal's `calls` table in
// step with Cal.com, which holds the real bookings and sends the reminders.
//
//   BOOKING_CREATED      adds the call (one row per booking uid)
//   BOOKING_RESCHEDULED  marks the old booking 'rescheduled', adds the new one
//   BOOKING_CANCELLED    marks the booking 'cancelled'
//
// Makeup calls: a booking from the "Pulse makeup" event type (slug
// pulse-makeup) is linked to the client's most recent missed call that has
// no makeup yet (missed in the last 21 days), through rescheduled_from. The
// Pulse clock then treats it as a makeup: no extra delivery, footage refills
// the bank, and the makeup flags clear.
//
// Security: every message must carry a valid x-cal-signature-256 header, an
// HMAC-SHA256 of the raw body made with CALCOM_WEBHOOK_SECRET (set the same
// secret in Cal.com and in Vercel). Anything else is rejected and nothing is
// written. Every accepted message is logged in calcom_webhook_events with
// what the portal did, so unmatched bookings can be found and fixed.
//
// Matching: the client is found from an attendee email (the client's
// notification email or one of the client's portal logins). The call's
// producer is the organizer, matched to a team login by email; a Pulse
// client with no producer yet gets that person as their producer.

const crypto = require('crypto')
const { createClient } = require('@supabase/supabase-js')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const MAX_BODY = 512 * 1024

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', c => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function validSignature(raw, header, secret) {
  if (!secret || !header || header === 'no-secret-provided') return false
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex')
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(String(header).trim().toLowerCase(), 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

const lower = e => String(e || '').trim().toLowerCase()

async function findClient(attendees) {
  const emails = (attendees || []).map(a => lower(a && a.email)).filter(Boolean)
  if (!emails.length) return null
  const { data: byNotify } = await supabase
    .from('clients').select('id, name, producer_id, service_tier, notification_email, active')
  const direct = (byNotify || []).find(c => c.active !== false && emails.includes(lower(c.notification_email)))
  if (direct) return direct
  const { data: logins } = await supabase
    .from('user_roles').select('email, client_id').not('client_id', 'is', null)
  const login = (logins || []).find(r => emails.includes(lower(r.email)))
  if (!login) return null
  return (byNotify || []).find(c => c.id === login.client_id) || null
}

async function findTeamUser(email) {
  if (!email) return null
  const { data } = await supabase
    .from('user_roles').select('user_id, email, role').is('client_id', null)
    .in('role', ['admin', 'editor'])
  const hit = (data || []).find(r => lower(r.email) === lower(email))
  return hit ? hit.user_id : null
}

function minutesBetween(start, end) {
  const m = Math.round((new Date(end) - new Date(start)) / 60000)
  return Number.isFinite(m) && m >= 5 && m <= 240 ? m : 60
}

async function log(entry) {
  await supabase.from('calcom_webhook_events').insert(entry)
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  let raw
  try { raw = await readRaw(req) } catch { return res.status(413).json({ error: 'Too large' }) }

  if (!validSignature(raw, req.headers['x-cal-signature-256'], process.env.CALCOM_WEBHOOK_SECRET)) {
    return res.status(401).json({ error: 'Invalid signature' })
  }

  let msg
  try { msg = JSON.parse(raw.toString('utf8')) } catch { return res.status(400).json({ error: 'Bad JSON' }) }

  const trigger = msg.triggerEvent || null
  const p = msg.payload || {}
  const uid = p.uid || null
  const entry = { trigger_event: trigger, booking_uid: uid, payload: msg, result: null }

  try {
    if (trigger === 'PING' || !uid) {
      entry.result = trigger === 'PING' ? 'ping ok' : 'ignored: no booking uid'
      await log(entry)
      return res.status(200).json({ ok: true })
    }

    if (trigger === 'BOOKING_CANCELLED') {
      const { data: rows } = await supabase
        .from('calls').update({ status: 'cancelled' }).eq('booking_ref', uid).select('id, client_id')
      entry.result = rows && rows.length ? 'cancelled' : 'cancel: no matching call'
      if (rows && rows[0]) { entry.call_id = rows[0].id; entry.client_id = rows[0].client_id }
      await log(entry)
      return res.status(200).json({ ok: true })
    }

    if (trigger !== 'BOOKING_CREATED' && trigger !== 'BOOKING_RESCHEDULED') {
      entry.result = 'ignored: ' + trigger
      await log(entry)
      return res.status(200).json({ ok: true })
    }

    // Already have this booking (Cal.com retries): nothing to add.
    const { data: existing } = await supabase.from('calls').select('id, client_id').eq('booking_ref', uid).maybeSingle()
    if (existing) {
      entry.result = 'duplicate: already recorded'
      entry.call_id = existing.id
      entry.client_id = existing.client_id
      await log(entry)
      return res.status(200).json({ ok: true })
    }

    let old = null
    if (trigger === 'BOOKING_RESCHEDULED' && p.rescheduleUid) {
      const { data } = await supabase.from('calls').select('*').eq('booking_ref', p.rescheduleUid).maybeSingle()
      old = data || null
    }

    const client = old
      ? (await supabase.from('clients').select('id, name, producer_id, service_tier').eq('id', old.client_id).maybeSingle()).data
      : await findClient(p.attendees)
    if (!client) {
      entry.result = 'unmatched: no client with that attendee email'
      await log(entry)
      return res.status(200).json({ ok: true })
    }

    const producerId = (await findTeamUser(p.organizer && p.organizer.email)) || (old && old.producer_id) || client.producer_id || null
    const joinUrl = (p.metadata && p.metadata.videoCallUrl) || (/^https:\/\//.test(p.location || '') ? p.location : null)

    if (old) {
      await supabase.from('calls').update({ status: 'rescheduled' }).eq('id', old.id)
    }

    // A first booking counts as the client's first call if they have none yet.
    let kind = old ? old.kind : 'recurring'
    if (!old) {
      const { count } = await supabase.from('calls').select('id', { count: 'exact', head: true })
        .eq('client_id', client.id).in('status', ['scheduled', 'done', 'missed'])
      if (!count) kind = 'first'
    }

    const row = {
      client_id: client.id,
      producer_id: producerId,
      kind,
      scheduled_at: new Date(p.startTime).toISOString(),
      duration_minutes: minutesBetween(p.startTime, p.endTime),
      status: 'scheduled',
      join_url: joinUrl,
      booking_source: 'calcom',
      booking_ref: uid,
    }
    // Keep makeup links: a makeup call that gets moved is still a makeup.
    if (old && old.rescheduled_from) row.rescheduled_from = old.rescheduled_from

    // A new booking from the makeup event type: link it to the missed call.
    let makeupNote = ''
    const isMakeup = /makeup/i.test(String(p.type || '')) || /makeup/i.test(String(p.eventTitle || p.title || ''))
    if (!old && isMakeup) {
      const since = new Date(Date.now() - 21 * 24 * 3600 * 1000).toISOString()
      const { data: missed } = await supabase.from('calls').select('id, kind')
        .eq('client_id', client.id).eq('status', 'missed').gte('scheduled_at', since)
        .order('scheduled_at', { ascending: false })
      let target = null
      for (const m of missed || []) {
        const { count } = await supabase.from('calls').select('id', { count: 'exact', head: true })
          .eq('rescheduled_from', m.id).in('status', ['scheduled', 'done'])
        if (!count) { target = m; break }
      }
      if (target) {
        row.rescheduled_from = target.id
        row.kind = target.kind === 'first' ? 'first' : 'recurring'
        makeupNote = ' (makeup)'
      } else {
        makeupNote = ' (makeup, but no missed call to link it to)'
      }
    }

    const { data: inserted, error } = await supabase.from('calls').insert(row).select('id').single()
    if (error) {
      entry.result = error.code === '23505'
        ? 'clash: this client already has a call at that time'
        : 'error: ' + error.message
      entry.client_id = client.id
      await log(entry)
      return res.status(200).json({ ok: false })
    }

    // Fill in the producer on a Pulse client the first time Cal.com assigns
    // one. Other clients are left alone: producers only matter for Pulse.
    if (client.service_tier === 'pulse' && !client.producer_id && producerId) {
      await supabase.from('clients').update({ producer_id: producerId }).eq('id', client.id)
    }

    entry.result = (old ? 'rescheduled' : 'created') + makeupNote
    entry.client_id = client.id
    entry.call_id = inserted.id
    await log(entry)
    return res.status(200).json({ ok: true })
  } catch (err) {
    console.error('calcom-webhook error:', err.message)
    entry.result = 'error: ' + err.message
    try { await log(entry) } catch {}
    return res.status(200).json({ ok: false })
  }
}
