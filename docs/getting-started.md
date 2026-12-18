---
version: '1.0'
permalink: /getting-started
layout: default
title: Getting Started
nav_order: 2
---

# Getting started

Open Gistory and you are on the board - no signup, no install. This page walks your first ten minutes.

## Write your first prompt

1. Click **+ Thread**. A thread holds one prompt - or a whole conversation of variations.
2. Give it a name that you will remember in six months, then write the prompt in the composer.
3. Use `{{ '{{' }}double braces{{ '}}' }}` for anything that changes run to run - for example `{{ '{{' }}language{{ '}}' }}` or `{{ '{{' }}codebase{{ '}}' }}`. Saved prompts keep a per-thread variable pool, and there is a global pool shared across every thread (the burger menu's Variables screen).

## Copy it filled in

Click **Copy** on a prompt with placeholders. Gistory opens a small form with one field per variable - fill them (or accept defaults from the variable pool) and the completed prompt lands on your clipboard, ready for any AI chat or editor.

## Share a prompt once

Open a thread's **Secrets** link, or use the share action on a message, to open
the one-time-secrets desk with that context attached. Write or keep the prefilled
text, attach images if you need them, and create the link. The recipient sees
the payload only after pressing **Reveal**; opening the link does not burn it.
The [one-time secrets guide](/gistory/one-time-secrets) covers passwords,
expiry, caps, and the terminal handoff.

## Organize

- **Tags** group loosely related prompts; **projects** group them more formally. Projects get their own collapsible sidebar groups, and both are searchable from the header and the `Cmd/Ctrl+K` command palette.
- **Fork** a prompt to iterate: the original stays put, the variant gets its own identity, and both remember their lineage.
- **Drag** rows into whatever order makes sense. Pinned rows float to the top until you give a list a manual order; after that, your order wins. Collapse what you are not reading.

## Sync a second device

1. Open Settings → **Sync** on the device that already has content.
2. Create a sync chain. Gistory shows a **pairing code / QR** - a pairing token carries the chain id and the write secret, never your passphrase.
3. On the other device, open the same screen and join by scanning or pasting the token, then enter the **same passphrase**. The encryption key is derived from your passphrase and the chain id, so both sides derive the same key and can read the same ciphertext.
4. From then on, edits push both ways; each side merges by newest-timestamp-wins, and deleted items carry a tombstone so deletes propagate too.

Optional: enable background sync so other devices wake and pull while your current device is idle.

## Back up before you trust it

Settings → **Snapshot → Export All Data** writes a JSON archive of your prompt library: threads, projects, messages, variables, and arrangement. Import merges by id rather than duplicating. The one-time-secret creator registry syncs with the chain and is not in that archive. Keep a periodic export somewhere safe - it is the one file that survives a lost device or a forgotten passphrase.
