// POST /api/secrets/link — move a legacy device subject into the caller's
// account subject.
//
// The old no-sync enrollment used a caller-chosen `device:<id>`. Those tokens
// remain valid until expiry, but they have no passkey and no way to gain a
// second credential. A user who still holds one can prove it here and fold its
// secrets, usage ledger, and tokens into the authenticated account. The old
// token keeps working: its entitlement row is moved to the new subject, so a
// lost response does not strand the user.
//
// The new token must not itself be a device subject. A legacy token is bearer
// proof of exactly the old subject; it grants nothing the caller did not
// already have.

import { affectedRows, errorResponse, json, preflight, readJson } from '../../_shared/sync'
import { readEntitlement, readEntitlementToken } from '../../_shared/secrets'
import {
  POLICIES,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 8_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const verdict = await guardRoute(db, {
      scope: 'secret-link',
      subject: scopedSubject('secret-link', context.request),
      policy: POLICIES.secretLink,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    const account = await readEntitlement(db, context.request)
    if (!account) return errorResponse('A valid entitlement is required', 401)
    if (account.subject.startsWith('device:')) {
      return errorResponse('A non-device entitlement is required', 403)
    }
    const legacy = await readEntitlementToken(db, body.legacyToken)
    if (!legacy) return errorResponse('Legacy token expired or invalid', 401)
    // A lost response must not turn a completed move into a hard error: the
    // old token has already been rewritten to the account subject.
    if (legacy.subject === account.subject) {
      return json({ ok: true, subject: account.subject, moved: { secrets: 0, usage: 0, tokens: 0 } })
    }
    if (!legacy.subject.startsWith('device:')) {
      return errorResponse('Legacy token is not a device entitlement', 400)
    }

    // One atomic batch when D1 offers it: a create racing this move must not
    // leave a secret on the old subject while the token has already moved.
    const statements = [
      db
        .prepare('UPDATE secrets SET creator_subject = ? WHERE creator_subject = ?')
        .bind(account.subject, legacy.subject),
      db
        .prepare('UPDATE secret_usage SET subject = ? WHERE subject = ?')
        .bind(account.subject, legacy.subject),
      db
        .prepare('UPDATE secret_entitlements SET subject = ? WHERE subject = ?')
        .bind(account.subject, legacy.subject),
      db
        .prepare(
          `INSERT INTO subject_plans
             (subject, plan, source, status, current_period_end, updated_at)
           SELECT ?, plan, source, status, current_period_end, updated_at
           FROM subject_plans WHERE subject = ?
           ON CONFLICT(subject) DO UPDATE SET
             plan = excluded.plan,
             source = excluded.source,
             status = excluded.status,
             current_period_end = excluded.current_period_end,
             updated_at = excluded.updated_at
           WHERE excluded.updated_at >= subject_plans.updated_at`,
        )
        .bind(account.subject, legacy.subject),
      db.prepare('DELETE FROM subject_plans WHERE subject = ?').bind(legacy.subject),
      db
        .prepare('UPDATE OR IGNORE billing_links SET subject = ? WHERE subject = ?')
        .bind(account.subject, legacy.subject),
      db.prepare('DELETE FROM billing_links WHERE subject = ?').bind(legacy.subject),
    ]
    const results =
      typeof db.batch === 'function'
        ? await db.batch(statements)
        : [
            await statements[0].run(),
            await statements[1].run(),
            await statements[2].run(),
            await statements[3].run(),
            await statements[4].run(),
            await statements[5].run(),
            await statements[6].run(),
          ]
    const tokens = affectedRows(results[2])
    if (tokens === 0) {
      return errorResponse('Legacy token is already linked', 409)
    }

    return json({
      ok: true,
      subject: account.subject,
      moved: {
        secrets: affectedRows(results[0]),
        usage: affectedRows(results[1]),
        tokens,
      },
    })
  },
  { maxBodyBytes: 8_000 },
)
