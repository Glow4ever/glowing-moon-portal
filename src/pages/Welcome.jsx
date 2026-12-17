// src/pages/Welcome.jsx
//
// First-login wizard for new Pulse clients (Session 6c). Part 1: the
// onboarding questionnaire, one question per screen, saved as they type.
// Booking the first call and connecting platforms come next (part 2).

import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../lib/apiFetch'
import { useClient } from '../lib/ClientContext'

const page = { position: 'fixed', inset: 0, background: '#080807', zIndex: 50, overflowY: 'auto', display: 'flex', justifyContent: 'center', padding: '48px 20px' }
const card = { width: '100%', maxWidth: '640px', alignSelf: 'flex-start' }
const brand = { fontSize: '12px', letterSpacing: '0.24em', textTransform: 'uppercase', color: 'var(--gold-light, #D3C9A7)', fontWeight: 600, marginBottom: '28px' }
const h1 = { fontFamily: 'Cormorant Garamond, serif', fontSize: '32px', color: '#F4EEE2', fontWeight: 500, margin: '0 0 14px', lineHeight: 1.2 }
const body = { fontSize: '15px', color: '#b8b4aa', lineHeight: 1.6, margin: '0 0 16px' }
const btn = { background: 'var(--gold-light, #D3C9A7)', color: '#0E0E0F', border: 'none', borderRadius: '8px', padding: '11px 22px', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }
const ghost = { background: 'transparent', color: '#b8b4aa', border: '1px solid #2B2B2E', borderRadius: '8px', padding: '11px 18px', fontSize: '14px', cursor: 'pointer' }
const field = { width: '100%', boxSizing: 'border-box', background: '#111113', border: '1px solid #2B2B2E', borderRadius: '10px', padding: '14px 16px', fontSize: '15px', color: '#F4EEE2', lineHeight: 1.5, fontFamily: 'inherit', outline: 'none' }

