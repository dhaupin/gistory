// ProjectDetail - single project view
import { useState } from 'react'
import { Folder, Edit, Trash2, Pin, PinOff, Plus } from 'lucide-react'
import type { Project, Thread, MessagesByThread } from '../lib/models'
import { sortThreads, sortStateFromValue, THREAD_SORT_OPTIONS, type SortState } from '../ui/sort'
import { useViewState } from '../ui/view-state'
import { SortableProvider, SortableRow, SortableHandle } from '../ui/sortable'
import { useSubmitLock } from '../ui/hooks'
import ActionMenu, { ActionItem } from './ActionMenu'
import ConfirmDialog from './ConfirmDialog'

interface ProjectDetailProps {
  project: Project | undefined
  threads: Thread[]
  messages: MessagesByThread
  sort: SortState
  onSortChange: (sort: SortState) => void
  onSelect: (threadId: string) => void
  onDeleteProject: (id: string) => void
  onRenameProject: (id: string, name: string) => void
  onCreateThread: (name: string, projectIds?: string[]) => void
  onTogglePin?: (id: string) => void
}

export default function ProjectDetail({
  project,
  threads,
  messages,
  sort,
  onSortChange,
  onSelect,
  onDeleteProject,
  onRenameProject,
  onCreateThread,
  onTogglePin
}: ProjectDetailProps) {
  const [renaming, setRenaming] = useState(false)
  const [newName, setNewName] = useState(project?.name || '')
  const [showNewThread, setShowNewThread] = useState(false)
  const [newThreadName, setNewThreadName] = useState('')
  // Declared with the other hooks: this used to sit *after* the not-found early
  // return, which made it a conditional hook and blew up when navigating from a
  // real project to a deleted one.
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const { view, reorder } = useViewState()
  const tryCreateThread = useSubmitLock(showNewThread)

  if (!project) {
    return (
      <div className="container">
        <div className="empty-state">
          <h2>Project not found</h2>
          <p>It may have been deleted on another device.</p>
          <a className="btn btn-primary" href="#/projects">Back to projects</a>
        </div>
      </div>
    )
  }

  const handleRename = () => {
    const name = newName.trim()
    if (!name) return
    if (name !== project.name) onRenameProject(project.id, name)
    setRenaming(false)
  }

  const handleDelete = () => {
    setDeleteConfirm(true)
  }

  const handleCreateThread = () => {
    const name = newThreadName.trim()
    if (!name || !tryCreateThread()) return
    onCreateThread(name, [project.id])
    setNewThreadName('')
    setShowNewThread(false)
  }

  const confirmDelete = () => {
    onDeleteProject(project.id)
    setDeleteConfirm(false)
  }

  const buildMenuItems = (): ActionItem[] => [
    { label: 'Rename', icon: <Edit size={14} />, onClick: () => { setRenaming(true); setNewName(project.name) } },
    { label: 'Delete', icon: <Trash2 size={14} />, onClick: handleDelete, variant: 'danger' },
  ]

  const sorted = sortThreads(threads, sort, t => view[t.id]?.rank)

  return (
    <div className="container">
      <div className="page-header">
        {renaming ? (
          <div className="form-inline">
            <input
              className="input-name"
              value={newName}
              onChange={e => setNewName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') handleRename()
                if (e.key === 'Escape') { setRenaming(false); setNewName(project.name) }
              }}
              aria-label="Project name"
              autoFocus
            />
            <button className="btn btn-primary btn-small" onClick={handleRename}>
              Save
            </button>
            <button className="btn btn-secondary btn-small" onClick={() => { setRenaming(false); setNewName(project.name) }}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="page-title-row">
            <h2><Folder size={20} /> {project.name}</h2>
            <div className="page-title-actions">
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => setShowNewThread(v => !v)}
              >
                <Plus size={14} /> Thread
              </button>
              <ActionMenu items={buildMenuItems()} label="Project actions" />
            </div>
          </div>
        )}
      </div>

      {showNewThread && (
        <div className="form-inline project-new-thread">
          <input
            className="input-name"
            placeholder="Thread name..."
            aria-label="New thread name"
            value={newThreadName}
            onChange={e => setNewThreadName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') handleCreateThread()
              if (e.key === 'Escape') { setShowNewThread(false); setNewThreadName('') }
            }}
            autoFocus
          />
          <button className="btn btn-primary btn-small" onClick={handleCreateThread}>
            Create
          </button>
          <button
            className="btn btn-secondary btn-small"
            onClick={() => { setShowNewThread(false); setNewThreadName('') }}
          >
            Cancel
          </button>
        </div>
      )}

      <div className="threads-list">
        <div className="threads-header">
          <h3>{sorted.length} Thread{sorted.length !== 1 ? 's' : ''}</h3>
          <select 
            value={`${sort.field}_${sort.dir}`}
            onChange={e => onSortChange(sortStateFromValue(e.target.value))}
            className="sort-select"
            aria-label="Sort threads"
          >
            {THREAD_SORT_OPTIONS.map(o => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <SortableProvider ids={sorted.map(t => t.id)} onReorder={reorder}>
        {sorted.map(thread => (
          <SortableRow key={thread.id} id={thread.id} className={`thread-card-row${thread.pinned ? ' pinned' : ''}`}>
            <SortableHandle label={thread.name} />
            <button
              className="thread-card"
              onClick={() => onSelect(thread.id)}
            >
              {thread.pinned && <Pin size={12} className="pin-indicator" aria-hidden="true" />}
              <div className="thread-name">{thread.name}</div>
              <div className="thread-meta">
                {(messages[thread.id] || []).length} message{(messages[thread.id] || []).length !== 1 ? 's' : ''}
              </div>
            </button>
            {onTogglePin && (
              <ActionMenu
                label={`Actions for ${thread.name}`}
                items={[{
                  label: thread.pinned ? 'Unpin' : 'Pin',
                  icon: thread.pinned ? <PinOff size={14} /> : <Pin size={14} />,
                  onClick: () => onTogglePin(thread.id),
                }]}
              />
            )}
          </SortableRow>
        ))}
        </SortableProvider>
        {sorted.length === 0 && (
          <div className="empty-state">
            <p>No threads in this project yet.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowNewThread(true)}
            >
              <Plus size={14} /> Create the first thread
            </button>
          </div>
        )}
      </div>

      {deleteConfirm && (
        <ConfirmDialog
          open
          title="Delete project?"
          message={`Are you sure you want to delete "${project.name}"? Threads will be kept but unassigned. This cannot be undone.`}
          confirmLabel="Delete"
          destructive
          onConfirm={confirmDelete}
          onCancel={() => setDeleteConfirm(false)}
        />
      )}
    </div>
  )
}