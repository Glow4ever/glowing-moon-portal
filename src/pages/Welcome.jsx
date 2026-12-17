// src/pages/Welcome.jsx
//
// First-login wizard for new Pulse clients (Session 6c):
//   questionnaire (one question per screen, saved as they type)
//   -> book the first call (the recurring Pulse series in Cal.com)
//   -> pick their platforms -> connect each one (with a "Stuck?" button)
//   -> a short tour, then the normal portal.
// Every step's state lives on the server (api/onboarding.js), so the client
// can leave and come back to the step they were on.

import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../lib/apiFetch'
import { useClient } from '../lib/ClientContext'

const GOLD = '#D3C9A7'
const page = { position: 'fixed', inset: 0, background: '#080807', zIndex: 50, overflowY: 'auto', display: 'flex', justifyContent: 'center', padding: '48px 20px' }
const card = { width: '100%', maxWidth: '640px', alignSelf: 'flex-start' }
const brand = { fontSize: '12px', letterSpacing: '0.24em', textTransform: 'uppercase', color: GOLD, fontWeight: 600, marginBottom: '28px' }
const h1 = { fontFamily: 'Cormorant Garamond, serif', fontSize: '32px', color: '#F4EEE2', fontWeight: 500, margin: '0 0 14px', lineHeight: 1.2 }
const body = { fontSize: '15px', color: '#b8b4aa', lineHeight: 1.6, margin: '0 0 16px' }
const small = { fontSize: '13px', color: '#6f6b62', lineHeight: 1.5, margin: '0 0 14px' }
const btn = { background: GOLD, color: '#0E0E0F', border: 'none', borderRadius: '8px', padding: '11px 22px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }
const ghost = { background: 'transparent', color: '#b8b4aa', border: '1px solid #2B2B2E', borderRadius: '8px', padding: '11px 18px', fontSize: '14px', cursor: 'pointer' }
const field = { width: '100%', boxSizing: 'border-box', background: '#111113', border: '1px solid #2B2B2E', borderRadius: '10px', padding: '14px 16px', fontSize: '15px', color: '#F4EEE2', lineHeight: 1.5, fontFamily: 'inherit', outline: 'none' }
const errText = { fontSize: '13px', color: '#E8836B', margin: '12px 0 0' }
const row = { display: 'flex', gap: '10px', marginTop: '22px', flexWrap: 'wrap' }

// Which screen to show for a saved status.
function phaseFor(d) {
  if (!d.submittedAt) {
    const firstEmpty = d.questions.findIndex(q => !(d.answers || {})[q.key])
    const anyAnswered = d.questions.some(q => (d.answers || {})[q.key])
    if (!anyAnswered) return { phase: 'intro' }
    return firstEmpty === -1 ? { phase: 'review' } : { phase: 'q', i: firstEmpty }
  }
  if (!d.callBooked && !d.bookingSkippedAt) return { phase: 'book' }
  if ((d.pickedPlatforms || []).length !== d.platformLimit) return { phase: 'pick' }
  const firstOpen = d.pickedPlatforms.findIndex(p => !(d.platformsDone || []).includes(p))
  if (firstOpen !== -1) return { phase: 'connect', i: firstOpen }
  return { phase: 'done' }
}

function fmtCall(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}

export default function Welcome() {
  const navigate = useNavigate()
  const { client, role } = useClient()
  const [data, setData] = useState(null)
  const [answers, setAnswers] = useState({})
  const [view, setView] = useState({ phase: 'loading' })
  const [picked, setPicked] = useState([])
  const [saveState, setSaveState] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const timer = useRef(null)
  const latest = useRef({})

  async function load(goToPhase) {
    const d = await apiFetch('/api/onboarding').then(r => r.json())
    if (d.error) { setError(d.error); return null }
    setData(d)
    setAnswers(d.answers || {})
    latest.current = d.answers || {}
    setPicked(d.pickedPlatforms || [])
    if (goToPhase) setView(phaseFor(d))
    return d
  }

  useEffect(() => {
    load(true).catch(() => setError('Could not load this page. Please refresh.'))
  }, [])

  function go(next) {
    setError('')
    setNote('')
    setView(next)
    window.scrollTo(0, 0)
  }

  async function post(payload) {
    const r = await apiFetch('/api/onboarding', { method: 'POST', body: JSON.stringify(payload) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { const e = new Error(j.error || 'Something went wrong. Please try again.'); e.data = j; throw e }
    return j
  }

  // ---------- questionnaire ----------
  async function saveAnswers(next) {
    setSaveState('Saving...')
    try {
      await post({ action: 'save', answers: next })
      setSaveState('Saved')
    } catch {
      setSaveState('Not saved, check your connection')
    }
  }

  function setAnswer(key, value) {
    const next = { ...latest.current, [key]: value }
    latest.current = next
    setAnswers(next)
    setSaveState('')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => saveAnswers(next), 800)
  }

  async function goQuestion(i) {
    clearTimeout(timer.current)
    if (view.phase === 'q') await saveAnswers(latest.current)
    if (i < 0) return go({ phase: 'intro' })
    if (i >= data.questions.length) return go({ phase: 'review' })
    go({ phase: 'q', i })
  }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      await post({ action: 'submit', answers: latest.current })
      await load(false)
      go({ phase: 'thanks' })
    } catch (e) {
      const missing = e.data && e.data.missing
      if (missing && missing.length) {
        const idx = data.questions.findIndex(q => q.key === missing[0])
        go({ phase: 'q', i: Math.max(0, idx) })
        setError('One or more answers are still empty. We took you to the first one.')
      } else {
        setError(e.message)
      }
    }
    setBusy(false)
  }

  // ---------- later steps ----------
  async function checkBooked() {
    setBusy(true)
    setError('')
    try {
      const d = await load(false)
      if (d && d.callBooked) go({ phase: 'booked' })
      else setError("We don't see your booking yet. It can take a minute to come through, so try again shortly, or choose to book later.")
    } catch { setError('Could not check. Please try again.') }
    setBusy(false)
  }

  async function skipBooking() {
    setBusy(true)
    try { await post({ action: 'skip_booking' }); await load(false); go({ phase: 'pick' }) }
    catch (e) { setError(e.message) }
    setBusy(false)
  }

  async function savePlatforms() {
    setBusy(true)
    setError('')
    try {
      await post({ action: 'platforms', platforms: picked })
      const d = await load(false)
      const firstOpen = d.pickedPlatforms.findIndex(p => !(d.platformsDone || []).includes(p))
      go(firstOpen === -1 ? { phase: 'done' } : { phase: 'connect', i: firstOpen })
    } catch (e) { setError(e.message) }
    setBusy(false)
  }

  async function toggleDone(platform, done) {
    setError('')
    try { await post({ action: 'platform_done', platform, done }); await load(false) }
    catch (e) { setError(e.message) }
  }

  async function stuck(platform) {
    setBusy(true)
    setError('')
    try {
      const r = await post({ action: 'stuck', platform })
      setNote(r.alreadySent
        ? 'We already let your producer know a few minutes ago. They will reach out shortly.'
        : 'We let your producer know. They will reach out shortly. You can continue and come back to this later.')
    } catch (e) { setError(e.message) }
    setBusy(false)
  }

  function nextConnect(i) {
    const n = data.pickedPlatforms.length
    if (i + 1 < n) go({ phase: 'connect', i: i + 1 })
    else go({ phase: 'done' })
  }

  async function finish() {
    setBusy(true)
    try { await post({ action: 'finish' }); window.location.assign('/') }
    catch (e) { setError(e.message); setBusy(false) }
  }

  // ---------- screens ----------
  if (role && !['member', 'viewer'].includes(role)) {
    return (
      <div style={page}><div style={card}>
        <div style={brand}>Glowing Moon Media</div>
        <h1 style={h1}>Welcome wizard</h1>
        <p style={body}>This page is what new Pulse clients see on their first login. Team members can't fill it in.</p>
        <button style={ghost} onClick={() => navigate('/')}>Back to the portal</button>
      </div></div>
    )
  }
  if (!data) return <div style={page}><div style={card}><div style={brand}>Glowing Moon Media</div><p style={body}>{error || 'Loading...'}</p></div></div>

  const qs = data.questions
  const n = qs.length
  const viewOnly = role === 'viewer'
  const labelOf = k => (data.platforms.find(p => p.key === k) || {}).label || k
  const { phase, i } = view

  return (
    <div style={page}>
      <div style={card}>
        <div style={brand}>Glowing Moon Media</div>

        {phase === 'intro' && (
          <>
            <h1 style={h1}>Welcome, {client?.name || data.clientName}.</h1>
            <p style={body}>Before your first call, we'd like to get to know your business. There are {n} short questions. Your answers save as you go, so you can stop and come back any time.</p>
            <p style={body}>After that you'll book your first recording call and connect your social accounts. It all takes about 15 minutes.</p>
            {viewOnly
              ? <p style={{ ...body, color: '#E8836B' }}>Your login is view-only, so the person who manages your account will complete this.</p>
              : <button style={btn} onClick={() => goQuestion(0)}>Start</button>}
          </>
        )}

        {phase === 'q' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#6f6b62', marginBottom: '10px' }}>
              <span>Question {i + 1} of {n}</span>
              <span>{saveState}</span>
            </div>
            <div style={{ height: '3px', background: '#1d1d20', borderRadius: '2px', marginBottom: '28px' }}>
              <div style={{ height: '3px', width: `${((i + 1) / n) * 100}%`, background: GOLD, borderRadius: '2px' }} />
            </div>
            <h1 style={{ ...h1, fontSize: '26px' }}>{qs[i].label}</h1>
            <p style={small}>For example: {qs[i].example}</p>
            {qs[i].short ? (
              <input autoFocus style={field} value={answers[qs[i].key] || ''} maxLength={2000} disabled={viewOnly}
                onChange={e => setAnswer(qs[i].key, e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') goQuestion(i + 1) }} />
            ) : (
              <textarea autoFocus rows={6} style={{ ...field, resize: 'vertical' }} value={answers[qs[i].key] || ''} maxLength={2000} disabled={viewOnly}
                onChange={e => setAnswer(qs[i].key, e.target.value)} />
            )}
            {error && <p style={errText}>{error}</p>}
            <div style={row}>
              <button style={ghost} onClick={() => goQuestion(i - 1)}>Back</button>
              <button style={btn} onClick={() => goQuestion(i + 1)}>{i === n - 1 ? 'Review answers' : 'Next'}</button>
            </div>
          </>
        )}

        {phase === 'review' && (
          <>
            <h1 style={h1}>Review your answers</h1>
            <p style={body}>Click any answer to change it. Once you submit, your producer will use these to plan your first call.</p>
            {qs.map((q, k) => (
              <div key={q.key} onClick={() => goQuestion(k)} style={{ cursor: 'pointer', background: '#111113', border: '1px solid #2B2B2E', borderRadius: '10px', padding: '14px 16px', marginBottom: '10px' }}>
                <div style={{ fontSize: '12.5px', color: '#8a8880', marginBottom: '6px' }}>{k + 1}. {q.label}</div>
                <div style={{ fontSize: '14px', color: answers[q.key] ? '#F4EEE2' : '#E8836B', whiteSpace: 'pre-wrap' }}>{answers[q.key] || 'Not answered yet'}</div>
              </div>
            ))}
            {error && <p style={errText}>{error}</p>}
            <div style={row}>
              <button style={ghost} onClick={() => goQuestion(n - 1)}>Back</button>
              <button style={btn} disabled={busy || viewOnly} onClick={submit}>{busy ? 'Submitting...' : 'Submit'}</button>
            </div>
          </>
        )}

        {phase === 'thanks' && (
          <>
            <h1 style={h1}>Thank you.</h1>
            <p style={body}>Your answers are in, and your producer will read them before your first call.</p>
            <p style={body}>Next, let's get your recording calls on the calendar.</p>
            <button style={btn} onClick={() => go(phaseFor(data))}>Continue</button>
          </>
        )}

        {phase === 'book' && (
          <>
            <h1 style={h1}>Book your recording calls</h1>
            <p style={body}>Your content comes from a one-hour recorded call with your producer every two weeks. Pick the day and time that will work for you every other week, and we'll keep that slot for you.</p>
            <p style={small}>The booking page opens in a new tab. Keep it set to repeat every two weeks, and use the same email you log in here with, so the booking finds you. You can always move a single call later.</p>
            <div style={row}>
              <a href={data.bookingUrl} target="_blank" rel="noopener noreferrer" style={{ ...btn, textDecoration: 'none', display: 'inline-block' }}>Open the booking page</a>
              <button style={ghost} disabled={busy} onClick={checkBooked}>{busy ? 'Checking...' : "I've booked it"}</button>
            </div>
            {error && <p style={errText}>{error}</p>}
            <p style={{ ...small, marginTop: '22px' }}>
              Not ready to pick a time? <button style={{ background: 'none', border: 'none', color: GOLD, cursor: 'pointer', padding: 0, fontSize: '13px', textDecoration: 'underline' }} disabled={busy} onClick={skipBooking}>Book later</button> and your producer will help you find one.
            </p>
          </>
        )}

        {phase === 'booked' && (
          <>
            <h1 style={h1}>You're booked.</h1>
            <p style={body}>{data.nextCallAt ? <>Your first call is {fmtCall(data.nextCallAt)}. </> : null}You'll get a calendar invite and reminders before each call.</p>
            <p style={body}>Next, pick where your content will be published.</p>
            <button style={btn} onClick={() => go(phaseFor(data))}>Continue</button>
          </>
        )}

        {phase === 'pick' && (
          <>
            <h1 style={h1}>Choose your {data.platformLimit} platforms</h1>
            <p style={body}>Your plan includes publishing to {data.platformLimit} platforms. Pick the ones where your audience spends the most time.</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '10px', marginTop: '8px' }}>
              {data.platforms.map(p => {
                const on = picked.includes(p.key)
                const full = !on && picked.length >= data.platformLimit
                return (
                  <button key={p.key} disabled={full}
                    onClick={() => setPicked(on ? picked.filter(x => x !== p.key) : [...picked, p.key])}
                    style={{ textAlign: 'left', background: on ? '#1b1a15' : '#111113', border: `1px solid ${on ? GOLD : '#2B2B2E'}`, borderRadius: '10px', padding: '14px 16px', color: full ? '#4a4740' : '#F4EEE2', fontSize: '15px', cursor: full ? 'not-allowed' : 'pointer' }}>
                    {on ? '✓ ' : ''}{p.label}
                  </button>
                )
              })}
            </div>
            <p style={{ ...small, marginTop: '12px' }}>{picked.length} of {data.platformLimit} selected</p>
            {error && <p style={errText}>{error}</p>}
            <div style={row}>
              <button style={btn} disabled={busy || picked.length !== data.platformLimit} onClick={savePlatforms}>Continue</button>
            </div>
          </>
        )}

        {phase === 'connect' && (() => {
          const key = data.pickedPlatforms[i]
          const label = labelOf(key)
          const done = (data.platformsDone || []).includes(key)
          return (
            <>
              <div style={{ fontSize: '12px', color: '#6f6b62', marginBottom: '10px' }}>Platform {i + 1} of {data.pickedPlatforms.length}</div>
              <h1 style={h1}>Connect {label}</h1>
              {data.metricoolConnectUrl ? (
                <>
                  <p style={body}>We publish through Metricool, a scheduling tool. Connecting your {label} account lets us post your content for you. You stay the owner, and you can disconnect at any time.</p>
                  <ol style={{ ...body, paddingLeft: '20px' }}>
                    <li>Open the connect page (it opens in a new tab).</li>
                    <li>Choose {label} and log in to your account when asked.</li>
                    <li>Come back here and tick the box below.</li>
                  </ol>
                  <a href={data.metricoolConnectUrl} target="_blank" rel="noopener noreferrer" style={{ ...btn, textDecoration: 'none', display: 'inline-block' }}>Open the connect page</a>
                </>
              ) : (
                <p style={body}>Your producer will send you a link to connect your {label} account. You can continue now and connect it when the link arrives.</p>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '22px', fontSize: '15px', color: '#F4EEE2', cursor: 'pointer' }}>
                <input type="checkbox" checked={done} onChange={e => toggleDone(key, e.target.checked)} style={{ width: '18px', height: '18px', accentColor: GOLD }} />
                I've connected {label}
              </label>
              {note && <p style={{ fontSize: '13px', color: GOLD, margin: '14px 0 0' }}>{note}</p>}
              {error && <p style={errText}>{error}</p>}
              <div style={row}>
                {i > 0 && <button style={ghost} onClick={() => go({ phase: 'connect', i: i - 1 })}>Back</button>}
                <button style={btn} onClick={() => nextConnect(i)}>{done ? 'Next' : 'Continue for now'}</button>
                <button style={ghost} disabled={busy} onClick={() => stuck(key)}>Stuck?</button>
              </div>
            </>
          )
        })()}

        {phase === 'done' && (
          <>
            <h1 style={h1}>You're all set.</h1>
            <p style={body}>Here's how things work from here:</p>
            <ul style={{ ...body, paddingLeft: '20px' }}>
              <li><strong style={{ color: '#F4EEE2' }}>Your calls.</strong> Every two weeks you record with your producer. Calendar reminders come before each one.</li>
              <li><strong style={{ color: '#F4EEE2' }}>Your content.</strong> About a week after each call, we email you the posts to review. Approve them or ask for changes right in the portal.</li>
              <li><strong style={{ color: '#F4EEE2' }}>Your Overview.</strong> It shows what needs you this week, plus your results as they come in.</li>
              {data.hasFootageLink && <li><strong style={{ color: '#F4EEE2' }}>Your own footage.</strong> Have photos or video to share? Use the "Send us footage" button on your Overview.</li>}
            </ul>
            {(data.pickedPlatforms || []).some(p => !(data.platformsDone || []).includes(p)) && (
              <p style={{ ...small, color: GOLD }}>One or more platforms aren't connected yet. Your producer will follow up to help.</p>
            )}
            {error && <p style={errText}>{error}</p>}
            <div style={row}>
              <button style={btn} disabled={busy} onClick={finish}>Go to your portal</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
