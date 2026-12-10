import { useState, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useClient } from '../lib/ClientContext'
import {
  getDownloadLink, getPreviewLink, uploadFile, deleteFile,
  createFolder, deleteFolder, getFileType
} from '../lib/dropbox'
import { logAction } from '../lib/audit'
import { incrementFileCount, countDropboxFilesRecursive } from '../lib/fileCounts'
import styles from './Content.module.css'
import { apiFetch } from '../lib/apiFetch'

// The Content Library is the client's file archive: browse, preview,
// download, and (for the team) upload and organise. Reviews no longer happen
// here. Since Session 5b (Dec 2026) every review is a delivery sent from the
// Content Bank and reviewed at /delivery/:id.

async function listDropboxFolder(path) {
  const res = await apiFetch('/api/dropbox', {
    method: 'POST',
    body: JSON.stringify({
      endpoint: 'files/list_folder',
      body: { path, include_deleted: false }
    })
  })
  if (!res.ok) throw new Error('Dropbox request failed')
  const data = await res.json()
  return data.entries || []
}

function isNew(file) {
  if (!file?.client_modified) return false
  return Date.now() - new Date(file.client_modified).getTime() < 7 * 24 * 60 * 60 * 1000
}

function NewBadge() {
  return (
    <div style={{ position: 'absolute', top: '8px', left: '8px', zIndex: 1, background: 'var(--gold-light)', color: '#0E0E0F', fontSize: '12px', fontWeight: '700', letterSpacing: '0.04em', padding: '2px 8px', borderRadius: '20px' }}>
      NEW
    </div>
  )
}

