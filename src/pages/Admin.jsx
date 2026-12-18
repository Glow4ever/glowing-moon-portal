import { logAction } from '../lib/audit'
import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useClient } from '../lib/ClientContext'
import { reconcileClientCounts } from '../lib/fileCounts'
import styles from './Admin.module.css'
import { apiFetch } from '../lib/apiFetch'
// All cadence math lives on the server (api/_cadence.js). This screen asks
// api/week-plan.js for what it shows, so it can never disagree with the
// Monday email or the This Week page.

export default function Admin() {
  const { allClients, updateClientBranding, loadUserContext, switchClient } = useClient()
  const navigate = useNavigate()
  const [tab, setTab] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('tab') || 'clients' } catch { return 'clients' }
  })
  const [teamMembers, setTeamMembers] = useState([])
  const [cyclesByClient, setCyclesByClient] = useState({})
  const [weekRows, setWeekRows] = useState({})
  const [previewText, setPreviewText] = useState('')
  const [activityFeed, setActivityFeed] = useState([])
  const [activityLoading, setActivityLoading] = useState(false)
  const [newClient, setNewClient] = useState({ name: '', primary_color: '#D3C9A7', secondary_color: '#2B2B2E' })
  const [newMember, setNewMember] = useState({ email: '', password: '', client_id: '', role: 'member' })
  const [clientPortalRole, setClientPortalRole] = useState('member')
  const [editingClient, setEditingClient] = useState(null)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState('')
  const [auditLogs, setAuditLogs] = useState([])
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [comments, setComments] = useState([])
  const [loadingComments, setLoadingComments] = useState(false)
  const [trackedLinks, setTrackedLinks] = useState([])
  const [loadingLinks, setLoadingLinks] = useState(false)
  const [newLink, setNewLink] = useState({ client_id: '', slug: '', destination_url: '', label: '', platform: '' })
  const [editingLink, setEditingLink] = useState(null)
  const [savingLinkEdit, setSavingLinkEdit] = useState(false)
  const [savingLink, setSavingLink] = useState(false)
  const [resyncing, setResyncing] = useState({})
  const [trackerOpen, setTrackerOpen] = useState(null)
  const [settingStatus, setSettingStatus] = useState(false)
  const [breakerOpenCycle, setBreakerOpenCycle] = useState(null)
  const didResetBrand = useRef(false)

  // Supabase's password policy needs a lowercase, an uppercase, a digit and a
  // symbol, so the generated password always includes one of each.
  function generatePassword() {
    const sets = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?']
    const all = sets.join('')
    const pick = (set) => {
      const b = new Uint32Array(1)
      window.crypto.getRandomValues(b)
      return set[b[0] % set.length]
    }
    const chars = sets.map(pick)
    while (chars.length < 20) chars.push(pick(all))
    for (let i = chars.length - 1; i > 0; i--) {
      const b = new Uint32Array(1)
      window.crypto.getRandomValues(b)
      const j = b[0] % (i + 1)
      ;[chars[i], chars[j]] = [chars[j], chars[i]]
    }
    return chars.join('')
  }

  // Pulse onboarding: the client's questionnaire answers, read-only.
  const [intake, setIntake] = useState(null)
  const [showIntake, setShowIntake] = useState(false)
  useEffect(() => {
    setIntake(null)
    setShowIntake(false)
    if (!editingClient?.id || editingClient.service_tier !== 'pulse') return
    let alive = true
    apiFetch('/api/onboarding?clientId=' + encodeURIComponent(editingClient.id))
      .then(r => r.json()).then(d => { if (alive && !d.error) setIntake(d) }).catch(() => {})
    return () => { alive = false }
  }, [editingClient?.id, editingClient?.service_tier])

  useEffect(() => {
    loadTeam(); loadActivityFeed(); loadCyclesByClient(); loadWeekPlan()
    // Reports moved to its own page. Old email links still land here.
    if (tab === 'reports') navigate('/reports', { replace: true })
  }, [])

  // Live line under "Delivery week 1" while editing a client's dates.
  useEffect(() => {
    if (!editingClient) { setPreviewText(''); return }
    const handle = setTimeout(async () => {
      try {
        const res = await apiFetch('/api/week-plan', {
          method: 'POST',
          body: JSON.stringify({
            action: 'preview',
            client: {
              primary_frame: editingClient.primary_frame || 'operations',
              service_tier: editingClient.service_tier || null,
              retainer_start_date: editingClient.retainer_start_date,
              delivery_start_date: editingClient.delivery_start_date,
            },
          }),
        })
        const json = await res.json()
        setPreviewText(res.ok ? json.text : '')
      } catch { setPreviewText('') }
    }, 250)
    return () => clearTimeout(handle)
  }, [editingClient?.id, editingClient?.primary_frame, editingClient?.service_tier, editingClient?.retainer_start_date, editingClient?.delivery_start_date])

  // Reset the active-client branding to GMM whenever the Admin panel mounts,
  // so opening a client folder themes to them but returning here is neutral.
  useEffect(() => {
    if (didResetBrand.current || !allClients?.length) return
    const gmm = allClients.find(c => c.slug === 'glowing-moon-media')
    if (gmm) { switchClient(gmm.id); didResetBrand.current = true }
  }, [allClients])

  async function loadTeam() {
    const { data } = await supabase
      .from('user_roles')
      .select('*, clients(name)')
      .order('created_at')
    if (data) setTeamMembers(data)
  }

  async function loadWeekPlan() {
    try {
      const res = await apiFetch('/api/week-plan')
      if (!res.ok) return
      const json = await res.json()
      const map = {}
      ;(json.rows || []).forEach(r => { map[r.clientId] = r })
      setWeekRows(map)
    } catch { /* the chip just stays blank */ }
  }

  async function markCallBooked(client) {
    if (!window.confirm(`Mark ${client.name}'s quarterly call as booked? The reminder clears until next quarter.`)) return
    const res = await apiFetch('/api/week-plan', {
      method: 'POST',
      body: JSON.stringify({ action: 'mark_call_booked', clientId: client.id }),
    })
    if (!res.ok) return showToast('Could not mark the call booked')
    await loadWeekPlan()
    showToast(`${client.name}: quarterly call marked booked`)
  }

  async function loadCyclesByClient() {
    // Open deliveries per client. Review state lives on the delivery row and
    // its items (api/_delivery.js), so nothing is derived here any more.
    const { data: cycleRows } = await supabase
      .from('review_cycles')
      .select('*')
      .eq('source', 'bank')
      .is('resolved_at', null)
      .order('sent_at', { ascending: false })

    const grouped = {}
    ;(cycleRows || []).forEach(cycle => {
      const effectiveStage = cycle.manual_override || cycle.stage
      if (!grouped[cycle.client_id]) grouped[cycle.client_id] = []
      grouped[cycle.client_id].push({ ...cycle, derivedStage: cycle.stage, effectiveStage })
    })
    setCyclesByClient(grouped)
  }

  async function loadActivityFeed() {
    setActivityLoading(true)

    function relativeTime(dateStr) {
      const diffMs = Date.now() - new Date(dateStr).getTime()
      const mins = Math.floor(diffMs / 60000)
      if (mins < 1) return 'just now'
      if (mins < 60) return `${mins} min ago`
      const hours = Math.floor(mins / 60)
      if (hours < 24) return `${hours}h ago`
      const days = Math.floor(hours / 24)
      if (days === 1) return 'Yesterday'
      return `${days} days ago`
    }

    const [{ data: uploadLogs }, { data: approvedItems }, { data: commentRows }, { data: sentCycles }] = await Promise.all([
      supabase.from('audit_logs').select('client_id, user_email, details, created_at').eq('action', 'upload').order('created_at', { ascending: false }).limit(20),
      supabase.from('review_cycle_items').select('client_id, reviewed_at').eq('review_status', 'approved').not('reviewed_at', 'is', null).order('reviewed_at', { ascending: false }).limit(200),
      supabase.from('file_comments').select('client_id, file_path, sender_role, created_at').order('created_at', { ascending: false }).limit(20),
      supabase.from('review_cycles').select('client_id, folder_label, sent_at').eq('source', 'bank').not('sent_at', 'is', null).order('sent_at', { ascending: false }).limit(20)
    ])

    const clientName = (id) => allClients.find(c => c.id === id)?.name || 'A client'
    const events = []

    ;(uploadLogs || []).forEach(l => {
      events.push({
        color: 'var(--text3)',
        title: `${l.details?.count || ''} file${l.details?.count !== 1 ? 's' : ''} uploaded${l.details?.folder ? ` to ${l.details.folder}` : ''}`,
        subtitle: clientName(l.client_id),
        time: l.created_at
      })
    })

    // Group approvals by client + same calendar day
    const approvalGroups = {}
    ;(approvedItems || []).forEach(r => {
      const day = r.reviewed_at.slice(0, 10)
      const key = `${r.client_id}::${day}`
      if (!approvalGroups[key]) approvalGroups[key] = { client_id: r.client_id, count: 0, latest: r.reviewed_at }
      approvalGroups[key].count++
      if (r.reviewed_at > approvalGroups[key].latest) approvalGroups[key].latest = r.reviewed_at
    })
    Object.values(approvalGroups).forEach(g => {
      events.push({
        color: 'var(--teal)',
        title: `${g.count} file${g.count !== 1 ? 's' : ''} approved`,
        subtitle: clientName(g.client_id),
        time: g.latest
      })
    })

    ;(commentRows || []).forEach(r => {
      const fileName = r.file_path.split('/').pop()
      events.push({
        color: '#F0997B',
        title: r.sender_role === 'admin' ? `You replied on ${fileName}` : `Revision note on ${fileName}`,
        subtitle: r.sender_role === 'admin' ? clientName(r.client_id) : `${clientName(r.client_id)} · awaiting your reply`,
        time: r.created_at
      })
    })

    ;(sentCycles || []).forEach(c => {
      events.push({
        color: 'var(--gold-light)',
        title: `${c.folder_label || 'Delivery'} sent for review`,
        subtitle: clientName(c.client_id),
        time: c.sent_at
      })
    })

    events.sort((a, b) => new Date(b.time) - new Date(a.time))
    setActivityFeed(events.slice(0, 15).map(e => ({ ...e, relativeTime: relativeTime(e.time) })))
    setActivityLoading(false)
  }

  async function removeTeamMember(member) {
    if (member.role === 'admin') return showToast('Cannot remove admin accounts from here')
    const confirmed = window.confirm(`Remove portal access for ${member.email || 'this user'}? This deletes their login entirely — they'll need to be re-invited to regain access.`)
    if (!confirmed) return
    const { data, error } = await supabase.functions.invoke('delete-user', {
      body: { user_id: member.user_id }
    })
    if (error || data?.error) {
      let message = 'Failed to remove user.'
      try {
        const body = await error?.context?.json()
        if (body?.error) message = body.error
      } catch {}
      if (data?.error) message = data.error
      showToast(message)
      return
    }
    await supabase.from('user_roles').delete().eq('id', member.id)
    await loadTeam()
    showToast('Portal access removed')
  }

  async function loadAuditLogs() {
    setLoadingLogs(true)
    const { data } = await supabase
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100)
    if (data) setAuditLogs(data)
    setLoadingLogs(false)
  }

  async function loadComments() {
    setLoadingComments(true)
    const { data } = await supabase
      .from('file_comments')
      .select('*, clients(name, primary_color)')
      .eq('resolved', false)
      .order('created_at', { ascending: false })
    if (data) setComments(data)
    setLoadingComments(false)
  }

  async function dismissComment(comment) {
    // Marks resolved rather than deleting: the note stays on its delivery,
    // it just drops off this "needs attention" queue. Review state lives on
    // the delivery's items, so dismissing a note does not change it.
    await supabase.from('file_comments').update({ resolved: true }).eq('id', comment.id)
    setComments(prev => prev.filter(c => c.id !== comment.id))
  }

  async function loadTrackedLinks() {
    setLoadingLinks(true)
    const { data: links } = await supabase
      .from('tracked_links')
      .select('*, clients(name)')
      .order('created_at', { ascending: false })
    const { data: clickRows } = await supabase.from('link_clicks').select('link_id').eq('is_bot', false)
    const clickCounts = {}
    ;(clickRows || []).forEach(r => { clickCounts[r.link_id] = (clickCounts[r.link_id] || 0) + 1 })
    setTrackedLinks((links || []).map(l => ({ ...l, clickCount: clickCounts[l.id] || 0 })))
    setLoadingLinks(false)
  }

  async function createTrackedLink() {
    if (!newLink.client_id || !newLink.slug || !newLink.destination_url) {
      return showToast('Client, slug, and destination URL are all required')
    }
    setSavingLink(true)
    const cleanSlug = newLink.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
    const { error } = await supabase.from('tracked_links').insert({
      client_id: newLink.client_id,
      slug: cleanSlug,
      destination_url: newLink.destination_url.trim(),
      label: newLink.label.trim() || null,
      platform: newLink.platform || null
    })
    if (error) {
      showToast(error.code === '23505' ? 'That slug is already taken — try another' : 'Could not create link')
    } else {
      setNewLink({ client_id: '', slug: '', destination_url: '', label: '', platform: '' })
      await loadTrackedLinks()
      try {
        await navigator.clipboard.writeText(`https://linkquick.org/go/${cleanSlug}`)
        showToast('Link created and copied!')
      } catch {
        showToast('Link created!')
      }
    }
    setSavingLink(false)
  }

  function startEditingLink(link) {
    setEditingLink({
      id: link.id,
      originalSlug: link.slug,
      slug: link.slug,
      destination_url: link.destination_url,
      label: link.label || '',
      platform: link.platform || ''
    })
  }

  async function saveEditedLink() {
    if (!editingLink.slug || !editingLink.destination_url) {
      return showToast('Slug and destination URL are both required')
    }
    const cleanSlug = editingLink.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
    const slugChanged = cleanSlug !== editingLink.originalSlug
    if (slugChanged && !window.confirm(
      `You're changing this link's actual URL from /go/${editingLink.originalSlug} to /go/${cleanSlug}. ` +
      `If the old link is already pasted anywhere live (a caption, a bio, a post), it will stop working the moment you save. Continue?`
    )) {
      return
    }
    setSavingLinkEdit(true)
    const { error } = await supabase.from('tracked_links').update({
      slug: cleanSlug,
      destination_url: editingLink.destination_url.trim(),
      label: editingLink.label.trim() || null,
      platform: editingLink.platform || null
    }).eq('id', editingLink.id)
    if (error) {
      showToast(error.code === '23505' ? 'That slug is already taken — try another' : 'Could not save changes')
    } else {
      setEditingLink(null)
      await loadTrackedLinks()
      showToast('Link updated!')
    }
    setSavingLinkEdit(false)
  }

  async function deleteTrackedLink(link) {
    if (!window.confirm(`Delete this link? Existing click history for "${link.label || link.slug}" will be lost.`)) return
    await supabase.from('tracked_links').delete().eq('id', link.id)
    setTrackedLinks(prev => prev.filter(l => l.id !== link.id))
  }

  async function copyTrackedLink(link) {
    // Domain hardcoded here since tracked_links has no domain field of its
    // own — update this if the short-link domain ever changes.
    const fullUrl = `https://linkquick.org/go/${link.slug}`
    try {
      await navigator.clipboard.writeText(fullUrl)
      showToast('Link copied!')
    } catch (err) {
      showToast('Could not copy — try selecting it manually')
    }
  }

  function showToast(msg) {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  async function resyncFiles(client) {
    setResyncing(p => ({ ...p, [client.id]: true }))
    const { assetCount, contentCount } = await reconcileClientCounts(client.id, client.name)
    await loadUserContext()
    showToast(`${client.name} resynced — ${assetCount} assets, ${contentCount} content files`)
    setResyncing(p => ({ ...p, [client.id]: false }))
  }

  async function onboardClient() {
    if (!newClient.name.trim()) return
    setSaving(true)
    const slug = newClient.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const { data: clientData, error: clientError } = await supabase.from('clients').insert({
      name: newClient.name.trim(),
      slug,
      primary_color: newClient.primary_color,
      secondary_color: newClient.secondary_color,
      active: true
    }).select().single()
    if (clientError) {
      showToast('Failed to create client.')
      setSaving(false)
      return
    }
    if (newMember.email) {
      const password = newMember.password || generatePassword()
      const { data, error } = await supabase.functions.invoke('create-user', {
        body: {
          email: newMember.email,
          password,
          client_id: clientData.id,
          role: clientPortalRole
        }
      })
      if (error || data?.error) {
        let message = 'Client created but user account failed. Add manually.'
        try {
          const body = await error?.context?.json()
          if (body?.error) message = `Client created, but: ${body.error}`
        } catch {}
        if (data?.error) message = `Client created, but: ${data.error}`
        showToast(message)
        setSaving(false)
        return
      }
      await apiFetch('/api/send-email', {
        method: 'POST',
        body: JSON.stringify({
          type: 'welcome',
          clientName: newClient.name.trim(),
          recipientEmail: newMember.email
        })
      })
    }
    setNewClient({ name: '', primary_color: '#D3C9A7', secondary_color: '#2B2B2E' })
    setNewMember({ email: '', password: '', client_id: '', role: 'member' })
    setClientPortalRole('member')
    await loadUserContext()
    await loadTeam()
    showToast('Client onboarded!')
    setSaving(false)
  }

  async function saveClientBranding() {
    if (!editingClient) return
    const footage = (editingClient.footage_upload_url || '').trim()
    if (footage && !/^https:\/\/(www\.)?dropbox\.com\//.test(footage)) {
      showToast('Footage upload link must be a Dropbox link (https://www.dropbox.com/...)')
      return
    }
    const mcLink = (editingClient.metricool_connect_url || '').trim()
    if (mcLink && !/^https:\/\//.test(mcLink)) {
      showToast('Metricool connect link must start with https://')
      return
    }
    const numIn = (v, lo, hi, dflt) => {
      if (v === '' || v === null || v === undefined) return dflt
      const n = Math.round(Number(v))
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
    }
    setSaving(true)
    const cleanedCadenceTargets = editingClient.cadence_targets
      ? Object.fromEntries(Object.entries(editingClient.cadence_targets).filter(([, v]) => v !== undefined && v !== null))
      : null
    const saveResult = await updateClientBranding(editingClient.id, {
      name: editingClient.name,
      primary_color: editingClient.primary_color,
      secondary_color: editingClient.secondary_color,
      notification_email: editingClient.notification_email || null,
      retainer_start_date: editingClient.retainer_start_date || null,
      delivery_start_date: editingClient.delivery_start_date || null,
      account_manager_id: editingClient.account_manager_id || null,
      cover_url: editingClient.cover_url || null,
      service_tier: editingClient.service_tier || null,
      mission_statement: editingClient.mission_statement || null,
      brand_pillars: editingClient.brand_pillars || null,
      cadence_targets: cleanedCadenceTargets && Object.keys(cleanedCadenceTargets).length > 0 ? cleanedCadenceTargets : null,
      time_recovered_hours: editingClient.time_recovered_hours ?? null,
      time_recovered_value: editingClient.time_recovered_value ?? null,
      cost_avoidance_amount: editingClient.cost_avoidance_amount ?? null,
      cost_avoidance_label: editingClient.cost_avoidance_label || null,
      roi_show_time_hours: !!editingClient.roi_show_time_hours,
      roi_show_time_value: !!editingClient.roi_show_time_value,
      roi_show_cost_avoidance: !!editingClient.roi_show_cost_avoidance,
      primary_frame: editingClient.primary_frame || 'operations',
      delivery_mode: editingClient.delivery_mode === 'operational' ? 'operational' : 'publishing',
      metricool_blog_id: editingClient.metricool_blog_id ? Number(String(editingClient.metricool_blog_id).replace(/\D/g, '')) || null : null,
      producer_id: editingClient.producer_id || null,
      call_weekday: numIn(editingClient.call_weekday, 1, 7, null),
      call_time: editingClient.call_time ? String(editingClient.call_time).slice(0, 5) : null,
      call_timezone: editingClient.call_timezone || 'America/New_York',
      billing_day: numIn(editingClient.billing_day, 1, 28, null),
      edit_window_days: numIn(editingClient.edit_window_days, 0, 14, 3),
      review_window_days: numIn(editingClient.review_window_days, 0, 14, 4),
      footage_upload_url: footage || null,
      metricool_connect_url: (editingClient.metricool_connect_url || '').trim() || null,
      paid_at: editingClient.paid_at || null,
    })
    if (saveResult?.error) {
      setSaving(false)
      showToast('Could not save: ' + saveResult.error.message)
      return
    }
    setEditingClient(null)
    showToast('Branding saved!')
    setSaving(false)
  }

  // Deletes a delivery through the same route the delivery page uses, so its
  // comments go with it. Scheduled posts in Metricool are not touched.
  async function clearCycle(cycle, client) {
    const confirmed = window.confirm(`Delete the delivery "${cycle.folder_label || 'Untitled'}" for ${client.name}? The client will no longer see it. Scheduled posts stay scheduled.`)
    if (!confirmed) return
    setSettingStatus(true)
    const res = await apiFetch('/api/delivery', { method: 'POST', body: JSON.stringify({ cycleId: cycle.id, action: 'cancel' }) })
    if (!res.ok) { setSettingStatus(false); return showToast('Could not delete the delivery') }
    await loadCyclesByClient()
    setBreakerOpenCycle(null)
    showToast(`Delivery removed for ${client.name}`)
    setSettingStatus(false)
  }

  const commentsByClient = comments.reduce((acc, c) => {
    const name = c.clients?.name || 'Unknown'
    if (!acc[name]) acc[name] = { color: c.clients?.primary_color, items: [] }
    acc[name].items.push(c)
    return acc
  }, {})

  return (
    <div className={styles.page}>
      <style>{`
        @keyframes gmmStageSweep {
          0%   { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
        @keyframes gmmStagePulse {
          0%, 100% { box-shadow: 0 0 4px 0 var(--gmm-pulse); }
          50%      { box-shadow: 0 0 11px 1px var(--gmm-pulse); }
        }
      `}</style>

      <div className={styles.header}>
        <h1 className={styles.title}>Admin Panel</h1>
        <p className={styles.sub}>Manage clients, branding, and team access</p>
      </div>

      <div className={styles.tabs}>
        {['clients','team','revisions','links','audit'].map(t => (
          <button
            key={t}
            className={`${styles.tab} ${tab === t ? styles.tabActive : ''}`}
            onClick={() => {
              setTab(t)
              if (t === 'audit') loadAuditLogs()
              if (t === 'revisions') loadComments()
              if (t === 'links') loadTrackedLinks()
            }}
          >
            {t === 'clients' ? 'Clients' : t === 'team' ? 'Team Members' : t === 'revisions' ? 'Revisions' : t === 'links' ? 'Links' : 'Audit Log'}
          </button>
        ))}
      </div>

      {tab === 'clients' && (
        <>
        <div className={styles.adminLayout}>
          <div>
            <div className={styles.sectionLabel}>Active Clients ({allClients.length})</div>
            <div className={styles.clientGrid}>
              {allClients.map(c => (
                <div
                  key={c.id}
                  className={styles.clientCard}
                  style={(cyclesByClient[c.id] || []).some(cy => cy.effectiveStage === 'in_review' || cy.effectiveStage === 'revisions') ? {
                    boxShadow: `0 0 40px 2px ${c.primary_color}44`,
                    border: `1px solid ${c.primary_color}55`
                  } : undefined}
                >
                  <div className={styles.clientCardMain}>
                    <div className={styles.clientSwatch} style={{ background: c.primary_color }} />
                    <div className={styles.clientInfo}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div className={styles.clientName}>{c.name}</div>
                      </div>
                      <div className={styles.clientSlug}>/{c.slug}</div>
                      {(() => {
                        const plan = weekRows[c.id]
                        if (!plan) return null
                        return (
                          <div style={{ fontSize: '11px', marginTop: '4px', color: plan.status === 'active' ? 'var(--text3)' : 'var(--gold-light)' }}>{plan.chip}</div>
                        )
                      })()}
                      {(() => {
                        const plan = weekRows[c.id]
                        const callItem = plan?.items.find(i => i.kind === 'call')
                        if (!callItem) return null
                        return (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginTop: '8px', background: 'var(--gold-bg)', border: '0.5px solid rgba(211,201,167,0.35)', borderRadius: '20px', padding: '3px 4px 3px 12px', fontSize: '11px', color: 'var(--gold-light)' }}>
                            Quarterly call due by {plan.quarter?.endsLabel}
                            <button
                              onClick={() => markCallBooked(c)}
                              style={{ background: 'transparent', border: '0.5px solid var(--gold-light)', color: 'var(--gold-light)', borderRadius: '20px', padding: '2px 10px', fontSize: '11px', cursor: 'pointer' }}
                            >
                              Mark booked
                            </button>
                          </div>
                        )
                      })()}
                      {(() => {
                        const clientCycles = cyclesByClient[c.id] || []
                        if (clientCycles.length === 0) {
                          return <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '8px' }}>No open delivery</div>
                        }
                        const stageColor = { uploaded: 'var(--teal)', in_review: 'var(--gold-light)', revisions: '#F0997B', approved: 'var(--teal)' }
                        const urgency = { revisions: 0, in_review: 1, approved: 2, uploaded: 3 }
                        const mostUrgent = [...clientCycles].sort((a, b) => urgency[a.effectiveStage] - urgency[b.effectiveStage])[0]
                        return (
                          <div
                            onClick={() => setTrackerOpen(trackerOpen === c.id ? null : c.id)}
                            style={{ display: 'flex', alignItems: 'center', gap: '7px', marginTop: '8px', cursor: 'pointer' }}
                          >
                            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: stageColor[mostUrgent.effectiveStage] }} />
                            <span style={{ fontSize: '11px', color: 'var(--text2)' }}>
                              {clientCycles.length} open deliver{clientCycles.length !== 1 ? 'ies' : 'y'}
                            </span>
                            <span style={{ fontSize: '11px', color: 'var(--text3)' }}>· click to view</span>
                          </div>
                        )
                      })()}
                    </div>
                    <div className={styles.clientActions} style={{ flexDirection: 'row', gap: '6px' }}>
                      <button
                        className={styles.editBtn}
                        onClick={() => setTrackerOpen(trackerOpen === c.id ? null : c.id)}
                        title="View and control production status"
                        style={trackerOpen === c.id ? { color: 'var(--gold-light)' } : undefined}
                      >
                        <i className="ti ti-chart-bar" aria-hidden="true" /> Tracker
                      </button>
                      <button
                        className={styles.editBtn}
                        onClick={() => resyncFiles(c)}
                        disabled={resyncing[c.id]}
                        title="Recount files from Dropbox after manual changes"
                      >
                        <i className={`ti ti-refresh${resyncing[c.id] ? ' spin' : ''}`} aria-hidden="true" /> {resyncing[c.id] ? 'Resyncing...' : 'Resync Files'}
                      </button>
                      <button
                        className={styles.editBtn}
                        onClick={() => { switchClient(c.id); navigate('/content-bank') }}
                        title="Open this client's Content Bank to build and send a delivery"
                      >
                        <i className="ti ti-send" aria-hidden="true" /> Content Bank
                      </button>
                      <button className={styles.editBtn} onClick={async () => {
                        // Clicking Edit on the open client closes the panel (same as Cancel).
                        if (editingClient && editingClient.id === c.id) { setEditingClient(null); return }
                        setEditingClient({...c})
                        const { data } = await supabase.from('clients').select('delivery_start_date').eq('id', c.id).single()
                        if (data) setEditingClient(p => p && p.id === c.id ? { ...p, delivery_start_date: data.delivery_start_date } : p)
                      }}>
                        {editingClient && editingClient.id === c.id
                          ? <><i className="ti ti-x" aria-hidden="true" /> Close</>
                          : <><i className="ti ti-pencil" aria-hidden="true" /> Edit</>}
                      </button>
                    </div>
                  </div>

                  {trackerOpen === c.id && (() => {
                    const clientCycles = cyclesByClient[c.id] || []
                    const stageMeta = {
                      uploaded: { label: 'Uploaded', color: 'var(--teal)' },
                      in_review: { label: 'In review', color: 'var(--gold-light)' },
                      revisions: { label: 'Revisions', color: '#F0997B' },
                      approved: { label: 'Approved', color: 'var(--teal)' }
                    }
                    const stageOrder = ['uploaded', 'in_review', 'revisions', 'approved']

                    if (clientCycles.length === 0) {
                      return (
                        <div style={{ borderTop: '1px solid var(--border)', marginTop: '12px', paddingTop: '14px', fontSize: '12px', color: 'var(--text3)' }}>
                          No open delivery. Send one from the Content Bank.
                        </div>
                      )
                    }

                    return (
                      <div style={{ borderTop: '1px solid var(--border)', marginTop: '12px', paddingTop: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {clientCycles.map(cycle => {
                          const activeIdx = stageOrder.indexOf(cycle.effectiveStage)
                          const isOverridden = !!cycle.manual_override && cycle.manual_override !== cycle.derivedStage
                          const days = cycle.sent_at ? Math.floor((Date.now() - new Date(cycle.sent_at).getTime()) / (1000 * 60 * 60 * 24)) : null
                          const dueOverdue = cycle.due_date && cycle.effectiveStage !== 'approved' && new Date(cycle.due_date + 'T23:59:59') < new Date()

                          return (
                            <div key={cycle.id} style={{ background: 'var(--surface2)', border: '0.5px solid var(--border)', borderRadius: '9px', padding: '12px 14px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                <div style={{ minWidth: '110px' }}>
                                  <div style={{ fontSize: '12px', color: 'var(--text1)', fontWeight: '500' }}>{cycle.folder_label || 'Untitled cycle'}</div>
                                  {isOverridden && (
                                    <div style={{ fontSize: '10px', color: 'var(--gold-light)', marginTop: '2px' }}>manually overridden</div>
                                  )}
                                </div>

                                <div style={{ display: 'flex', alignItems: 'center', gap: '3px', width: '150px', flexShrink: 0 }}>
                                  {stageOrder.map((key, i) => {
                                    const s = stageMeta[key]
                                    const filled = activeIdx >= i && activeIdx !== -1
                                    const isActive = activeIdx === i
                                    return (
                                      <span key={key} style={{
                                        height: '4px', flex: '1 1 0', minWidth: 0,
                                        borderRadius: i === 0 ? '2px 0 0 2px' : i === stageOrder.length - 1 ? '0 2px 2px 0' : 0,
                                        background: isActive
                                          ? `linear-gradient(90deg, ${s.color} 0%, ${s.color} 38%, rgba(255,255,255,0.65) 50%, ${s.color} 62%, ${s.color} 100%)`
                                          : filled ? s.color : 'var(--border)',
                                        backgroundSize: isActive ? '220% 100%' : '100% 100%',
                                        animation: isActive ? 'gmmStageSweep 2.4s linear infinite, gmmStagePulse 2.4s ease-in-out infinite' : 'none',
                                        '--gmm-pulse': s.color
                                      }} />
                                    )
                                  })}
                                </div>
                                <span style={{ fontSize: '11px', color: stageMeta[cycle.effectiveStage]?.color, whiteSpace: 'nowrap' }}>
                                  {stageMeta[cycle.effectiveStage]?.label}{days !== null ? ` · ${days}d` : ''}
                                </span>

                                {cycle.due_date && (
                                  <span style={{ fontSize: '11px', color: dueOverdue ? '#F0997B' : 'var(--text3)', whiteSpace: 'nowrap' }}>
                                    {dueOverdue ? 'Overdue' : 'Due'} {new Date(cycle.due_date + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                                  </span>
                                )}

                                <div style={{ display: 'flex', gap: '6px', marginLeft: 'auto' }}>
                                  <button
                                    className={styles.editBtn}
                                    onClick={() => { switchClient(c.id); navigate('/delivery/' + cycle.id) }}
                                    style={{ whiteSpace: 'nowrap', color: 'var(--gold-light)' }}
                                  >
                                    Open delivery <i className="ti ti-arrow-right" aria-hidden="true" />
                                  </button>
                                  <button
                                    className={styles.editBtn}
                                    onClick={() => setBreakerOpenCycle(breakerOpenCycle === cycle.id ? null : cycle.id)}
                                    title="Manual controls — rare, for cases decided outside the portal"
                                    style={breakerOpenCycle === cycle.id ? { color: 'var(--gold-light)' } : undefined}
                                  >
                                    <i className="ti ti-adjustments" aria-hidden="true" /> Manual
                                  </button>
                                </div>
                              </div>

                              {breakerOpenCycle === cycle.id && (
                                <div style={{ borderTop: '0.5px solid var(--border)', marginTop: '12px', paddingTop: '12px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                    <button
                                      className="btn"
                                      style={{ fontSize: '12px', color: '#F0997B' }}
                                      onClick={() => clearCycle(cycle, c)}
                                    >
                                      Delete Delivery
                                    </button>
                                    <button
                                      className="btn"
                                      style={{ fontSize: '12px', opacity: 0.5 }}
                                      onClick={() => showToast('Nudge is coming soon')}
                                      title="Coming soon — sends the client a reminder about this cycle"
                                    >
                                      Nudge Client
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )
                  })()}

                  {editingClient?.id === c.id && (
                    <div style={{ borderTop: '1px solid var(--border)', marginTop: '12px', paddingTop: '16px' }}>
                      <div className={styles.formGrid}>
                        <div className={styles.field}>
                          <label className={styles.label}>Client Name</label>
                          <input className={styles.input} value={editingClient.name} onChange={e => setEditingClient(p => ({...p, name: e.target.value}))} />
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Notification Email</label>
                          <input
                            className={styles.input}
                            type="email"
                            value={editingClient.notification_email || ''}
                            onChange={e => setEditingClient(p => ({...p, notification_email: e.target.value}))}
                            placeholder="client@example.com"
                          />
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Onboard date</label>
                          <input
                            className={styles.input}
                            type="date"
                            value={editingClient.retainer_start_date || ''}
                            onChange={e => setEditingClient(p => ({...p, retainer_start_date: e.target.value || null}))}
                          />
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>Set once at signing. Starts the client's 12-week quarters.</div>
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Delivery week 1</label>
                          <input
                            className={styles.input}
                            type="date"
                            value={editingClient.delivery_start_date || ''}
                            onChange={e => setEditingClient(p => ({...p, delivery_start_date: e.target.value || null}))}
                          />
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>Starts the weekly rhythm: review weeks 1 and 3. The monthly report goes out the first Monday of each month. Leave blank while onboarding. No reports or reminders until it is set.</div>
                          {previewText && <div style={{ fontSize: '12px', color: 'var(--gold-light)', marginTop: '6px' }}>{previewText}</div>}
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Account manager</label>
                          <select
                            className={styles.input}
                            value={editingClient.account_manager_id || ''}
                            onChange={e => setEditingClient(p => ({...p, account_manager_id: e.target.value || null}))}
                          >
                            <option value="">Not assigned (goes to admin)</option>
                            {teamMembers
                              .filter(m => (m.role === 'admin' || m.role === 'editor') && !m.client_id && m.user_id)
                              .filter((m, i, arr) => arr.findIndex(x => x.user_id === m.user_id) === i)
                              .map(m => (
                                <option key={m.user_id} value={m.user_id}>{m.email || m.user_id} ({m.role})</option>
                              ))}
                          </select>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>Gets this client's review reminders and report-ready emails. Admins are copied on every email. Everyone on the team can still open every client.</div>
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Service Tier</label>
                          <select
                            className={styles.input}
                            value={editingClient.service_tier || ''}
                            onChange={e => setEditingClient(p => ({...p, service_tier: e.target.value || null}))}
                          >
                            <option value="">Not set</option>
                            <option value="pulse">Pulse</option>
                            <option value="flagship">Flagship / Sprint</option>
                          </select>
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Footage upload link</label>
                          <input
                            className={styles.input}
                            placeholder="https://www.dropbox.com/request/..."
                            value={editingClient.footage_upload_url || ''}
                            onChange={e => setEditingClient(p => ({...p, footage_upload_url: e.target.value}))}
                          />
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>A Dropbox file request pointing at this client's uploads folder. When set, the client sees a "Send us footage" button on their Overview. Leave blank to hide it.</div>
                        </div>
                        {editingClient.service_tier === 'pulse' && (
                          <>
                            <div className={styles.field} style={{ gridColumn: '1 / -1', marginTop: '6px' }}>
                              <div style={{ fontSize: '12px', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--gold-light)' }}>Pulse calls</div>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Producer</label>
                              <select
                                className={styles.input}
                                value={editingClient.producer_id || ''}
                                onChange={e => setEditingClient(p => ({...p, producer_id: e.target.value || null}))}
                              >
                                <option value="">Not assigned</option>
                                {teamMembers
                              .filter(m => (m.role === 'admin' || m.role === 'editor') && !m.client_id && m.user_id)
                              .filter((m, i, arr) => arr.findIndex(x => x.user_id === m.user_id) === i)
                              .map(m => (
                                <option key={m.user_id} value={m.user_id}>{m.email || m.user_id} ({m.role})</option>
                              ))}
                              </select>
                              <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>Runs this client's recorded calls.</div>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Billing day of month</label>
                              <input
                                className={styles.input}
                                type="number" min="1" max="28"
                                value={editingClient.billing_day ?? ''}
                                onChange={e => setEditingClient(p => ({...p, billing_day: e.target.value}))}
                              />
                              <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>1 to 28. The next-month-of-calls email will go out a few days before.</div>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Standing call</label>
                              <div style={{ display: 'flex', gap: '8px' }}>
                                <select
                                  className={styles.input}
                                  value={editingClient.call_weekday ?? ''}
                                  onChange={e => setEditingClient(p => ({...p, call_weekday: e.target.value ? Number(e.target.value) : null}))}
                                >
                                  <option value="">Day</option>
                                  {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, i) => (
                                    <option key={d} value={i + 1}>{d}</option>
                                  ))}
                                </select>
                                <input
                                  className={styles.input}
                                  type="time"
                                  value={editingClient.call_time ? String(editingClient.call_time).slice(0, 5) : ''}
                                  onChange={e => setEditingClient(p => ({...p, call_time: e.target.value || null}))}
                                />
                              </div>
                              <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>Every two weeks, with one-off reschedules.</div>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Call time zone</label>
                              <select
                                className={styles.input}
                                value={editingClient.call_timezone || 'America/New_York'}
                                onChange={e => setEditingClient(p => ({...p, call_timezone: e.target.value}))}
                              >
                                {[...new Set(['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Europe/London', editingClient.call_timezone || 'America/New_York'])].map(tz => (
                                  <option key={tz} value={tz}>{tz.replace('_', ' ')}</option>
                                ))}
                              </select>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Days to edit after a call</label>
                              <input
                                className={styles.input}
                                type="number" min="0" max="14"
                                value={editingClient.edit_window_days ?? 3}
                                onChange={e => setEditingClient(p => ({...p, edit_window_days: e.target.value}))}
                              />
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Days for client review</label>
                              <input
                                className={styles.input}
                                type="number" min="0" max="14"
                                value={editingClient.review_window_days ?? 4}
                                onChange={e => setEditingClient(p => ({...p, review_window_days: e.target.value}))}
                              />
                              <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>
                                First post goes out on day {(Number(editingClient.edit_window_days ?? 3) || 0) + (Number(editingClient.review_window_days ?? 4) || 0) + 1} after each call.
                              </div>
                            </div>
                            <div className={styles.field} style={{ gridColumn: '1 / -1', marginTop: '6px' }}>
                              <div style={{ fontSize: '12px', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--gold-light)' }}>Onboarding</div>
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>First payment received</label>
                              <input
                                className={styles.input}
                                type="date"
                                value={editingClient.paid_at || ''}
                                onChange={e => setEditingClient(p => ({...p, paid_at: e.target.value || null}))}
                              />
                            </div>
                            <div className={styles.field}>
                              <label className={styles.label}>Metricool connect link</label>
                              <input
                                className={styles.input}
                                placeholder="https://..."
                                value={editingClient.metricool_connect_url || ''}
                                onChange={e => setEditingClient(p => ({...p, metricool_connect_url: e.target.value}))}
                              />
                              <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '4px' }}>The link the client uses to connect their accounts. Shown in their welcome wizard.</div>
                            </div>
                            <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                              <label className={styles.label}>Questionnaire</label>
                              {!intake ? (
                                <div style={{ fontSize: '12.5px', color: 'var(--text3)' }}>Loading...</div>
                              ) : intake.submittedAt ? (
                                <div style={{ fontSize: '12.5px', color: 'var(--text2)' }}>
                                  Submitted {new Date(intake.submittedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.{' '}
                                  <button type="button" className={styles.editBtn} onClick={() => setShowIntake(v => !v)}>{showIntake ? 'Hide answers' : 'View answers'}</button>
                                </div>
                              ) : (
                                <div style={{ fontSize: '12.5px', color: 'var(--text3)' }}>
                                  {Object.values(intake.answers || {}).some(Boolean)
                                    ? `In progress: ${intake.questions.filter(q => (intake.answers || {})[q.key]).length} of ${intake.questions.length} answered.`
                                    : 'Not started. The client sees it on their first login.'}
                                  {' '}{Object.values(intake.answers || {}).some(Boolean) && (
                                    <button type="button" className={styles.editBtn} onClick={() => setShowIntake(v => !v)}>{showIntake ? 'Hide answers' : 'View answers so far'}</button>
                                  )}
                                </div>
                              )}
                              {showIntake && intake && (
                                <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                  {intake.questions.map((q, i) => (
                                    <div key={q.key} style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '8px', padding: '10px 12px' }}>
                                      <div style={{ fontSize: '11.5px', color: 'var(--text3)', marginBottom: '4px' }}>{i + 1}. {q.label}</div>
                                      <div style={{ fontSize: '13px', color: 'var(--text1)', whiteSpace: 'pre-wrap' }}>{(intake.answers || {})[q.key] || '(no answer)'}</div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </>
                        )}
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Mission Statement</label>
                          <textarea
                            className={styles.input}
                            rows={2}
                            style={{ resize: 'vertical' }}
                            value={editingClient.mission_statement || ''}
                            onChange={e => setEditingClient(p => ({...p, mission_statement: e.target.value}))}
                            placeholder="Pull a real line from their strategy playbook — shows on their Overview banner"
                          />
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Brand Pillars</label>
                          <input
                            className={styles.input}
                            value={editingClient.brand_pillars || ''}
                            onChange={e => setEditingClient(p => ({...p, brand_pillars: e.target.value}))}
                            placeholder="Comma-separated, e.g. Authentic, Strategic, Approachable, Consistent"
                          />
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Cadence Targets (posts/week, per platform)</label>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
                            {['facebook', 'instagram', 'linkedin', 'youtube', 'tiktok'].map(platform => (
                              <div key={platform}>
                                <label style={{ fontSize: '11px', color: 'var(--text3)', textTransform: 'capitalize', display: 'block', marginBottom: '4px' }}>{platform}</label>
                                <input
                                  className={styles.input}
                                  type="number"
                                  min="0"
                                  step="0.5"
                                  value={editingClient.cadence_targets?.[platform] ?? ''}
                                  onChange={e => {
                                    const val = e.target.value
                                    setEditingClient(p => ({
                                      ...p,
                                      cadence_targets: { ...(p.cadence_targets || {}), [platform]: val === '' ? undefined : Number(val) }
                                    }))
                                  }}
                                  placeholder="0"
                                />
                              </div>
                            ))}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px' }}>Leave blank for platforms this client doesn't use — no card shows for those.</div>
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Portal Frame</label>
                          <div style={{ display: 'flex', gap: '10px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer', padding: '10px 14px', background: editingClient.primary_frame === 'credibility' ? 'var(--surface3)' : 'transparent', border: '0.5px solid var(--border)', borderRadius: '8px' }}>
                              <input
                                type="radio"
                                name="primary_frame"
                                checked={editingClient.primary_frame === 'credibility'}
                                onChange={() => setEditingClient(p => ({...p, primary_frame: 'credibility'}))}
                              />
                              Credibility — leads with reach, library growth, and presence milestones
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer', padding: '10px 14px', background: editingClient.primary_frame !== 'credibility' ? 'var(--surface3)' : 'transparent', border: '0.5px solid var(--border)', borderRadius: '8px' }}>
                              <input
                                type="radio"
                                name="primary_frame"
                                checked={editingClient.primary_frame !== 'credibility'}
                                onChange={() => setEditingClient(p => ({...p, primary_frame: 'operations'}))}
                              />
                              Operations — leads with time recovered and cost avoidance
                            </label>
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px' }}>Changes which Overview layout this client sees. Credibility fits person-led brands where content builds an individual's standing. Operations fits teams where content supports an existing marketing function.</div>
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Metricool Brand ID</label>
                          <input
                            className={styles.input}
                            inputMode="numeric"
                            value={editingClient.metricool_blog_id ?? ''}
                            onChange={e => setEditingClient(p => ({...p, metricool_blog_id: e.target.value.replace(/\D/g, '')}))}
                            placeholder="e.g. 6995371"
                          />
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px' }}>The blogId number in the address bar when this brand is open in Metricool. Connects scheduling, the calendar and metrics. Leave blank to disconnect. The brand must be under the portal's Metricool account.</div>
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>Delivery Mode</label>
                          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer', padding: '10px 14px', background: editingClient.delivery_mode !== 'operational' ? 'var(--surface3)' : 'transparent', border: '0.5px solid var(--border)', borderRadius: '8px' }}>
                              <input
                                type="radio"
                                name="delivery_mode"
                                checked={editingClient.delivery_mode !== 'operational'}
                                onChange={() => setEditingClient(p => ({...p, delivery_mode: 'publishing'}))}
                              />
                              Publishing — we schedule their posts
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer', padding: '10px 14px', background: editingClient.delivery_mode === 'operational' ? 'var(--surface3)' : 'transparent', border: '0.5px solid var(--border)', borderRadius: '8px' }}>
                              <input
                                type="radio"
                                name="delivery_mode"
                                checked={editingClient.delivery_mode === 'operational'}
                                onChange={() => setEditingClient(p => ({...p, delivery_mode: 'operational'}))}
                              />
                              Delivery — we send files for review, they publish
                            </label>
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px' }}>Changes what the Content Bank does for this client: scheduling posts, or picking files to send for review.</div>
                        </div>
                        <div className={styles.field} style={{ gridColumn: '1 / -1' }}>
                          <label className={styles.label}>ROI Baselines (captured once at onboarding, restated quarterly)</label>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
                            <div>
                              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Time recovered (hrs/mo)</label>
                              <input
                                className={styles.input}
                                type="number" min="0" step="0.5"
                                value={editingClient.time_recovered_hours ?? ''}
                                onChange={e => setEditingClient(p => ({...p, time_recovered_hours: e.target.value === '' ? null : Number(e.target.value)}))}
                                placeholder="0"
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Their hourly value ($)</label>
                              <input
                                className={styles.input}
                                type="number" min="0" step="1"
                                value={editingClient.time_recovered_value ?? ''}
                                onChange={e => setEditingClient(p => ({...p, time_recovered_value: e.target.value === '' ? null : Number(e.target.value)}))}
                                placeholder="0"
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Cost avoidance ($/mo)</label>
                              <input
                                className={styles.input}
                                type="number" min="0" step="1"
                                value={editingClient.cost_avoidance_amount ?? ''}
                                onChange={e => setEditingClient(p => ({...p, cost_avoidance_amount: e.target.value === '' ? null : Number(e.target.value)}))}
                                placeholder="0"
                              />
                            </div>
                            <div>
                              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>What it replaces</label>
                              <input
                                className={styles.input}
                                value={editingClient.cost_avoidance_label || ''}
                                onChange={e => setEditingClient(p => ({...p, cost_avoidance_label: e.target.value}))}
                                placeholder="e.g. content team scaling"
                              />
                            </div>
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px', marginBottom: '12px' }}>Leave any field blank to keep it internal — none of these fields alone make anything client-visible.</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '18px', padding: '12px', background: 'var(--surface3)', borderRadius: '8px' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={!!editingClient.roi_show_time_hours}
                                onChange={e => setEditingClient(p => ({...p, roi_show_time_hours: e.target.checked}))}
                              />
                              Show hours saved
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={!!editingClient.roi_show_time_value}
                                onChange={e => setEditingClient(p => ({...p, roi_show_time_value: e.target.checked}))}
                              />
                              Show dollar value of time
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '13px', color: 'var(--text2)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={!!editingClient.roi_show_cost_avoidance}
                                onChange={e => setEditingClient(p => ({...p, roi_show_cost_avoidance: e.target.checked}))}
                              />
                              Show cost avoidance
                            </label>
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '6px' }}>
                            Each is off by default — nothing shows to this client on Metrics, Overview, or in reports until you turn it on here, even if a number's already entered above.
                          </div>
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Primary Accent</label>
                          <div className={styles.colorRow}>
                            <input type="color" className={styles.colorPicker} value={editingClient.primary_color} onChange={e => setEditingClient(p => ({...p, primary_color: e.target.value}))} />
                            <input className={styles.input} value={editingClient.primary_color} onChange={e => setEditingClient(p => ({...p, primary_color: e.target.value}))} />
                          </div>
                        </div>
                        <div className={styles.field}>
                          <label className={styles.label}>Secondary Accent</label>
                          <div className={styles.colorRow}>
                            <input type="color" className={styles.colorPicker} value={editingClient.secondary_color} onChange={e => setEditingClient(p => ({...p, secondary_color: e.target.value}))} />
                            <input className={styles.input} value={editingClient.secondary_color} onChange={e => setEditingClient(p => ({...p, secondary_color: e.target.value}))} />
                          </div>
                        </div>
                      </div>

                      {/* Existing team members for this client */}
                      {teamMembers.filter(m => m.client_id === editingClient.id).length > 0 && (
                        <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', marginTop: '4px' }}>
                          <div style={{ fontSize: '12px', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.09em', color: 'var(--text3)', marginBottom: '10px' }}>Current Portal Access</div>
                          {teamMembers.filter(m => m.client_id === editingClient.id).map(m => (
                            <div key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                              <i className="ti ti-user" style={{ fontSize: '14px', color: 'var(--text3)' }} />
                              <div style={{ flex: 1 }}>
                                <div style={{ fontSize: '13px', color: 'var(--text)' }}>{m.email || 'No email on file'}</div>
                              </div>
                              <span style={{ fontSize: '11px', color: 'var(--text3)', marginRight: '4px' }}>
                                {m.role === 'viewer' ? 'Viewer' : 'Approver'}
                              </span>
                              <button
                                className={styles.editBtn}
                                onClick={() => removeTeamMember(m)}
                                title="Remove portal access"
                                style={{ color: 'var(--coral, #e0845a)', fontSize: '12px' }}
                              >
                                <i className="ti ti-trash" /> Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Add another team member */}
                      <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', marginTop: '4px' }}>
                        <div style={{ fontSize: '12px', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.09em', color: 'var(--text3)', marginBottom: '12px' }}>
                          {teamMembers.filter(m => m.client_id === editingClient.id).length > 0 ? 'Add Another Team Member' : 'Portal Access'}
                        </div>
                        <div className={styles.formGrid}>
                          <div className={styles.field}>
                            <label className={styles.label}>Login Email</label>
                            <input
                              className={styles.input}
                              type="email"
                              value={newMember.email}
                              onChange={e => setNewMember(p => ({...p, email: e.target.value}))}
                              placeholder="teammate@example.com"
                            />
                          </div>
                          <div className={styles.field}>
                            <label className={styles.label}>Temporary Password</label>
                            <input
                              className={styles.input}
                              type="password"
                              value={newMember.password}
                              onChange={e => setNewMember(p => ({...p, password: e.target.value}))}
                              placeholder="Leave blank to auto-generate"
                            />
                          </div>
                          <div className={styles.field}>
                            <label className={styles.label}>Role</label>
                            <select
                              className={styles.input}
                              value={clientPortalRole}
                              onChange={e => setClientPortalRole(e.target.value)}
                            >
                              <option value="member">Approver — can review, approve files, and comment</option>
                              <option value="viewer">Viewer — can view everything and comment, can't approve</option>
                            </select>
                          </div>
                        </div>
                        <button
                          className="btn btn-gold"
                          style={{ fontSize: '12px' }}
                          onClick={async () => {
                            if (!newMember.email) return showToast('Enter an email')
                            setSaving(true)
                            const password = newMember.password || generatePassword()
                            const { data, error } = await supabase.functions.invoke('create-user', {
                              body: { email: newMember.email, password, client_id: editingClient.id, role: clientPortalRole }
                            })
                            if (error) {
                              let message = 'Failed to create user.'
                              try {
                                const body = await error.context?.json()
                                if (body?.error) message = body.error
                              } catch {}
                              showToast(message)
                            } else if (data?.error) {
                              showToast(data.error)
                            } else {
                              await apiFetch('/api/send-email', {
                                method: 'POST',
                                body: JSON.stringify({
                                  type: 'welcome',
                                  clientName: editingClient.name,
                                  recipientEmail: newMember.email
                                })
                              })
                              showToast('Portal access created — welcome email sent!')
                              setNewMember({ email: '', password: '', client_id: '', role: 'member' })
                              setClientPortalRole('member')
                              await loadTeam()
                            }
                            setSaving(false)
                          }}
                          disabled={saving}
                        >
                          <i className="ti ti-user-plus" aria-hidden="true" /> Add Portal Access
                        </button>
                      </div>

                      <div className={styles.formActions}>
                        <button className="btn" onClick={() => setEditingClient(null)}>Cancel</button>
                        <button className="btn btn-gold" onClick={saveClientBranding} disabled={saving}>Save Branding</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className={styles.sectionLabel}>Onboard New Client</div>
            <div className={styles.formCard}>
              <div className={styles.field} style={{ marginBottom: '12px' }}>
                <label className={styles.label}>Client Name</label>
                <input className={styles.input} value={newClient.name} onChange={e => setNewClient(p => ({...p, name: e.target.value}))} placeholder="e.g. Acme Brand Co." />
              </div>
              <div className={styles.field} style={{ marginBottom: '12px' }}>
                <label className={styles.label}>Primary Accent</label>
                <div className={styles.colorRow}>
                  <input type="color" className={styles.colorPicker} value={newClient.primary_color} onChange={e => setNewClient(p => ({...p, primary_color: e.target.value}))} />
                  <input className={styles.input} value={newClient.primary_color} onChange={e => setNewClient(p => ({...p, primary_color: e.target.value}))} />
                </div>
              </div>
              <div className={styles.field} style={{ marginBottom: '12px' }}>
                <label className={styles.label}>Secondary Accent</label>
                <div className={styles.colorRow}>
                  <input type="color" className={styles.colorPicker} value={newClient.secondary_color} onChange={e => setNewClient(p => ({...p, secondary_color: e.target.value}))} />
                  <input className={styles.input} value={newClient.secondary_color} onChange={e => setNewClient(p => ({...p, secondary_color: e.target.value}))} />
                </div>
              </div>
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: '14px', marginBottom: '12px' }}>
                <div style={{ fontSize: '12px', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.09em', color: 'var(--text3)', marginBottom: '12px' }}>Portal Access</div>
                <div className={styles.field} style={{ marginBottom: '12px' }}>
                  <label className={styles.label}>Login Email</label>
                  <input
                    className={styles.input}
                    type="email"
                    value={newMember.email}
                    onChange={e => setNewMember(p => ({...p, email: e.target.value}))}
                    placeholder="client@example.com"
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.label}>Temporary Password</label>
                  <input
                    className={styles.input}
                    type="password"
                    value={newMember.password}
                    onChange={e => setNewMember(p => ({...p, password: e.target.value}))}
                    placeholder="Leave blank to auto-generate"
                  />
                </div>
                <div className={styles.field} style={{ marginTop: '12px' }}>
                  <label className={styles.label}>Role</label>
                  <select
                    className={styles.input}
                    value={clientPortalRole}
                    onChange={e => setClientPortalRole(e.target.value)}
                  >
                    <option value="member">Approver — can review, approve files, and comment</option>
                    <option value="viewer">Viewer — can view everything and comment, can't approve</option>
                  </select>
                </div>
              </div>
              <button
                className="btn btn-gold"
                style={{ width: '100%', justifyContent: 'center', marginTop: '4px' }}
                onClick={onboardClient}
                disabled={saving || !newClient.name.trim()}
              >
                <i className="ti ti-user-plus" aria-hidden="true" /> Onboard Client
              </button>
            </div>
          </div>
        </div>

        <div style={{ marginTop: '20px' }}>
          <div className={styles.sectionLabel}>Activity</div>
          <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '10px', padding: '4px 16px' }}>
            {activityLoading && <div style={{ padding: '16px 0', fontSize: '12px', color: 'var(--text3)' }}>Loading...</div>}
            {!activityLoading && activityFeed.length === 0 && (
              <div style={{ padding: '16px 0', fontSize: '12px', color: 'var(--text3)' }}>No recent activity</div>
            )}
            {activityFeed.map((item, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '10px 0', borderBottom: i < activityFeed.length - 1 ? '1px solid var(--border)' : 'none' }}>
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: item.color, marginTop: '6px', flexShrink: 0 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '13px', color: 'var(--text1)' }}>{item.title}</div>
                  <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '2px' }}>{item.subtitle}</div>
                </div>
                <span style={{ fontSize: '11px', color: 'var(--text3)', whiteSpace: 'nowrap' }}>{item.relativeTime}</span>
              </div>
            ))}
          </div>
        </div>
        </>
      )}

      {tab === 'team' && (
        <div className={styles.adminLayout}>
          <div>
            <div className={styles.sectionLabel}>Portal Accounts</div>
            <div className={styles.teamList}>
              {teamMembers.map((m, i) => (
                <div key={i} className={styles.teamRow}>
                  <div className={styles.teamAvatar}>
                    {m.role === 'admin' ? <i className="ti ti-shield" aria-hidden="true" /> : m.role === 'editor' ? <i className="ti ti-pencil" aria-hidden="true" /> : <i className="ti ti-user" aria-hidden="true" />}
                  </div>
                  <div className={styles.teamInfo}>
                    <div className={styles.teamRole}>{m.email || 'No email on file'}</div>
                    <div className={styles.teamClient}>{m.role === 'admin' ? 'Admin' : m.role === 'editor' ? 'Editor' : m.clients?.name || 'Unassigned'}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div className={styles.teamBadge} style={{
                      background: m.role === 'admin' ? 'var(--gold-bg)' : m.role === 'editor' ? 'rgba(93,202,165,0.14)' : 'var(--teal-bg)',
                      color: m.role === 'admin' ? 'var(--gold-light)' : m.role === 'editor' ? 'var(--teal)' : 'var(--teal)'
                    }}>
                      {m.role}
                    </div>
                    {m.role !== 'admin' && (
                      <button
                        className={styles.editBtn}
                        onClick={() => removeTeamMember(m)}
                        title="Remove portal access"
                        style={{ color: 'var(--coral, #e0845a)', fontSize: '12px' }}
                      >
                        <i className="ti ti-trash" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {teamMembers.length === 0 && (
                <div className={styles.empty}>No accounts yet</div>
              )}
            </div>
          </div>

          <div>
            <div className={styles.sectionLabel}>Add Team Member</div>
            <div className={styles.formCard}>
              <div className={styles.field} style={{ marginBottom: '12px' }}>
                <label className={styles.label}>Role</label>
                <select
                  className={styles.input}
                  value={newMember.role === 'member' ? 'editor' : newMember.role}
                  onChange={e => setNewMember(p => ({ ...p, role: e.target.value }))}
                >
                  <option value="editor">Editor — can manage files, send for review</option>
                  <option value="admin">Admin — full access</option>
                </select>
              </div>
              <div className={styles.field} style={{ marginBottom: '12px' }}>
                <label className={styles.label}>Login Email</label>
                <input
                  className={styles.input}
                  type="email"
                  value={newMember.email}
                  onChange={e => setNewMember(p => ({ ...p, email: e.target.value }))}
                  placeholder="colleague@example.com"
                />
              </div>
              <div className={styles.field} style={{ marginBottom: '16px' }}>
                <label className={styles.label}>Temporary Password</label>
                <input
                  className={styles.input}
                  type="password"
                  value={newMember.password}
                  onChange={e => setNewMember(p => ({ ...p, password: e.target.value }))}
                  placeholder="Leave blank to auto-generate"
                />
              </div>
              <button
                className="btn btn-gold"
                style={{ width: '100%', justifyContent: 'center' }}
                disabled={saving || !newMember.email}
                onClick={async () => {
                  if (!newMember.email) return showToast('Enter an email')
                  setSaving(true)
                  const password = newMember.password || generatePassword()
                  const role = newMember.role === 'member' ? 'editor' : newMember.role
                  const { data, error } = await supabase.functions.invoke('create-user', {
                    body: { email: newMember.email, password, role, client_id: null }
                  })
                  if (error) {
                    let message = 'Failed to create user.'
                    try {
                      const body = await error.context?.json()
                      if (body?.error) message = body.error
                    } catch {}
                    showToast(message)
                  } else if (data?.error) {
                    showToast(data.error)
                  } else {
                    await apiFetch('/api/send-email', {
                      method: 'POST',
                      body: JSON.stringify({
                        type: 'welcome',
                        clientName: 'Glowing Moon Media',
                        recipientEmail: newMember.email
                      })
                    })
                    showToast(`${role.charAt(0).toUpperCase() + role.slice(1)} account created — welcome email sent!`)
                    setNewMember({ email: '', password: '', client_id: '', role: 'member' })
                    await loadTeam()
                  }
                  setSaving(false)
                }}
              >
                <i className="ti ti-user-plus" /> Add Team Member
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'revisions' && (
        <div>
          <div className={styles.sectionLabel}>Client Revision Notes</div>
          {loadingComments && <div className={styles.empty}>Loading...</div>}
          {!loadingComments && comments.length === 0 && (
            <div className={styles.empty}>No revision notes yet</div>
          )}
          {Object.entries(commentsByClient).map(([clientName, { color, items }]) => (
            <div key={clientName} style={{ marginBottom: '28px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: color || 'var(--gold)' }} />
                <div style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{clientName}</div>
                <div style={{ fontSize: '12px', color: 'var(--text3)' }}>{items.length} note{items.length !== 1 ? 's' : ''}</div>
              </div>
              <div className={styles.teamList}>
                {items.map(c => (
                  <div key={c.id} className={styles.teamRow} style={{ alignItems: 'flex-start', gap: '12px' }}>
                    <div className={styles.teamAvatar} style={{ marginTop: '2px' }}>
                      <i className="ti ti-message" />
                    </div>
                    <div className={styles.teamInfo} style={{ flex: 1 }}>
                      <div className={styles.teamRole} style={{ fontSize: '12px', color: 'var(--text3)', marginBottom: '4px' }}>
                        {c.file_path.split('/').pop()}
                      </div>
                      <div style={{ fontSize: '13px', color: 'var(--text)', lineHeight: '1.5' }}>{c.comment}</div>
                      <div style={{ fontSize: '12px', color: 'var(--text3)', marginTop: '6px' }}>
                        {new Date(c.created_at).toLocaleString()}
                      </div>
                    </div>
                    <button
                      className={styles.editBtn}
                      onClick={() => dismissComment(c)}
                      title="Mark this note resolved — stays visible in the folder's history"
                      style={{ marginTop: '2px', flexShrink: 0 }}
                    >
                      <i className="ti ti-check" /> Mark Resolved
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'links' && (
        <div>
          <div className={styles.sectionLabel}>New Tracked Link</div>
          <div style={{ fontSize: '12px', color: 'var(--text3)', marginBottom: '14px', lineHeight: '1.5' }}>
            Facebook &amp; LinkedIn: paste the link directly in the caption. Instagram captions aren't clickable — use this as the bio link or a Story link sticker instead.
          </div>
          <div style={{ background: 'var(--surface2)', border: '0.5px solid var(--border)', borderRadius: '10px', padding: '16px 20px', marginBottom: '20px', display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' }}>
            <div>
              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Client</label>
              <select
                value={newLink.client_id}
                onChange={e => setNewLink(p => ({ ...p, client_id: e.target.value }))}
                style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '160px' }}
              >
                <option value="">Select client</option>
                {(allClients || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Slug</label>
              <input
                value={newLink.slug}
                onChange={e => setNewLink(p => ({ ...p, slug: e.target.value }))}
                placeholder="evohealth-podcast-oct"
                style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '180px' }}
              />
            </div>
            <div style={{ flex: 1, minWidth: '200px' }}>
              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Destination URL</label>
              <input
                value={newLink.destination_url}
                onChange={e => setNewLink(p => ({ ...p, destination_url: e.target.value }))}
                placeholder="https://evohealthconsulting.com/book"
                style={{ width: '100%', background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Platform</label>
              <select
                value={newLink.platform}
                onChange={e => setNewLink(p => ({ ...p, platform: e.target.value }))}
                style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '130px' }}
              >
                <option value="">Select platform</option>
                <option value="facebook">Facebook</option>
                <option value="instagram">Instagram</option>
                <option value="linkedin">LinkedIn</option>
                <option value="youtube">YouTube</option>
                <option value="tiktok">TikTok</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Label (optional)</label>
              <input
                value={newLink.label}
                onChange={e => setNewLink(p => ({ ...p, label: e.target.value }))}
                placeholder="Podcast episode"
                style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '140px' }}
              />
            </div>
            <button className="btn btn-gold" onClick={createTrackedLink} disabled={savingLink} style={{ fontSize: '13px' }}>
              {savingLink ? 'Creating...' : 'Create Link'}
            </button>
          </div>

          <div className={styles.sectionLabel}>All Links</div>
          {loadingLinks && <div className={styles.empty}>Loading...</div>}
          {!loadingLinks && trackedLinks.length === 0 && (
            <div className={styles.empty}>No tracked links yet — create one above once your short-link domain is attached in Vercel.</div>
          )}
          {trackedLinks.map(link => (
            <div key={link.id} style={{ background: 'var(--surface2)', border: '0.5px solid var(--border)', borderRadius: '10px', padding: '14px 20px', marginBottom: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: '13px', color: 'var(--text1)', fontWeight: '500' }}>
                    {link.clients?.name}{link.platform && ` · ${link.platform}`} — {link.label || link.slug}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text3)', marginTop: '2px' }}>
                    /go/{link.slug} &rarr; {link.destination_url}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                  <span style={{ fontSize: '13px', color: 'var(--teal)', fontWeight: '600' }}>{link.clickCount} clicks</span>
                  <i
                    className="ti ti-copy"
                    onClick={() => copyTrackedLink(link)}
                    title="Copy full link"
                    style={{ fontSize: '16px', color: 'var(--text3)', cursor: 'pointer' }}
                  />
                  <i
                    className="ti ti-pencil"
                    onClick={() => editingLink?.id === link.id ? setEditingLink(null) : startEditingLink(link)}
                    title="Edit link"
                    style={{ fontSize: '16px', color: editingLink?.id === link.id ? 'var(--gold-light)' : 'var(--text3)', cursor: 'pointer' }}
                  />
                  <i
                    className="ti ti-trash"
                    onClick={() => deleteTrackedLink(link)}
                    title="Delete link"
                    style={{ fontSize: '16px', color: 'var(--text3)', cursor: 'pointer' }}
                  />
                </div>
              </div>

              {editingLink?.id === link.id && (
                <div style={{ marginTop: '14px', paddingTop: '14px', borderTop: '0.5px solid var(--border)', display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' }}>
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Slug</label>
                    <input
                      value={editingLink.slug}
                      onChange={e => setEditingLink(p => ({ ...p, slug: e.target.value }))}
                      style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '160px' }}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: '200px' }}>
                    <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Destination URL</label>
                    <input
                      value={editingLink.destination_url}
                      onChange={e => setEditingLink(p => ({ ...p, destination_url: e.target.value }))}
                      style={{ width: '100%', background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', boxSizing: 'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Platform</label>
                    <select
                      value={editingLink.platform}
                      onChange={e => setEditingLink(p => ({ ...p, platform: e.target.value }))}
                      style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '130px' }}
                    >
                      <option value="">Select platform</option>
                      <option value="facebook">Facebook</option>
                      <option value="instagram">Instagram</option>
                      <option value="linkedin">LinkedIn</option>
                      <option value="youtube">YouTube</option>
                      <option value="tiktok">TikTok</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: 'var(--text3)', display: 'block', marginBottom: '4px' }}>Label</label>
                    <input
                      value={editingLink.label}
                      onChange={e => setEditingLink(p => ({ ...p, label: e.target.value }))}
                      style={{ background: 'var(--surface3)', border: '0.5px solid var(--border)', color: 'var(--text1)', borderRadius: '7px', padding: '9px 10px', fontSize: '13px', minWidth: '140px' }}
                    />
                  </div>
                  <button onClick={() => setEditingLink(null)} style={{ background: 'transparent', border: '0.5px solid var(--border)', color: 'var(--text2)', borderRadius: '7px', padding: '9px 14px', fontSize: '13px', cursor: 'pointer' }}>
                    Cancel
                  </button>
                  <button className="btn btn-gold" onClick={saveEditedLink} disabled={savingLinkEdit} style={{ fontSize: '13px' }}>
                    {savingLinkEdit ? 'Saving...' : 'Save'}
                  </button>
                  {editingLink.slug !== editingLink.originalSlug && (
                    <div style={{ fontSize: '11px', color: '#F0997B', width: '100%' }}>
                      Changing the slug breaks the old link if it's already live anywhere — you'll get a confirmation before this saves.
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === 'audit' && (
        <div>
          <div className={styles.sectionLabel}>Recent Activity (last 100 events)</div>
          {loadingLogs && <div className={styles.empty}>Loading audit logs...</div>}
          {!loadingLogs && auditLogs.length === 0 && (
            <div className={styles.empty}>No activity logged yet</div>
          )}
          <div className={styles.teamList}>
            {auditLogs.map((log, i) => (
              <div key={i} className={styles.teamRow}>
                <div className={styles.teamAvatar}>
                  {log.action === 'login' && <i className="ti ti-login" />}
                  {log.action === 'download' && <i className="ti ti-download" />}
                  {log.action === 'delete' && <i className="ti ti-trash" />}
                  {log.action === 'upload' && <i className="ti ti-upload" />}
                  {!['login','download','delete','upload'].includes(log.action) && <i className="ti ti-activity" />}
                </div>
                <div className={styles.teamInfo}>
                  <div className={styles.teamRole}>{log.user_email}</div>
                  <div className={styles.teamClient}>
                    {log.action} · {log.resource}
                    {log.details?.fileName ? ` · ${log.details.fileName}` : ''}
                  </div>
                </div>
                <div className={styles.teamBadge} style={{ background: 'var(--gold-bg)', color: 'var(--gold-light)', fontSize: '12px' }}>
                  {new Date(log.created_at).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {toast && (
        <div className={styles.toast}>
          <i className="ti ti-check" aria-hidden="true" /> {toast}
        </div>
      )}
    </div>
  )
}
