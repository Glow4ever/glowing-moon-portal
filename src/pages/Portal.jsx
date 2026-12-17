import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'
import Welcome from './Welcome.jsx'
import { useClient } from '../lib/ClientContext'
import Topbar from '../components/Topbar'
import Sidebar from '../components/Sidebar'
import Overview from './Overview'
import Assets from './Assets'
import Content from './Content'
import Calendar from './Calendar'
import Metrics from './Metrics'
import Admin from './Admin'
import Schedule from './Schedule'
import ThisWeek from './ThisWeek.jsx'
import Reports from './Reports.jsx'
import Settings from './Settings.jsx'
import Messages from './Messages.jsx'
import Delivery from './Delivery.jsx'
import styles from './Portal.module.css'

function AdminRoute({ children }) {
  const { role, loading } = useClient()
  if (loading) return null
  if (role !== 'admin') return <Navigate to="/" replace />
  return children
}

function TeamRoute({ children }) {
  const { role, loading } = useClient()
  if (loading) return null
  if (!['admin', 'editor'].includes(role)) return <Navigate to="/" replace />
  return children
}

function MetricsRoute({ children }) {
  const { role, loading } = useClient()
  if (loading) return null
  if (!['admin', 'member', 'viewer'].includes(role)) return <Navigate to="/" replace />
  return children
}

// New Pulse clients land on the welcome wizard until they finish it
// (questionnaire, first call, platforms). Only client logins are redirected;
// the team sees the portal.
// Returns 'checking' while it finds out, then true or false.
function useOnboardingRedirect() {
  const { client, role, loading } = useClient()
  const [state, setState] = useState({ key: null, needs: false })
  const isNewPulse = !loading && ['member', 'viewer'].includes(role) &&
    client?.service_tier === 'pulse' && !client?.delivery_start_date
  const key = isNewPulse ? client?.id : null
  useEffect(() => {
    let alive = true
    if (!key) return
    apiFetch('/api/onboarding').then(r => r.json()).then(d => {
      if (alive) setState({ key, needs: !d.error && !d.wizardDoneAt })
    }).catch(() => { if (alive) setState({ key, needs: false }) })
    return () => { alive = false }
  }, [key])
  if (!key) return false
  return state.key === key ? state.needs : 'checking'
}

export default function Portal() {
  const { loading, client } = useClient()
  const location = useLocation()
  const needsIntake = useOnboardingRedirect()
  if (!loading && needsIntake === true && location.pathname !== '/welcome') return <Navigate to="/welcome" replace />
  if (!loading && needsIntake !== 'checking' && location.pathname === '/welcome') return <Welcome />
  if (loading || needsIntake === 'checking') return (
    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100vh', background:'#080807' }}>
      <div style={{ textAlign:'center' }}>
        <div style={{ fontFamily:'Cormorant Garamond, serif', fontSize:'22px', color:'#f0ede6', marginBottom:'8px' }}>Glowing Moon Media</div>
        <div style={{ fontSize:'12px', color:'#4a4740' }}>Loading your portal...</div>
      </div>
    </div>
  )
  return (
    <div className={styles.portal}>
      <Topbar />
      <div className={styles.layout}>
        <Sidebar />
        <main className={styles.main}>
          <Routes>
            <Route path="/"         element={<Overview />} />
            <Route path="/assets"   element={<Assets />} />
            <Route path="/content"  element={<Content />} />
            <Route path="/calendar" element={<Calendar />} />
            <Route path="/metrics"  element={<MetricsRoute><Metrics /></MetricsRoute>} />
            <Route path="/messages" element={<Messages />} />
            <Route path="/admin"    element={<AdminRoute><Admin /></AdminRoute>} />
            <Route path="/this-week" element={<TeamRoute><ThisWeek /></TeamRoute>} />
            <Route path="/content-bank" element={<TeamRoute><Schedule /></TeamRoute>} />
            <Route path="/reports" element={<TeamRoute><Reports /></TeamRoute>} />
            <Route path="/schedule" element={<Navigate to="/content-bank" replace />} />
            <Route path="/delivery/:id" element={<Delivery />} />
            <Route path="/settings" element={<Settings />} />
          </Routes>
        </main>
      </div>
    </div>
  )
}
