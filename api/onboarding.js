// api/onboarding.js
//
// The onboarding questionnaire for new clients (Session 6c).
//
//   GET  ?clientId=...   the questions, the client's answers and status.
//                        Clients get their own client only; the team can
//                        pass any clientId.
//   POST {action:'save', answers}     a client saves answers as they type.
//   POST {action:'submit', answers}   a client submits; every question must
//                                     have an answer. After this the
//                                     answers are locked for the client.
//
// Clients have read-only access to client_intake in the database; every
// write goes through here, so a client can only ever write their own row and
// only before submitting.

const { createClient } = require('@supabase/supabase-js')
const { requireAuth } = require('./_auth')
const { QUESTIONS, PLATFORMS, PLATFORM_LIMIT, MAX_ANSWER } = require('./_intake')

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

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

module.exports = async (req, res) => {
  const user = await requireAuth(req, res)
  if (!user) return
  const who = await whoIs(user.id)
  if (!who) return res.status(403).json({ error: 'Forbidden' })

  const clientId = who.team ? (req.query.clientId || (req.body && req.body.clientId)) : who.clientId
  if (!clientId) return res.status(400).json({ error: 'clientId required' })

  const { data: client } = await supabase
    .from('clients').select('id, name, service_tier, metricool_connect_url')
    .eq('id', clientId).maybeSingle()
  if (!client) return res.status(404).json({ error: 'Client not found' })

  const { data: row } = await supabase.from('client_intake').select('*').eq('client_id', clientId).maybeSingle()

  if (req.method === 'GET') {
    return res.status(200).json({
      clientName: client.name,
      questions: QUESTIONS,
      platforms: PLATFORMS,
      platformLimit: PLATFORM_LIMIT[client.service_tier] || 2,
      answers: (row && row.answers) || {},
      pickedPlatforms: (row && row.platforms) || [],
      platformsDone: (row && row.platforms_done) || [],
      submittedAt: (row && row.submitted_at) || null,
      startedAt: (row && row.started_at) || null,
    })
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (who.team) return res.status(403).json({ error: 'Only the client fills in the questionnaire' })
  if (who.role === 'viewer') return res.status(403).json({ error: 'View-only logins cannot edit' })
  if (row && row.submitted_at) return res.status(409).json({ error: 'Already submitted' })

  const body = req.body || {}
  const answers = cleanAnswers(body.answers)
  const now = new Date().toISOString()

  if (body.action === 'save' || body.action === 'submit') {
    const update = { client_id: clientId, answers, updated_at: now, updated_by: user.id }
    if (body.action === 'submit') {
      const missing = QUESTIONS.filter(q => !answers[q.key].trim())
      if (missing.length) return res.status(400).json({ error: 'Please answer every question', missing: missing.map(q => q.key) })
      update.submitted_at = now
    }
    const { error } = await supabase.from('client_intake').upsert(update, { onConflict: 'client_id' })
    if (error) return res.status(500).json({ error: error.message })
    return res.status(200).json({ ok: true, submittedAt: update.submitted_at || null })
  }

  return res.status(400).json({ error: 'Unknown action' })
}