export default function Welcome() {
  const navigate = useNavigate()
  const { client, role } = useClient()
  const [data, setData] = useState(null)
  const [answers, setAnswers] = useState({})
  const [step, setStep] = useState(-1)        // -1 intro, 0..n-1 questions, n review, n+1 done
  const [saveState, setSaveState] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const timer = useRef(null)
  const latest = useRef({})

  useEffect(() => {
    let alive = true
    apiFetch('/api/onboarding').then(r => r.json()).then(d => {
      if (!alive) return
      if (d.error) { setError(d.error); return }
      setData(d)
      setAnswers(d.answers || {})
      latest.current = d.answers || {}
      if (d.submittedAt) {
        setStep(d.questions.length + 1)
      } else {
        // Pick up where they left off.
        const firstEmpty = d.questions.findIndex(q => !(d.answers || {})[q.key])
        const anyAnswered = d.questions.some(q => (d.answers || {})[q.key])
        setStep(anyAnswered ? (firstEmpty === -1 ? d.questions.length : firstEmpty) : -1)
      }
    }).catch(() => setError('Could not load your questionnaire. Please refresh.'))
    return () => { alive = false }
  }, [])

  async function save(next) {
    setSaveState('Saving...')
    try {
      const r = await apiFetch('/api/onboarding', { method: 'POST', body: JSON.stringify({ action: 'save', answers: next }) })
      setSaveState(r.ok ? 'Saved' : 'Not saved, check your connection')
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
    timer.current = setTimeout(() => save(next), 800)
  }

  async function goTo(n) {
    clearTimeout(timer.current)
    if (step >= 0 && data && step < data.questions.length) await save(latest.current)
    setError('')
    setStep(n)
    window.scrollTo(0, 0)
  }

  async function submit() {
    setBusy(true)
    setError('')
    try {
      const r = await apiFetch('/api/onboarding', { method: 'POST', body: JSON.stringify({ action: 'submit', answers: latest.current }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) {
        if (j.missing && j.missing.length && data) {
          const idx = data.questions.findIndex(q => q.key === j.missing[0])
          setError('One or more answers are still empty. We took you to the first one.')
          if (idx >= 0) setStep(idx)
        } else {
          setError(j.error || 'Could not submit. Please try again.')
        }
      } else {
        setStep(data.questions.length + 1)
      }
    } catch {
      setError('Could not submit. Please check your connection and try again.')
    }
    setBusy(false)
  }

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

  if (error && !data) return <div style={page}><div style={card}><div style={brand}>Glowing Moon Media</div><p style={body}>{error}</p></div></div>
  if (!data) return <div style={page}><div style={card}><div style={brand}>Glowing Moon Media</div><p style={body}>Loading...</p></div></div>

  const qs = data.questions
  const n = qs.length
  const viewOnly = role === 'viewer'

  return (
    <div style={page}>
      <div style={card}>
        <div style={brand}>Glowing Moon Media</div>

        {step === -1 && (
          <>
            <h1 style={h1}>Welcome, {client?.name || data.clientName}.</h1>
            <p style={body}>Before your first call, we'd like to get to know your business. There are {n} short questions. Your answers save as you go, so you can stop and come back any time.</p>
            <p style={body}>It takes about 10 minutes. Your producer reads every answer before your first call.</p>
            {viewOnly
              ? <p style={{ ...body, color: '#E8836B' }}>Your login is view-only, so the person who manages your account will fill this in.</p>
              : <button style={btn} onClick={() => goTo(0)}>Start</button>}
          </>
        )}

        {step >= 0 && step < n && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#6f6b62', marginBottom: '10px' }}>
              <span>Question {step + 1} of {n}</span>
              <span>{saveState}</span>
            </div>
            <div style={{ height: '3px', background: '#1d1d20', borderRadius: '2px', marginBottom: '28px' }}>
              <div style={{ height: '3px', width: `${((step + 1) / n) * 100}%`, background: 'var(--gold-light, #D3C9A7)', borderRadius: '2px' }} />
            </div>
            <h1 style={{ ...h1, fontSize: '26px' }}>{qs[step].label}</h1>
            <p style={{ fontSize: '13px', color: '#6f6b62', margin: '0 0 14px', lineHeight: 1.5 }}>For example: {qs[step].example}</p>
            {qs[step].short ? (
              <input
                autoFocus
                style={field}
                value={answers[qs[step].key] || ''}
                maxLength={2000}
                disabled={viewOnly}
                onChange={e => setAnswer(qs[step].key, e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') goTo(step + 1) }}
              />
            ) : (
              <textarea
                autoFocus
                rows={6}
                style={{ ...field, resize: 'vertical' }}
                value={answers[qs[step].key] || ''}
                maxLength={2000}
                disabled={viewOnly}
                onChange={e => setAnswer(qs[step].key, e.target.value)}
              />
            )}
            {error && <p style={{ fontSize: '13px', color: '#E8836B', margin: '12px 0 0' }}>{error}</p>}
            <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
              <button style={ghost} onClick={() => goTo(step - 1)}>Back</button>
              <button style={btn} onClick={() => goTo(step + 1)}>{step === n - 1 ? 'Review answers' : 'Next'}</button>
            </div>
          </>
        )}

        {step === n && (
          <>
            <h1 style={h1}>Review your answers</h1>
            <p style={body}>Click any answer to change it. Once you submit, your producer will use these to plan your first call.</p>
            {qs.map((q, i) => (
              <div key={q.key} onClick={() => goTo(i)} style={{ cursor: 'pointer', background: '#111113', border: '1px solid #2B2B2E', borderRadius: '10px', padding: '14px 16px', marginBottom: '10px' }}>
                <div style={{ fontSize: '12.5px', color: '#8a8880', marginBottom: '6px' }}>{i + 1}. {q.label}</div>
                <div style={{ fontSize: '14px', color: answers[q.key] ? '#F4EEE2' : '#E8836B', whiteSpace: 'pre-wrap' }}>{answers[q.key] || 'Not answered yet'}</div>
              </div>
            ))}
            {error && <p style={{ fontSize: '13px', color: '#E8836B', margin: '12px 0 0' }}>{error}</p>}
            <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
              <button style={ghost} onClick={() => goTo(n - 1)}>Back</button>
              <button style={btn} disabled={busy || viewOnly} onClick={submit}>{busy ? 'Submitting...' : 'Submit'}</button>
            </div>
          </>
        )}

        {step === n + 1 && (
          <>
            <h1 style={h1}>Thank you.</h1>
            <p style={body}>Your answers are in, and your producer will read them before your first call.</p>
            <p style={body}>Next, we'll get your first recording call on the calendar. Your producer will be in touch shortly.</p>
            <button style={btn} onClick={() => navigate('/')}>Go to your portal</button>
          </>
        )}
      </div>
    </div>
  )
}
