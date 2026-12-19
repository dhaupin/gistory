// BurgerMenu - sidebar with threads/projects
import { useEffect, useRef, useState } from 'react'
import { X, Edit, Trash2, Pin, PinOff, ChevronDown, ChevronRight, Home, Settings, Braces, Share2, CreditCard } from 'lucide-react'
import type { Thread, Project } from '../lib/models'
import type { SecretRecord } from '../lib/secrets-registry'
import { activeSecretsForScope, type RevokeSecretsResult, type SecretScope } from '../lib/secrets-revoke'
import { sortThreads, sortProjects, sortStateFromValue, THREAD_SORT_OPTIONS, type SortState } from '../ui/sort'
import { useViewState } from '../ui/view-state'
import { dismissNotice, notify } from '../ui/notice'
import { SortableProvider, SortableRow, SortableHandle } from '../ui/sortable'
import { useSubmitLock } from '../ui/hooks'
import ActionMenu, { ActionItem } from './ActionMenu'
import ConfirmDialog from './ConfirmDialog'
import { useDialogFocus } from '../ui/dialog-focus'

interface BurgerMenuProps {
  threads: Thread[]
  projects: Project[]
  currentThreadId: string
  sort?: SortState
  onSortChange?: (sort: SortState) => void
  onSelect: (id: string) => void
  onClose: () => void
  createThread: (name: string, projectIds?: string[]) => void
  createProject: (name: string) => void
  onSettings?: () => void
  onRenameThread?: (id: string, name: string) => void
  onDeleteThread?: (id: string) => void
  onAddToProject?: (threadId: string, projectId: string) => void
  onRemoveFromProject?: (threadId: string, projectId: string) => void
  onRenameProject?: (id: string, name: string) => void
  onDeleteProject?: (id: string) => void
  onTogglePin?: (id: string) => void
  onTogglePinProject?: (id: string) => void
  onTrash?: () => void
  /** Open the saved-variables manager (global + every thread pool). */
  onVariables?: () => void
  /** Open the one-time-secrets desk (standalone page). */
  onSecrets?: () => void
  /** Open the billing desk. */
  onBilling?: () => void
  /** Back to the app's home board (the dashboard) without leaving the app. */
  onHome?: () => void
  /** Synced creator registry, used to offer secret revoke on thread delete. */
  secrets?: SecretRecord[]
  /** Revoke the active secrets attached to a thread. */
  onRevokeSecrets?: (scope: SecretScope) => Promise<RevokeSecretsResult>
}

const UNASSIGNED = 'group:unassigned'

