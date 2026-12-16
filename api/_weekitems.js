// api/_weekitems.js
//
// What is due this week, per client, in the exact words the Monday email and
// the This Week page both use. Built from weekPlan (see _cadence.js), so
// neither of them works out the week on its own.
//
// A review counts as sent the moment a review cycle is created for that
// client during the week. Nothing needs ticking off.
//
// Pulse clients: their calls and their bank cover are loaded here and handed
// to weekPlan. A Pulse delivery counts as sent once a bank delivery goes out
// on or after the call day and before the next call.

const { iso, addDays, weekPlan, PULSE_POSTS_PER_WEEK } = require('./_cadence')

const MEDIA = /\.(jpe?g|png|gif|webp|heic|mp4|mov|m4v|webm|avi)$/i

async function dropboxToken() {
  const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: process.env.DROPBOX_REFRESH_TOKEN,
      client_id: process.env.DROPBOX_APP_KEY,
      client_secret: process.env.DROPBOX_APP_SECRET,
    }),
  })
  const data = await response.json()
  if (!response.ok) throw new Error('Dropbox token refresh failed')
  return data.access_token
}

// Every media file in a bank folder, including per-call subfolders.
async function listBankFiles(token, path) {
  const files = []
  let res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, recursive: true, limit: 2000 }),
  })
  let data = await res.json()
  if (!res.ok) throw new Error('Dropbox list failed')
  for (;;) {
    for (const e of data.entries || []) {
      if (e['.tag'] === 'file' && MEDIA.test(e.name)) files.push(e.path_lower)
    }
    if (!data.has_more) break
    res = await fetch('https://api.dropboxapi.com/2/files/list_folder/continue', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursor: data.cursor }),
    })
    data = await res.json()
    if (!res.ok) throw new Error('Dropbox list failed')
  }
  return files
}

// Weeks of posting the bank can carry: files never posted plus posts already
// scheduled ahead, at the Pulse floor of 4 posts a week. Null if unknown.
async function coverWeeksFor(supabase, client, tokenRef) {
  if (!client.schedule_bank_folder_path) return null
  try {
    if (!tokenRef.token) tokenRef.token = await dropboxToken()
    const files = await listBankFiles(tokenRef.token, client.schedule_bank_folder_path)
    const { data: drafts } = await supabase
      .from('schedule_drafts')
      .select('dropbox_path, status, active')
      .eq('client_id', client.id)
      .in('status', ['scheduled', 'published'])
    const used = new Set((drafts || []).map(d => String(d.dropbox_path || '').toLowerCase()))
    const unused = files.filter(f => !used.has(f)).length
    const ahead = (drafts || []).filter(d => d.status === 'scheduled' && d.active !== false).length
    return Math.floor((unused + ahead) / PULSE_POSTS_PER_WEEK)
  } catch (e) {
    console.error('cover error for ' + client.name + ':', e.message)
    return null
  }
}

async function buildWeek(supabase, today) {
  const { data: clients, error } = await supabase
    .from('clients')
    .select('id, name, slug, active, primary_frame, service_tier, retainer_start_date, delivery_start_date, quarterly_call_booked_at, account_manager_id, producer_id, call_timezone, edit_window_days, review_window_days, billing_day, schedule_bank_folder_path')
    .order('name')
  if (error) throw new Error(error.message)

  // Calls for Pulse clients: five weeks back to six weeks ahead.
  const pulseIds = (clients || []).filter(c => c.active !== false && c.service_tier === 'pulse').map(c => c.id)
  const callsByClient = {}
  if (pulseIds.length) {
    const { data: calls } = await supabase
      .from('calls')
      .select('id, client_id, producer_id, kind, scheduled_at, duration_minutes, status, recording_url, rescheduled_from, makeup_sent_at')
      .in('client_id', pulseIds)
      .gte('scheduled_at', iso(addDays(today, -35)))
      .lte('scheduled_at', iso(addDays(today, 42)))
    for (const c of calls || []) (callsByClient[c.client_id] = callsByClient[c.client_id] || []).push(c)
  }
  const noticesByClient = {}
  if (pulseIds.length) {
    const { data: notices } = await supabase
      .from('client_notices')
      .select('client_id, kind, period_start')
      .in('client_id', pulseIds)
      .gte('period_start', iso(addDays(today, -40)))
    for (const n of notices || []) (noticesByClient[n.client_id] = noticesByClient[n.client_id] || []).push(n)
  }

  const tokenRef = {}
  const rows = []
  const onboarding = []
  for (const client of clients || []) {
    if (client.active === false) continue
    const isPulse = client.service_tier === 'pulse'
    const opts = {}
    if (isPulse && client.delivery_start_date) {
      opts.calls = callsByClient[client.id] || []
      opts.noticesSent = noticesByClient[client.id] || []
      opts.coverWeeks = await coverWeeksFor(supabase, client, tokenRef)
    }
    const plan = weekPlan(client, today, opts)
    if (plan.status !== 'active') {
      onboarding.push({ client, plan })
      continue
    }
    const cad = plan.cycle
    const items = []
    for (const it of plan.items) {
      if (it.kind === 'delivery' && isPulse) {
        const { count } = await supabase
          .from('review_cycles')
          .select('id', { count: 'exact', head: true })
          .eq('client_id', client.id).eq('source', 'bank')
          .gte('sent_at', iso(it.since))
          .lt('sent_at', iso(it.until))
        items.push({ kind: 'review', done: (count || 0) > 0, text: it.text, callId: it.callId })
      } else if (it.kind === 'delivery') {
        const { count } = await supabase
          .from('review_cycles')
          .select('id', { count: 'exact', head: true })
          .eq('client_id', client.id)
          .gte('sent_at', iso(cad.weekStart))
          .lt('sent_at', iso(addDays(cad.weekEnd, 1)))
        items.push({ kind: 'review', done: (count || 0) > 0, text: it.text })
      } else if (it.kind === 'note') {
        items.push({ kind: 'report', text: 'Two-week note goes out (draft arrives by email)' })
      } else if (it.kind === 'report') {
        const isOps = plan.template === 'operational'
        items.push({ kind: 'report', text: isOps ? 'Monthly recap goes out (write your summary first)' : 'Monthly report goes out (draft arrives by email)' })
      } else if (it.kind === 'pulse' || it.kind === 'flag') {
        items.push({ kind: it.kind, level: it.level, action: it.action, callId: it.callId, renewsOn: it.renewsOn, text: it.text })
      } else {
        items.push({ kind: 'call', text: it.text })
      }
    }
    rows.push({ client, plan, cad, items })
  }
  return { rows, onboarding }
}

module.exports = { buildWeek }