export default function Content() {
  const { client, role } = useClient()
  const location = useLocation()
  const isTeam = role === 'admin' || role === 'editor'

  const [stack, setStack] = useState(null)
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [lightbox, setLightbox] = useState(null)
  const [newFolderModal, setNewFolderModal] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const fileRef = useRef()

  const currentPath = stack ? stack[stack.length - 1].path : null

  useEffect(() => {
    if (!client) return
    // Old links (notifications, the Overview) may still pass a folder to open.
    const jumpPath = location.state?.jumpToFolderPath
    if (jumpPath) {
      const jumpStack = buildStackFromPath(jumpPath)
      if (jumpStack) {
        setStack(jumpStack)
        window.history.replaceState({}, document.title)
        return
      }
    }
    // Otherwise reopen the folder last viewed for this client. sessionStorage
    // survives leaving the page and coming back; falls back to the root.
    const savedPath = sessionStorage.getItem(`contentLibraryPath:${client.id}`)
    if (savedPath) {
      const savedStack = buildStackFromPath(savedPath)
      if (savedStack) {
        setStack(savedStack)
        return
      }
    }
    setStack([{ name: 'Content', path: `/Glowing Moon Portal/${client.name}/Content` }])
  }, [client?.name]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (client?.id && stack?.length) {
      sessionStorage.setItem(`contentLibraryPath:${client.id}`, stack[stack.length - 1].path)
    }
  }, [client?.id, stack])

  useEffect(() => {
    if (currentPath) loadFolder(currentPath)
  }, [currentPath])

  async function loadFolder(path) {
    setLoading(true)
    setEntries([])
    setLoadError(false)
    try {
      const raw = await listDropboxFolder(path)
      const folders = raw.filter(e => e['.tag'] === 'folder')
      const files = raw.filter(e => e['.tag'] === 'file')
      const filesWithUrls = await Promise.all(files.map(async file => {
        const type = getFileType(file.name)
        let url = null
        if (type === 'photo' || type === 'video') url = await getPreviewLink(file.path_lower)
        return { ...file, type, url }
      }))
      setEntries([...folders.map(f => ({ ...f, type: 'folder' })), ...filesWithUrls])
    } catch (err) {
      console.error('loadFolder error:', err)
      setLoadError(true)
    }
    setLoading(false)
  }

  function openFolder(folder) {
    setStack(prev => [...prev, { name: folder.name, path: folder.path_lower }])
  }

  function goBack(index) {
    setStack(prev => prev.slice(0, index + 1))
  }

  function buildStackFromPath(fullPath) {
    if (!fullPath || !client) return null
    const parts = fullPath.split('/').filter(Boolean)
    const contentIdx = parts.findIndex(p => p.toLowerCase() === 'content')
    if (contentIdx === -1) return null
    let cumulative = ''
    parts.slice(0, contentIdx + 1).forEach(p => { cumulative += '/' + p })
    const result = [{ name: 'Content', path: cumulative }]
    for (let i = contentIdx + 1; i < parts.length; i++) {
      cumulative += '/' + parts[i]
      result.push({ name: parts[i], path: cumulative })
    }
    return result
  }

  async function handleUpload(e) {
    const selected = Array.from(e.target.files)
    if (!selected.length) return
    setUploading(true)
    for (const file of selected) {
      const arrayBuffer = await file.arrayBuffer()
      await uploadFile(`${currentPath}/${file.name}`, arrayBuffer)
    }
    await loadFolder(currentPath)
    setUploading(false)
    if (client?.id) incrementFileCount(client.id, 'content', selected.length)
    await logAction('upload', 'content', { count: selected.length, folder: stack?.[stack.length - 1]?.name }, client?.id)
  }

  async function handleDeleteFile(file) {
    if (!window.confirm(`Delete "${file.name}"? This cannot be undone.`)) return
    await deleteFile(file.path_lower)
    await logAction('delete', 'content', { fileName: file.name, path: file.path_lower }, client?.id)
    setEntries(prev => prev.filter(e => e.id !== file.id))
    if (client?.id) incrementFileCount(client.id, 'content', -1)
  }

  async function handleDeleteFolder(folder) {
    if (!window.confirm(`Delete the folder "${folder.name}" and everything inside it? This cannot be undone.`)) return
    const filesInFolder = await countDropboxFilesRecursive(folder.path_lower)
    await deleteFolder(folder.path_lower)
    setEntries(prev => prev.filter(e => e.id !== folder.id))
    if (client?.id && filesInFolder > 0) incrementFileCount(client.id, 'content', -filesInFolder)
  }

  async function handleCreateFolder() {
    if (!newFolderName.trim()) return
    await createFolder(`${currentPath}/${newFolderName.trim()}`)
    setNewFolderName('')
    setNewFolderModal(false)
    await loadFolder(currentPath)
  }

  async function handleDownloadFolder(folder) {
    try {
      const res = await apiFetch('/api/dropbox_zip', {
        method: 'POST',
        body: JSON.stringify({ path: folder.path_display || folder.path_lower })
      })
      if (!res.ok) {
        console.error('Zip error:', await res.json().catch(() => ({})))
        return
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = folder.name + '.zip'
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      console.error('Folder download error:', err)
    }
  }

  async function handleDownload(file) {
    const link = await getDownloadLink(file.path_lower)
    if (link) {
      window.open(link, '_blank')
      await logAction('download', 'content', { fileName: file.name, path: file.path_lower }, client?.id)
    }
  }

  const folders = entries.filter(e => e.type === 'folder')
  const photos = entries.filter(e => e.type === 'photo')
  const videos = entries.filter(e => e.type === 'video')
  const others = entries.filter(e => e.type !== 'folder' && e.type !== 'photo' && e.type !== 'video')

  function fileActions(f) {
    return (
      <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
        <button className={styles.thumbActionBtn} onClick={e => { e.stopPropagation(); handleDownload(f) }} title="Download"><i className="ti ti-download" /></button>
        {isTeam && <button className={styles.thumbDeleteBtn} onClick={e => { e.stopPropagation(); handleDeleteFile(f) }} title="Delete"><i className="ti ti-trash" /></button>}
      </div>
    )
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Content Library</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', flexWrap: 'wrap' }}>
            {(stack || []).map((crumb, i) => (
              <span key={i} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {i < stack.length - 1 ? (
                  <button
                    onClick={() => goBack(i)}
                    style={{ background: 'none', border: 'none', color: 'var(--gold-light)', cursor: 'pointer', fontSize: '13px', padding: 0 }}
                  >
                    {crumb.name}
                  </button>
                ) : (
                  <span style={{ color: 'var(--text1)', fontSize: '13px' }}>{crumb.name}</span>
                )}
                {i < stack.length - 1 && <span style={{ color: 'var(--text3)', fontSize: '12px' }}>›</span>}
              </span>
            ))}
          </div>
        </div>
        {isTeam && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button className="btn btn-gold" onClick={() => setNewFolderModal(true)}>
              <i className="ti ti-folder-plus" /> New Folder
            </button>
            <input type="file" ref={fileRef} style={{ display: 'none' }} multiple accept="image/*,video/*" onChange={handleUpload} />
            <button className="btn btn-gold" onClick={() => fileRef.current.click()} disabled={uploading}>
              <i className="ti ti-upload" /> {uploading ? 'Uploading...' : 'Upload'}
            </button>
          </div>
        )}
      </div>

      {loading && <div className={styles.emptyState}>Loading...</div>}

      {!loading && loadError && (
        <div className={styles.emptyState}>
          <i className="ti ti-plug-connected-x" style={{ fontSize: '36px', color: 'var(--coral, #D85A30)', marginBottom: '12px' }} />
          <div style={{ fontSize: '14px', color: 'var(--text1)', marginBottom: '4px' }}>We're having trouble connecting to your files</div>
          <div style={{ fontSize: '13px', color: 'var(--text3)' }}>This isn't an empty folder. Try refreshing, or check back shortly.</div>
        </div>
      )}

      {!loading && !loadError && entries.length === 0 && (
        <div className={styles.emptyState}>
          <i className="ti ti-folder-off" style={{ fontSize: '36px', color: 'var(--text3)', marginBottom: '12px' }} />
          <div style={{ fontSize: '14px', color: 'var(--text2)' }}>This folder is empty</div>
        </div>
      )}

      {folders.length > 0 && (
        <div className={styles.folderGrid}>
          {folders.map(f => (
            <div key={f.id} className={styles.folderCard}>
              <div className={styles.folderCardInner} onClick={() => openFolder(f)}>
                <div className={styles.folderIconWrap}>
                  <i className="ti ti-folder-filled" />
                </div>
                <div className={styles.folderName}>{f.name}</div>
                <div className={styles.folderCount}>Click to browse</div>
              </div>
              <div className={styles.folderActions}>
                <button
                  className={styles.folderAction}
                  onClick={e => { e.stopPropagation(); handleDownloadFolder(f) }}
                  title="Download folder as zip"
                >
                  <i className="ti ti-download" />
                </button>
                {isTeam && (
                  <button
                    className={styles.folderAction}
                    onClick={e => { e.stopPropagation(); handleDeleteFolder(f) }}
                    title="Delete folder"
                    style={{ color: 'var(--coral)' }}
                  >
                    <i className="ti ti-trash" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {photos.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionLabel}>Photos ({photos.length})</div>
          <div className={styles.mediaGrid}>
            {photos.map(f => (
              <div key={f.id} className={styles.thumb} onClick={() => setLightbox(f)}>
                <div className={styles.thumbImgWrap} style={{ position: 'relative' }}>
                  {isNew(f) && <NewBadge />}
                  {f.url
                    ? <img src={f.url} alt={f.name} className={styles.thumbImg} onError={e => { e.target.style.display = 'none' }} />
                    : <div className={styles.thumbFallback}><i className="ti ti-photo" style={{ fontSize: '28px', color: 'var(--teal)' }} /></div>
                  }
                </div>
                <div className={styles.thumbFooter}>
                  <div className={styles.thumbLabel}>{f.name}</div>
                  {fileActions(f)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {videos.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionLabel}>Videos & Reels ({videos.length})</div>
          <div className={styles.mediaGrid}>
            {videos.map(f => (
              <div key={f.id} className={styles.thumb} onClick={() => setLightbox(f)}>
                <div className={styles.thumbImgWrap} style={{ position: 'relative' }}>
                  {isNew(f) && <NewBadge />}
                  {f.url
                    ? <video src={f.url} className={styles.thumbImg} preload="metadata" muted />
                    : <div className={styles.thumbFallback}><i className="ti ti-video" style={{ fontSize: '28px', color: 'var(--gold-light)' }} /></div>
                  }
                  <div className={styles.playBadge}><i className="ti ti-player-play" /></div>
                </div>
                <div className={styles.thumbFooter}>
                  <div className={styles.thumbLabel}>{f.name}</div>
                  {fileActions(f)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {others.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionLabel}>Other Files ({others.length})</div>
          <div className={styles.mediaGrid}>
            {others.map(f => (
              <div key={f.id} className={styles.thumb}>
                <div className={styles.thumbImgWrap} style={{ position: 'relative' }}>
                  {isNew(f) && <NewBadge />}
                  <div className={styles.thumbFallback}><i className="ti ti-file" style={{ fontSize: '28px', color: 'var(--text3)' }} /></div>
                </div>
                <div className={styles.thumbFooter}>
                  <div className={styles.thumbLabel}>{f.name}</div>
                  {fileActions(f)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {newFolderModal && (
        <div className={styles.overlay} onClick={() => setNewFolderModal(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <div className={styles.modalTitle}>New Folder</div>
            <div className={styles.field}>
              <label className={styles.label}>Folder Name</label>
              <input
                className={styles.input}
                value={newFolderName}
                onChange={e => setNewFolderName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreateFolder()}
                placeholder="e.g. July 2026, Brand Shoot"
                autoFocus
              />
            </div>
            <div className={styles.modalActions}>
              <button className="btn" onClick={() => setNewFolderModal(false)}>Cancel</button>
              <button className="btn btn-gold" onClick={handleCreateFolder} disabled={!newFolderName.trim()}>Create Folder</button>
            </div>
          </div>
        </div>
      )}

      {lightbox && (
        <div className={styles.lightbox} onClick={() => setLightbox(null)}>
          <div className={styles.lightboxInner} onClick={e => e.stopPropagation()}>
            <button className={styles.lightboxClose} onClick={() => setLightbox(null)}><i className="ti ti-x" /></button>
            {lightbox.type === 'photo'
              ? <img src={lightbox.url} alt={lightbox.name} className={styles.lightboxMedia} />
              : <video src={lightbox.url} controls className={styles.lightboxMedia} autoPlay />
            }
            <div className={styles.lightboxActions}>
              <div className={styles.lightboxName}>{lightbox.name}</div>
              <button className="btn btn-gold" onClick={() => handleDownload(lightbox)}><i className="ti ti-download" /> Download</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