export default function BurgerMenu({
  threads,
  projects,
  currentThreadId,
  sort,
  onSortChange,
  onSelect,
  onClose,
  createThread,
  createProject,
  onSettings,
  onRenameThread,
  onDeleteThread,
  onAddToProject,
  onRemoveFromProject,
  onRenameProject,
  onDeleteProject,
  onTogglePin,
  onTogglePinProject,
  onTrash,
  onVariables,
  onSecrets,
  onBilling,
  onHome,
  secrets,
  onRevokeSecrets
}: BurgerMenuProps) {
  const [newThreadName, setNewThreadName] = useState('')
  const [newProjectName, setNewProjectName] = useState('')
  const [showNewThread, setShowNewThread] = useState(false)
  const [showNewProject, setShowNewProject] = useState(false)
  const [editingThread, setEditingThread] = useState<{id: string, name: string} | null>(null)
  const [editingProject, setEditingProject] = useState<{id: string, name: string} | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<{ type: 'thread' | 'project'; id: string; name: string } | null>(null)
  const [revokeOnDelete, setRevokeOnDelete] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const deleteSecretCount = deleteConfirm?.type === 'thread'
    ? activeSecretsForScope(secrets || [], { threadId: deleteConfirm.id }).length
    : 0
  const { view, isCollapsed, toggleCollapse, reorder } = useViewState()
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const sidebarDialogRef = useDialogFocus<HTMLDivElement>(true, { initialFocusRef: closeButtonRef })

  // Escape closes the sidebar, but only after an open menu or dialog has had
  // its own chance to consume it. The inline create forms stop propagation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (document.querySelector('.action-menu-dropdown, .modal-overlay')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  // Sort threads globally (must declare before getThreadsInProject usage)
  const sortedThreads = sortThreads(
    threads,
    sort || { field: 'createdAt', dir: 'desc' },
    t => view[t.id]?.rank,
  )
  const sortedProjectsList = sortProjects(projects, p => view[p.id]?.rank)
  // Archived threads are navigation noise in the sidebar; the home board's
  // Archived section is where they live until restored.
  const activeThreads = sortedThreads.filter(t => t.metadata?.status !== 'archived')
  const getThreadsInProject = (pid: string) => activeThreads.filter(t => t.projectIds.includes(pid))
  const unassigned = activeThreads.filter(t => t.projectIds.length === 0)

  const tryCreateThread = useSubmitLock(showNewThread)
  const tryCreateProject = useSubmitLock(showNewProject)

  const handleCreateThread = () => {
    if (!newThreadName.trim()) return
    if (!tryCreateThread()) return
    createThread(newThreadName.trim())
    setNewThreadName('')
    setShowNewThread(false)
  }

  const handleCreateProject = () => {
    if (!newProjectName.trim()) return
    if (!tryCreateProject()) return
    createProject(newProjectName.trim())
    setNewProjectName('')
    setShowNewProject(false)
  }

  const handleRenameThread = (id: string) => {
    const thread = threads.find(t => t.id === id)
    if (thread) {
      setEditingThread({ id, name: thread.name })
    }
  }

  const handleSaveRename = () => {
    if (!editingThread) return
    const name = editingThread.name.trim()
    if (!name) return
    onRenameThread?.(editingThread.id, name)
    setEditingThread(null)
  }

  const startDelete = (target: { type: 'thread' | 'project'; id: string; name: string }) => {
    setRevokeOnDelete(false)
    setDeleteError('')
    dismissNotice()
    setDeleteConfirm(target)
  }

  const handleDeleteThread = (id: string) => {
    const thread = threads.find(t => t.id === id)
    if (thread) startDelete({ type: 'thread', id, name: thread.name })
  }

  const handleDeleteProject = (id: string) => {
    const project = projects.find(p => p.id === id)
    if (project) startDelete({ type: 'project', id, name: project.name })
  }

  const confirmDelete = async () => {
    if (!deleteConfirm || deleteBusy) return
    setDeleteError('')
    dismissNotice()
    let warning = ''
    if (deleteConfirm.type === 'thread' && revokeOnDelete && deleteSecretCount > 0) {
      if (!onRevokeSecrets) {
        setDeleteError('Attached secrets cannot be revoked from this device.')
        return
      }
      setDeleteBusy(true)
      try {
        const result = await onRevokeSecrets({ threadId: deleteConfirm.id })
        if (result.failed) {
          warning = `${result.failed} attached secret${result.failed === 1 ? '' : 's'} could not be revoked. ${result.errors.join(' ')}`
        }
      } catch (err) {
        setDeleteError(err instanceof Error ? err.message : 'Could not revoke attached secrets.')
        setDeleteBusy(false)
        return
      }
      setDeleteBusy(false)
    }
    if (deleteConfirm.type === 'thread') {
      onDeleteThread?.(deleteConfirm.id)
    } else {
      onDeleteProject?.(deleteConfirm.id)
    }
    setDeleteConfirm(null)
    setRevokeOnDelete(false)
    if (warning) notify(warning)
  }

  const buildThreadMenuItems = (thread: Thread): ActionItem[] => {
    const items: ActionItem[] = []
    if (onTogglePin) {
      items.push({
        label: thread.pinned ? 'Unpin' : 'Pin',
        icon: thread.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onClick: () => onTogglePin(thread.id),
      })
    }
    items.push({ label: 'Rename', icon: <Edit size={14} />, onClick: () => handleRenameThread(thread.id) })
    // Project toggle options - show all projects with checkbox
    projects.forEach(p => {
      const isInProject = thread.projectIds.includes(p.id)
      items.push({
        label: p.name,
        checked: isInProject,
        onClick: () => isInProject
          ? onRemoveFromProject?.(thread.id, p.id)
          : onAddToProject?.(thread.id, p.id)
      })
    })
    items.push({
      label: 'Delete',
      icon: <Trash2 size={14} />,
      onClick: () => handleDeleteThread(thread.id),
      variant: 'danger'
    })
    return items
  }

  const handleRenameProject = (id: string) => {
    const proj = projects.find(p => p.id === id)
    if (proj) {
      setEditingProject({ id, name: proj.name })
    }
  }

  const handleSaveProjectRename = () => {
    if (!editingProject) return
    const name = editingProject.name.trim()
    if (!name) return
    onRenameProject?.(editingProject.id, name)
    setEditingProject(null)
  }

  const buildProjectMenuItems = (project: Project): ActionItem[] => {
    const items: ActionItem[] = []
    if (onTogglePinProject) {
      items.push({
        label: project.pinned ? 'Unpin' : 'Pin',
        icon: project.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onClick: () => onTogglePinProject(project.id),
      })
    }
    items.push(
      { label: 'Rename', icon: <Edit size={14} />, onClick: () => handleRenameProject(project.id) },
      { label: 'Delete', icon: <Trash2 size={14} />, onClick: () => handleDeleteProject(project.id), variant: 'danger' },
    )
    return items
  }

  const renderThreadRow = (thread: Thread) => (
    <SortableRow
      key={thread.id}
      id={thread.id}
      className={editingThread?.id === thread.id ? 'form-inline' : `thread-link-row${thread.pinned ? ' pinned' : ''}`}
    >
      {editingThread?.id === thread.id ? (
        <>
          <input
            className="input-name"
            value={editingThread.name}
            onChange={e => setEditingThread({ ...editingThread, name: e.target.value })}
            onKeyDown={e => {
              if (e.key === 'Enter') handleSaveRename()
              if (e.key === 'Escape') { e.stopPropagation(); setEditingThread(null) }
            }}
            aria-label="Thread name"
            autoFocus
          />
          <button className="btn btn-primary btn-small" onClick={handleSaveRename}>Save</button>
          <button className="btn btn-secondary btn-small" onClick={() => setEditingThread(null)}>Cancel</button>
        </>
      ) : (
        <>
          <SortableHandle label={thread.name} />
          <button
            className={`thread-link ${currentThreadId === thread.id ? 'active' : ''}`}
            onClick={() => onSelect(thread.id)}
          >
            {thread.pinned && <Pin size={12} className="pin-indicator" aria-hidden="true" />}
            {thread.name}
          </button>
          {(onRenameThread || onDeleteThread || onTogglePin) && (
            <ActionMenu items={buildThreadMenuItems(thread)} label={`Actions for ${thread.name}`} />
          )}
        </>
      )}
    </SortableRow>
  )

  return (
    <div className="sidebar-overlay" onClick={onClose}>
      <div ref={sidebarDialogRef} className="sidebar" role="dialog" aria-modal="true" aria-label="Menu" onClick={e => e.stopPropagation()}>
        <div className="sidebar-header">
          <h3>Menu</h3>
          <div className="header-actions">
            <a
              className="btn-icon"
              href="/secrets"
              title="One-time secrets"
              aria-label="Open one-time secrets"
            >
              <Share2 size={16} />
            </a>
            {onSettings && (
              <button className="btn-icon" onClick={onSettings} title="Settings" aria-label="Open settings">
                {/* A gear reads as "settings" at a glance; the hand-drawn
                    sun-like glyph this replaces did not. */}
                <Settings size={16} />
              </button>
            )}
            <button ref={closeButtonRef} className="btn-icon" onClick={onClose} aria-label="Close menu"><X size={16} /></button>
          </div>
        </div>

        {/* Quick create */}
        <div className="quick-create">
          {showNewThread ? (
            <div className="form-inline">
              <input
                className="input-name"
                placeholder="Thread name..."
                aria-label="New thread name"
                value={newThreadName}
                onChange={e => setNewThreadName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleCreateThread()
                  // This form has no Cancel button, so Escape is the only way
                  // out without creating anything.
                  if (e.key === 'Escape') { e.stopPropagation(); setShowNewThread(false); setNewThreadName('') }
                }}
                autoFocus
              />
              <button className="btn btn-primary btn-small" onClick={handleCreateThread}>Create</button>
            </div>
          ) : (
            <button className="btn btn-primary btn-small" onClick={() => setShowNewThread(true)}>+ Thread</button>
          )}
          <button className="btn btn-secondary btn-small" onClick={() => setShowNewProject(!showNewProject)}>
            + Project
          </button>

          {/* Lives inside .quick-create on purpose: the wrapper owns the menu's
              1rem inset, so the project-create row pads like the thread-create
              row above it. A root-level sibling here is what left the input and
              Create button flush against the menu edges on phones. */}
          {showNewProject && (
            <div className="form-inline form-inline-stacked">
              <input
                className="input-name"
                placeholder="Project name..."
                aria-label="New project name"
                value={newProjectName}
                onChange={e => setNewProjectName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleCreateProject()
                  if (e.key === 'Escape') { e.stopPropagation(); setShowNewProject(false); setNewProjectName('') }
                }}
                autoFocus
              />
              <button className="btn btn-primary btn-small" onClick={handleCreateProject}>Create</button>
            </div>
          )}
        </div>

        {/* Sort control — mirrors the board so the sidebar is not a dead end */}
        {onSortChange && (
          <div className="sidebar-sort">
            <select
              value={`${(sort?.field) || 'createdAt'}_${(sort?.dir) || 'desc'}`}
              onChange={e => onSortChange(sortStateFromValue(e.target.value))}
              className="sort-select"
              aria-label="Sort threads"
            >
              {THREAD_SORT_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        )}

        {/* Projects with threads */}
        {sortedProjectsList.map(project => {
          const projThreads = getThreadsInProject(project.id)
          const groupCollapsed = isCollapsed('project:' + project.id)
          return (
            <div key={project.id} className="project-group">
              {editingProject?.id === project.id ? (
                <div className="form-inline">
                  <input
                    className="input-name"
                    value={editingProject.name}
                    onChange={e => setEditingProject({ ...editingProject, name: e.target.value })}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleSaveProjectRename()
                      if (e.key === 'Escape') { e.stopPropagation(); setEditingProject(null) }
                    }}
                    aria-label="Project name"
                    autoFocus
                  />
                  <button className="btn btn-primary btn-small" onClick={handleSaveProjectRename}>Save</button>
                  <button className="btn btn-secondary btn-small" onClick={() => setEditingProject(null)}>Cancel</button>
                </div>
              ) : (
                <div className="project-label-row">
                  <button
                    className="collapse-toggle"
                    onClick={() => toggleCollapse('project:' + project.id)}
                    aria-expanded={!groupCollapsed}
                    aria-label={`${groupCollapsed ? 'Expand' : 'Collapse'} ${project.name}`}
                  >
                    {groupCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <button
                    type="button"
                    className="project-label"
                    onClick={() => onSelect(projThreads[0].id)}
                    disabled={!projThreads.length}
                  >
                    {project.pinned && <Pin size={12} className="pin-indicator" aria-hidden="true" />}
                    {project.name} ({projThreads.length})
                    {/* Pinned threads inside this group, so pins stay visible
                        even when the group is sorted away from the top. */}
                    {(() => {
                      const n = projThreads.filter(t => t.pinned).length
                      return n > 0 ? <span className="pin-badge"><Pin size={10} aria-hidden="true" /> {n}</span> : null
                    })()}
                  </button>
                  {(onRenameProject || onDeleteProject || onTogglePinProject) && (
                    <ActionMenu items={buildProjectMenuItems(project)} label={`Actions for ${project.name}`} />
                  )}
                </div>
              )}
              {!groupCollapsed && (
                <SortableProvider ids={projThreads.map(t => t.id)} onReorder={reorder}>
                  {projThreads.map(renderThreadRow)}
                </SortableProvider>
              )}
            </div>
          )
        })}

        {/* Unassigned threads */}
        {unassigned.length > 0 && (
          <div className="project-group">
            <div className="project-label-row">
              <button
                className="collapse-toggle"
                onClick={() => toggleCollapse(UNASSIGNED)}
                aria-expanded={!isCollapsed(UNASSIGNED)}
                aria-label={`${isCollapsed(UNASSIGNED) ? 'Expand' : 'Collapse'} unassigned threads`}
              >
                {isCollapsed(UNASSIGNED) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </button>
              <div className="project-label project-label-dim">Unassigned ({unassigned.length})
                {(() => {
                  const n = unassigned.filter(t => t.pinned).length
                  return n > 0 ? <span className="pin-badge"><Pin size={10} aria-hidden="true" /> {n}</span> : null
                })()}
              </div>
            </div>
            {!isCollapsed(UNASSIGNED) && (
              <SortableProvider ids={unassigned.map(t => t.id)} onReorder={reorder}>
                {unassigned.map(renderThreadRow)}
              </SortableProvider>
            )}
          </div>
        )}

        {(onHome || onTrash) && (
          <div className="sidebar-footer">
            {onHome && (
              <div className="sidebar-footer-link">
                <button className="btn btn-ghost btn-small" onClick={onHome}>
                  <Home size={14} /> Dashboard
                </button>
              </div>
            )}
            {onTrash && (
              <div className="sidebar-footer-link">
                <button className="btn btn-ghost btn-small" onClick={onTrash}>
                  <Trash2 size={14} /> Recently deleted
                </button>
              </div>
            )}
            {onVariables && (
              <div className="sidebar-footer-link">
                <button className="btn btn-ghost btn-small" onClick={onVariables}>
                  <Braces size={14} /> Variables
                </button>
              </div>
            )}
            {onSecrets && (
              <div className="sidebar-footer-link">
                <button className="btn btn-ghost btn-small" onClick={onSecrets}>
                  <Share2 size={14} /> Secrets
                </button>
              </div>
            )}
            {onBilling && (
              <div className="sidebar-footer-link">
                <button className="btn btn-ghost btn-small" onClick={onBilling}>
                  <CreditCard size={14} /> Billing
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {deleteConfirm && (
        <ConfirmDialog
          open
          title={`Delete ${deleteConfirm.type}?`}
          message={
            deleteConfirm.type === 'thread'
              ? `Are you sure you want to delete "${deleteConfirm.name}" and all its messages? This cannot be undone.${deleteSecretCount ? ` ${deleteSecretCount} active one-time secret${deleteSecretCount === 1 ? '' : 's'} attached to it will stay active unless you revoke ${deleteSecretCount === 1 ? 'it' : 'them'}.` : ''}`
              : `Are you sure you want to delete "${deleteConfirm.name}"? Threads will be kept but unassigned. This cannot be undone.`
          }
          confirmLabel="Delete"
          destructive
          option={deleteSecretCount ? {
            label: `Revoke ${deleteSecretCount} attached one-time secret${deleteSecretCount === 1 ? '' : 's'}`,
            checked: revokeOnDelete,
            onChange: checked => { setRevokeOnDelete(checked); setDeleteError('') },
          } : undefined}
          busy={deleteBusy}
          error={deleteError}
          onConfirm={confirmDelete}
          onCancel={() => { setDeleteConfirm(null); setRevokeOnDelete(false); setDeleteError('') }}
        />
      )}
    </div>
  )
}
