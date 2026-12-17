import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useClient } from '../lib/ClientContext'
import { apiFetch } from '../lib/apiFetch'
import styles from './Admin.module.css'

// Team home. Shows exactly what the Monday email shows, live. Both read the
// same source (api/_weekitems.js), so they cannot disagree.
export default function ThisWeek() {
  const { switchClient, allClients } = useClient()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  // Pulse call dialogs: { type: 'mark' | 'makeup' | 'add', row, item, ...fields }
  const [dialog, setDialog] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => { load() }, [])

  async function load() {
    try {
      const res = await apiFetch('/api/week-plan')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not load this week')
      setData(json)
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }

  function flash(msg) {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  async function markCallBooked(row) {
    if (!window.confirm(`Mark ${row.name}'s quarterly call as booked? The reminder clears until next quarter.`)) return
    const res = await apiFetch('/api/week-plan', {
      method: 'POST',
      body: JSON.stringify({ action: 'mark_call_booked', clientId: row.clientId }),
    })
    if (res.ok) {
      flash(`${row.name}: quarterly call marked booked`)
      load()
    } else {
      flash('Could not mark the call booked')
    }
  }

  async function callAction(payload) {
    const res = await apiFetch('/api/week-plan', { method: 'POST', body: JSON.stringify(payload) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Something went wrong')
    return json
  }

  async function openMakeup(row, item) {
    setDialog({ type: 'makeup', row, item, loading: true })
    try {
      const d = await callAction({ action: 'makeup_draft', callId: item.callId })
      setDialog({ type: 'makeup', row, item, to: d.to, subject: d.subject, body: d.body })
    } catch (err) {
      setDialog(null)
      flash(err.message)
    }
  }

  async function openNotice(row, item) {
    setDialog({ type: 'notice', row, item, loading: true })
    try {
      const d = await callAction({ action: 'calls_notice_draft', clientId: row.clientId, renewsOn: item.renewsOn })
      setDialog({ type: 'notice', row, item, to: d.to, subject: d.subject, body: d.body, callCount: d.callCount })
    } catch (err) {
      setDialog(null)
      flash(err.message)
    }
  }

  async function submitDialog(status) {
    if (!dialog) return
    setBusy(true)
    try {
      if (dialog.type === 'mark') {
        await callAction({ action: 'mark_call', callId: dialog.item.callId, status, recordingUrl: dialog.recordingUrl || '' })
        flash(`${dialog.row.name}: call marked ${status}`)
      } else if (dialog.type === 'makeup') {
        if (!window.confirm(`Send this message to ${dialog.to}?`)) { setBusy(false); return }
        await callAction({ action: 'send_makeup', callId: dialog.item.callId, subject: dialog.subject, body: dialog.body })
        flash(`Makeup message sent to ${dialog.row.name}`)
      } else if (dialog.type === 'notice') {
        if (!window.confirm(`Send this message to ${dialog.to}?`)) { setBusy(false); return }
        await callAction({ action: 'send_calls_notice', clientId: dialog.row.clientId, renewsOn: dialog.item.renewsOn, subject: dialog.subject, body: dialog.body })
        flash(`Monthly calls email sent to ${dialog.row.name}`)
      } else if (dialog.type === 'add') {
        await callAction({ action: 'add_makeup', callId: dialog.item.callId, when: dialog.when })
        flash(`${dialog.row.name}: makeup call added`)
      }
      setDialog(null)
      load()
    } catch (err) {
      flash(err.message)
    }
    setBusy(false)
  }

  function openFor(row, path) {
    switchClient(row.clientId)
    navigate(path)
  }

  const swatch = id => allClients.find(c => c.id === id)?.primary_color || '#D3C9A7'
  // The signed-in person's own clients first, then everyone else's.
  const rows = [...(data?.rows || [])].sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0))
  const active = rows.filter(r => r.status === 'active')
  const due = active.filter(r => r.items.length > 0)
  const quiet = active.filter(r => r.items.length === 0)
  const onboarding = rows.filter(r => r.status !== 'active')

  const smallBtn = { fontSize: '12px', padding: '5px 12px' }
  // Your own clients' posts first.
  const flags = [...(data?.postFlags || [])].sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0))
  function whenText(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || '')
    if (!m) return v
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
    let h = +m[4]; const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
    return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + h + ':' + m[5] + ' ' + ap
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>This Week</h1>
        <p className={styles.sub}>{data ? `Week of ${data.weekOfLabel}. The Monday email says the same thing.` : 'Loading...'}</p>
      </div>

      {error && <div className={styles.empty}>{error}</div>}
      {data && rows.length === 0 && (
        <div className={styles.empty}>No clients yet.</div>
      )}

      {(data?.bankPrompts || []).length > 0 && (
        <>
          <div className={styles.sectionLabel}>New quarter, content bank not set</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '22px' }}>
            {[...data.bankPrompts].sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0)).map(b => (
              <div key={b.clientId} style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', fontSize: '13px' }}>
                <span style={{ color: 'var(--text1)', minWidth: '120px' }}>{b.clientName}</span>
                <span style={{ color: 'var(--text2)' }}>Q{b.quarter} has started. Set this quarter's bank folder.</span>
                <button className={styles.editBtn} style={{ marginLeft: 'auto' }} onClick={() => { switchClient(b.clientId); navigate('/content-bank') }}>
                  Open Content Bank
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {(data?.calcomIssues || []).length > 0 && (
        <>
          <div className={styles.sectionLabel}>Cal.com bookings to check</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '22px' }}>
            {data.calcomIssues.map(c => {
              const when = c.start ? new Date(c.start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) + ' ET' : 'unknown time'
              const who = c.emails.length ? c.emails.join(', ') : 'no attendee email'
              const text = c.kind === 'unmatched'
                ? `Booking for ${when} from ${who} did not match any client. Put that email on the right client (notification email or a login), then have them book again.`
                : c.kind === 'clash'
                  ? `Booking for ${when} (${who}) clashes with a call already recorded at that time. Check Cal.com for a double booking and cancel the extra one.`
                  : `Booking for ${when} (${who}) could not be saved: ${c.detail}`
              return (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', fontSize: '13px' }}>
                  <span style={{ color: 'var(--gold-light)', flex: 1, minWidth: '240px' }}>{text}</span>
                  <button className={styles.editBtn} onClick={async () => {
                    try { await callAction({ action: 'dismiss_calcom', id: c.id }); load() } catch (err) { flash(err.message) }
                  }}>
                    Dismiss
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}

      {flags.length > 0 && (
        <>
          <div className={styles.sectionLabel}>Going out in the next 48 hours, not approved</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '22px' }}>
            {flags.map((f, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', fontSize: '13px' }}>
                <span style={{ color: 'var(--text1)', minWidth: '120px' }}>{f.clientName}</span>
                <span style={{ color: 'var(--text2)' }}>{whenText(f.when)}</span>
                <span style={{ color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '260px' }}>{f.filename}</span>
                <span style={{ color: f.kind === 'change' ? 'var(--coral)' : 'var(--gold-light)' }}>
                  {f.kind === 'change' ? 'Change requested' : 'Not reviewed'}
                </span>
                <button className={styles.editBtn} style={{ marginLeft: 'auto' }} onClick={() => { switchClient(f.clientId); navigate('/delivery/' + f.cycleId) }}>
                  Open delivery
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {due.length > 0 && (
        <>
          <div className={styles.sectionLabel}>Due this week</div>
          <div className={styles.clientGrid}>
            {due.map(row => (
              <div key={row.clientId} className={styles.clientCard}>
                <div className={styles.clientCardMain}>
                  <div className={styles.clientSwatch} style={{ background: swatch(row.clientId) }} />
                  <div className={styles.clientInfo}>
                    <div className={styles.clientName}>{row.name}</div>
                    <div className={styles.clientSlug}>{row.chip}</div>
                    <div className={styles.clientSlug}>{row.ownerRole === 'producer'
                      ? (row.mine ? 'You produce' : row.ownerEmail ? `Produced by ${row.ownerEmail}` : 'No producer')
                      : (row.mine ? 'Yours' : row.ownerEmail ? `Managed by ${row.ownerEmail}` : 'Not assigned')}</div>
                  </div>
                </div>
                <div style={{ marginTop: '10px' }}>
                  {row.items.map((item, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 0', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '13px', color: item.done ? 'var(--teal)' : item.level === 'alert' ? 'var(--coral)' : item.level === 'warn' ? 'var(--gold-light)' : item.kind === 'pulse' ? 'var(--text2)' : 'var(--text)' }}>
                        {item.done ? '✓' : item.kind === 'pulse' ? '›' : '○'}&nbsp; {item.text}{item.done ? ' (sent)' : ''}
                      </span>
                      {item.kind === 'review' && !item.done && (
                        <button className={styles.editBtn} onClick={() => openFor(row, '/content-bank')}>
                          Open Content Bank
                        </button>
                      )}
                      {item.kind === 'report' && item.draftReady && (
                        <button className="btn btn-gold" style={smallBtn} onClick={() => navigate('/reports')}>
                          Open report draft
                        </button>
                      )}
                      {item.kind === 'call' && (
                        <button className="btn btn-gold" style={smallBtn} onClick={() => markCallBooked(row)}>
                          Mark call booked
                        </button>
                      )}
                      {item.action === 'mark_call' && (
                        <button className="btn btn-gold" style={smallBtn} onClick={() => setDialog({ type: 'mark', row, item, recordingUrl: '' })}>
                          Mark the call
                        </button>
                      )}
                      {item.action === 'send_makeup' && (
                        <>
                          <button className="btn btn-gold" style={smallBtn} onClick={() => openMakeup(row, item)}>
                            Write makeup message
                          </button>
                          <button className={styles.editBtn} onClick={() => setDialog({ type: 'add', row, item, when: '' })}>
                            Add makeup call
                          </button>
                        </>
                      )}
                      {item.action === 'send_calls_notice' && (
                        <button className="btn btn-gold" style={smallBtn} onClick={() => openNotice(row, item)}>
                          Write monthly calls email
                        </button>
                      )}
                      {item.action === 'add_makeup' && (
                        <button className="btn btn-gold" style={smallBtn} onClick={() => setDialog({ type: 'add', row, item, when: '' })}>
                          Add makeup call
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {quiet.length > 0 && (
        <>
          <div className={styles.sectionLabel}>Nothing due</div>
          <div style={{ fontSize: '13px', color: 'var(--text3)', marginBottom: '20px' }}>
            {quiet.map(r => `${r.name} (${r.chip})`).join(', ')}
          </div>
        </>
      )}

      {onboarding.length > 0 && (
        <>
          <div className={styles.sectionLabel}>Onboarding</div>
          {(data?.pulseOnboarding || []).map(o => (
            <div key={o.clientId} style={{ background: 'var(--surface2)', border: `1px solid ${o.flags.length ? 'var(--coral)' : 'var(--border)'}`, borderRadius: '10px', padding: '14px 16px', marginBottom: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '14px', color: 'var(--text1)', fontWeight: 600 }}>{o.name}</span>
                <span style={{ fontSize: '12px', color: 'var(--text3)' }}>New Pulse client</span>
              </div>
              {o.steps.map((st, k) => (
                <div key={k} style={{ fontSize: '13px', color: st.done ? 'var(--teal)' : 'var(--text2)', lineHeight: 1.8 }}>
                  {st.done ? '✓' : '○'}&nbsp; {st.label}
                </div>
              ))}
              {o.flags.map((f, k) => (
                <div key={'f' + k} style={{ fontSize: '13px', color: 'var(--coral)', lineHeight: 1.8 }}>!&nbsp; {f}</div>
              ))}
              {o.ready && (
                <div style={{ fontSize: '13px', color: 'var(--gold-light)', marginTop: '6px' }}>Ready to start: set Delivery week 1 in Admin to switch on their delivery clock.</div>
              )}
            </div>
          ))}
          <div style={{ fontSize: '13px', color: 'var(--gold-light)', marginBottom: '20px', lineHeight: 1.8 }}>
            {onboarding.filter(r => !(data?.pulseOnboarding || []).some(o => o.clientId === r.clientId)).map(r => (
              <div key={r.clientId}>
                {r.name}: {r.status === 'upcoming' ? `delivery starts ${r.startsOnLabel}` : 'delivery week 1 not set'}
              </div>
            ))}
          </div>
        </>
      )}

      {dialog && (
        <div onClick={() => !busy && setDialog(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 999, padding: '20px' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface2)', border: '1px solid var(--border2)', borderRadius: '12px', padding: '24px', width: '100%', maxWidth: (dialog.type === 'makeup' || dialog.type === 'notice') ? '620px' : '440px' }}>
            {dialog.type === 'mark' && (
              <>
                <div style={{ fontSize: '17px', color: 'var(--text1)', marginBottom: '6px' }}>{dialog.row.name}: did the call happen?</div>
                <div style={{ fontSize: '13px', color: 'var(--text3)', marginBottom: '16px' }}>{dialog.item.text}</div>
                <label className={styles.label}>Recording link (optional, if it happened)</label>
                <input className={styles.input} placeholder="https://" value={dialog.recordingUrl} onChange={e => setDialog(d => ({ ...d, recordingUrl: e.target.value }))} />
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '18px' }}>
                  <button className={styles.editBtn} disabled={busy} onClick={() => setDialog(null)}>Cancel</button>
                  <button className={styles.editBtn} disabled={busy} onClick={() => submitDialog('missed')}>Missed</button>
                  <button className="btn btn-gold" style={smallBtn} disabled={busy} onClick={() => submitDialog('done')}>It happened</button>
                </div>
              </>
            )}
            {(dialog.type === 'makeup' || dialog.type === 'notice') && (
              dialog.loading ? <div style={{ color: 'var(--text3)', fontSize: '13px' }}>Writing the draft...</div> : (
                <>
                  <div style={{ fontSize: '17px', color: 'var(--text1)', marginBottom: '6px' }}>{dialog.type === 'notice' ? 'Monthly calls email' : 'Makeup message'} for {dialog.row.name}</div>
                  {dialog.type === 'notice' && dialog.callCount === 0 && (
                    <div style={{ fontSize: '12.5px', color: 'var(--coral)', marginBottom: '8px' }}>No calls are booked for this month yet. Book the series in Cal.com first, then reopen this.</div>
                  )}
                  <div style={{ fontSize: '12.5px', color: 'var(--text3)', marginBottom: '16px' }}>
                    {dialog.to ? <>Goes to {dialog.to} from noreply@glowingmoonmedia.com. Replies come to you, and you are copied.</> : <span style={{ color: 'var(--coral)' }}>This client has no notification email on file. Add one in Admin first.</span>}
                  </div>
                  <label className={styles.label}>Subject</label>
                  <input className={styles.input} value={dialog.subject} onChange={e => setDialog(d => ({ ...d, subject: e.target.value }))} />
                  <label className={styles.label} style={{ marginTop: '12px', display: 'block' }}>Message</label>
                  <textarea className={styles.input} rows={12} style={{ resize: 'vertical', lineHeight: 1.5 }} value={dialog.body} onChange={e => setDialog(d => ({ ...d, body: e.target.value }))} />
                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '18px' }}>
                    <button className={styles.editBtn} disabled={busy} onClick={() => setDialog(null)}>Cancel</button>
                    <button className="btn btn-gold" style={smallBtn} disabled={busy || !dialog.to} onClick={() => submitDialog()}>Send</button>
                  </div>
                </>
              )
            )}
            {dialog.type === 'add' && (
              <>
                <div style={{ fontSize: '17px', color: 'var(--text1)', marginBottom: '6px' }}>Add {dialog.row.name}'s makeup call</div>
                <div style={{ fontSize: '13px', color: 'var(--text3)', marginBottom: '16px' }}>
                  Time is in the client's call time zone ({dialog.row.callTimezone || 'America/New_York'}). The footage refills the bank; the missed call's delivery still goes out on time.
                </div>
                <label className={styles.label}>Date and time</label>
                <input type="datetime-local" className={styles.input} value={dialog.when} onChange={e => setDialog(d => ({ ...d, when: e.target.value }))} />
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '18px' }}>
                  <button className={styles.editBtn} disabled={busy} onClick={() => setDialog(null)}>Cancel</button>
                  <button className="btn btn-gold" style={smallBtn} disabled={busy || !dialog.when} onClick={() => submitDialog()}>Add call</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div style={{ position: 'fixed', bottom: '24px', right: '24px', background: 'var(--surface3)', border: '1px solid var(--border2)', color: 'var(--text)', padding: '10px 16px', borderRadius: '8px', fontSize: '13px', zIndex: 1000 }}>
          {toast}
        </div>
      )}
    </div>
  )
}
