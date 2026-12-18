---
version: '1.0'
permalink: /features
layout: default
title: Features
nav_order: 3
---

# Features

## Variable templates

A prompt with `{{ '{{' }}placeholders{{ '}}' }}` becomes a one-field-per-variable form when you copy. Variables resolve per priority: what you typed in the fill dialog beats the thread's own pool, which beats the global pool. The Variables screen (burger menu, or the sidebar from a thread page) manages both pools; variables whose thread is deleted are swept like the thread is.

## One-time secrets

Share a prompt, a note, or a set of images through a link that works once. The
URL key stays in the fragment and never reaches the relay; the payload is
burned after a valid **Reveal**, not on the first visit. Threads and messages can open the
secrets desk with their context attached, and the terminal can reveal a secret
with `npx gistory-sync secrets open`. See [One-time secrets](/gistory/one-time-secrets)
for the container format, free/Pro caps, and the CLI exit-code contract.

## Threads, projects, tags

- A **thread** is one prompt (or an explicit variation history). Threads can be draft, active, or archived; archived ones disappear from default views.
- **Projects** are the heavier grouping - the sidebar's collapsible groups. A project detail can create its first thread in place, so an empty project is never a dead end.
- **Tags** are the lighter one. Tag anything, filter by tag from the header's search row.

## Forking and lineage

Fork copies a prompt into a child thread with its own id and version. The parent is untouched, and the fork links back, so iterating on “the prompt that worked” never destroys the version that worked first.

## Arrangement that syncs

Pinning covers threads, messages, and projects. Drag order and collapse are available on the boards that show them; the sidebar follows the projects grid's order and lets you collapse groups. Your arrangement ships inside the normal sync payload as its own view state. A reorder from your phone and a rename on your laptop can never overwrite each other: the two live in different sync keys, so a drag only rewrites the ordering entry while a rename only rewrites the thread entry.

## Find it in a keystroke

- The header search filters the live view, including rendered variable hints and drafts.
- `Cmd/Ctrl+K` opens the command palette: matching threads and projects first (searchable by name/tag/draft), then actions (create thread, create project, open trash, settings).

## Timestamps you can trace

Every thread and message carries created/edited times rendered in whatever time zone you pick in Settings, synced in the payload - so a prompt can be matched back to the conversation that produced it.

## Archive, trash, drafts

- **Archive** retires a prompt without losing it.
- **Delete** is permanent once it wins the merge. The recently-deleted page is a synced record of what went away, not a restore. Under the hood a deletion is a tombstone that syncs, so deleting on one device deletes everywhere - while a newer edit on another device can still beat the delete, per merge rules. The 90-day filter says when it is hiding older entries instead of leaving the page blank. Deleting the thread you are reading moves to the next surviving thread, or the board when none is left; deleting the open project returns to the projects grid. Both replace the dead route in history, so Back never reopens a page that no longer exists. When a delete also asks to revoke one-time secrets, a failed revoke stays visible in an alert instead of a native popup: a session problem keeps the confirm open with the reason, and a partial revoke warns above the page after the item is gone, even when deleting the open thread navigates away.
- **Draft stamps** live locally on your device while you type, so an interrupted edit is never lost even mid-sync.

## Import / export

Settings → Snapshot → Export All Data writes a JSON archive of threads, projects, messages, variables, view state, and settings. Export is single-flight, so a double click writes one archive. Import merges by id - re-importing the same backup never duplicates rows - and honors local tombstones so importing an older backup does not resurrect what you deleted. A file that cannot be read, parsed as JSON, or recognized as a Gistory, ChatGPT, or Claude export is named in an alert instead of being reported as a generic import failure. The creator registry for one-time secrets syncs with the chain and is not part of the JSON archive.
