---
version: '1.0'
permalink: /what
layout: default
title: What Gistory is
nav_order: 14
---

# What Gistory is

A personal prompt manager and AI prompt library, running in your browser.

Gistory is a browser-based tool for writing, organizing, and reusing text prompts. It runs entirely on your device: your library lives in your browser, and optional sync moves it between your own devices as ciphertext. No email or profile account is required to use the prompt library; the optional one-time-secret desk can enroll a passkey.

## The library

Every prompt is a saved entry with a title, body, tags, and an optional project. Write one once, and it is there to find in a keystroke, copy, or fork into a variant instead of starting over.

## The templates

Prompts carry `{{variable}}` placeholders. Copying a prompt opens a fill-in form, and Gistory copies the text with every variable substituted, so a reusable template becomes a finished prompt in one step. Global and per-thread variable pools keep the common values close.

## The organization

Tags, projects, drag ordering, pinned threads, and forked variants keep a growing library navigable. Search covers everything, and usage tracking surfaces the prompts you reach for.

## The sync

Multi-device sync is end-to-end encrypted. Devices pair with a passphrase and a pairing code instead of an account; prompts are encrypted on your device before upload, so the relay stores only ciphertext it cannot decrypt. There is no reset and no recovery: the passphrase never leaves your devices, which is the point.

## The one-time shares

Text and images can leave the library as a one-time link. The URL key stays in the fragment; the relay stores the wrapped file key, a SHA-256 key check, ciphertext, and the metadata listed on the security page. Reveal burns the payload, and the creator can add a password, set an expiry, or revoke it. The [one-time secrets guide](/gistory/one-time-secrets) covers the container, caps, and terminal handoff.

## What it is not

Not a hosted service that can read your text, and not an analytics product. There is no email/profile account for the library, no tracking, and no third party in the loop when you copy a prompt. The optional one-time-secret desk can enroll a passkey, which stores a public key and credential metadata, never the private key.

Next: [about the project](/gistory/about) and the [sync and security guide](/gistory/sync-and-security).
