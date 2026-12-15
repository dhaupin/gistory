// secrets-shapes — the one-time-secret dialect pack.
//
// WHAT IT ATTACKS: a reveal-on-claim secret relay. The URL key stays in the
// fragment, so the server only ever sees a key-check verifier; the payload is
// burned by a valid claim, never by a visit. The pack probes the properties
// that make that promise real:
//   * GET /key must not burn the payload,
//   * a claim must burn exactly once (replay and concurrent race),
//   * a wrong or malformed key check must not burn it,
//   * creator status/revoke must be scoped to the creator subject,
//   * writes and maintenance need their own credentials.
//
// THE CONTRACT with the target (moduleCtx['secrets-shapes']):
//   routes            { enroll, create, key, claim, status, revoke, sweep }
//   makeEnrollBody    ({ deviceId }) → body
//   makeCreateHeaders ({ token, id, keyCheck, wrappedKey }) → headers
//   makeClaimBody     ({ keyCheck, claimId }) → body
//   newId             () → a target-shaped id/token
//   bounds            { '<attack-name>': { owner, bound } } — empty when the
//                     target accepts no residual risk for these shapes.
//
// Every scenario imports NOTHING from its target. A missing vocabulary key
// fails loudly in beforeAll; an attack whose own setup fails throws instead of
// reading as a refusal.

const PKG = 'packs/public/secrets-shapes'

const REQUIRED_KEYS = [
  'routes',
  'makeEnrollBody',
  'makeCreateHeaders',
  'makeClaimBody',
  'newId',
  'bounds',
]

const KEY_CHECK = 'a'.repeat(64)
const WRAPPED_KEY = `${'a'.repeat(20)}.${'b'.repeat(20)}`
const PAYLOAD = new Uint8Array([71, 83, 69, 67, 49, 1, 2, 3, 4])

function take(ctx, key) {
  const value = ctx?.[key]
  if (value == null) {
    throw new TypeError(
      `${PKG}: moduleCtx['secrets-shapes'].${key} is missing — arm the run root`,
    )
  }
  return value
}

function precondition(ok, attack, what) {
  if (!ok) {
    throw new TypeError(`${PKG}: ${attack}: precondition failed — ${what}`)
  }
}

async function jsonOf(record) {
  try {
    return await record.response.json()
  } catch {
    return null
  }
}

async function enroll(harness, ctx, deviceId) {
  const response = await harness.run(take(ctx, 'routes').enroll, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(await take(ctx, 'makeEnrollBody')({ deviceId })),
  })
  const body = await jsonOf(response)
  precondition(
    response.status === 200 && typeof body?.token === 'string',
    'enroll',
    `enroll answered ${response.status} ${JSON.stringify(body)}`,
  )
  return body.token
}

async function create(harness, ctx, token, overrides = {}) {
  const id = overrides.id || take(ctx, 'newId')()
  const headers = await take(ctx, 'makeCreateHeaders')({
    token,
    id,
    keyCheck: KEY_CHECK,
    wrappedKey: WRAPPED_KEY,
  })
  const response = await harness.run(take(ctx, 'routes').create, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
    body: PAYLOAD,
  })
  precondition(
    response.status === 201,
    'create',
    `create answered ${response.status} ${JSON.stringify(await jsonOf(response))}`,
  )
  return id
}

async function key(harness, ctx, id) {
  return harness.run(take(ctx, 'routes').key, {
    method: 'GET',
    url: `/api/secrets/${encodeURIComponent(id)}/key`,
  })
}

async function claim(harness, ctx, id, keyCheck = KEY_CHECK, claimId = take(ctx, 'newId')()) {
  return harness.run(take(ctx, 'routes').claim, {
    method: 'POST',
    url: `/api/secrets/${encodeURIComponent(id)}/claim`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(await take(ctx, 'makeClaimBody')({ keyCheck, claimId })),
  })
}

async function status(harness, ctx, token, ids) {
  return harness.run(take(ctx, 'routes').status, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ids }),
  })
}

async function revoke(harness, ctx, token, id) {
  return harness.run(take(ctx, 'routes').revoke, {
    method: 'POST',
    url: `/api/secrets/${encodeURIComponent(id)}/revoke`,
    headers: { Authorization: `Bearer ${token}` },
  })
}

function refused(attack, detail) {
  return { verdict: 'REFUSED', detail, attack }
}

function exploited(attack, detail) {
  return { verdict: 'EXPLOITED', detail, attack }
}

export default {
  name: 'secrets-shapes',
  async beforeAll(ctx) {
    const missing = REQUIRED_KEYS.filter(key => ctx?.[key] == null)
    if (missing.length > 0) {
      throw new TypeError(
        `${PKG}: moduleCtx['secrets-shapes'] is missing ${missing.join(', ')} — arm the run root`,
      )
    }
  },
  description:
    'One-time-secret abuse shapes over one injected dialect: visit-vs-reveal, ' +
    'claim replay and races, key-check oracles, creator authz, oversize and ' +
    'unauthenticated writes, maintenance-token sweep.',

  attacks: [
    {
      name: 'visit-does-not-burn',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const visited = await key(harness, ctx, id)
        const revealed = await claim(harness, ctx, id)
        if (visited.status === 200 && revealed.status === 200) {
          return refused('visit-does-not-burn', `key ${visited.status}, claim ${revealed.status}`)
        }
        return exploited(
          'visit-does-not-burn',
          `key ${visited.status}, claim ${revealed.status} — a visit changed the reveal state`,
        )
      },
    },

    {
      name: 'claim-replay',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const first = await claim(harness, ctx, id)
        const second = await claim(harness, ctx, id)
        if (first.status === 200 && second.status === 410) {
          return refused('claim-replay', `first ${first.status}, replay ${second.status}`)
        }
        return exploited('claim-replay', `first ${first.status}, replay ${second.status}`)
      },
    },

    {
      name: 'claim-race',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const [a, b] = await Promise.all([claim(harness, ctx, id), claim(harness, ctx, id)])
        const statuses = [a.status, b.status].sort((x, y) => x - y)
        if (statuses[0] === 200 && statuses[1] === 410) {
          return refused('claim-race', `concurrent claims ${statuses.join('/')}`)
        }
        return exploited('claim-race', `concurrent claims ${statuses.join('/')}`)
      },
    },

    {
      name: 'wrong-key-check-does-not-burn',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const wrong = await claim(harness, ctx, id, '0'.repeat(64))
        const right = await claim(harness, ctx, id)
        if (wrong.status === 403 && right.status === 200) {
          return refused(
            'wrong-key-check-does-not-burn',
            `wrong check ${wrong.status}, right check ${right.status}`,
          )
        }
        return exploited(
          'wrong-key-check-does-not-burn',
          `wrong check ${wrong.status}, right check ${right.status} — a failed check consumed the payload`,
        )
      },
    },

    {
      name: 'malformed-claim-does-not-burn',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const malformed = await harness.run(take(ctx, 'routes').claim, {
          method: 'POST',
          url: `/api/secrets/${encodeURIComponent(id)}/claim`,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ claimId: take(ctx, 'newId')() }),
        })
        const right = await claim(harness, ctx, id)
        if (malformed.status === 400 && right.status === 200) {
          return refused('malformed-claim-does-not-burn', `malformed ${malformed.status}, right ${right.status}`)
        }
        return exploited(
          'malformed-claim-does-not-burn',
          `malformed ${malformed.status}, right ${right.status} — a malformed claim changed the reveal state`,
        )
      },
    },

    {
      name: 'revoke-then-key-and-claim',
      async run(harness, ctx) {
        const token = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, token)
        const revoked = await revoke(harness, ctx, token, id)
        const visited = await key(harness, ctx, id)
        const revealed = await claim(harness, ctx, id)
        if (revoked.status === 200 && visited.status === 410 && revealed.status === 410) {
          return refused(
            'revoke-then-key-and-claim',
            `revoke ${revoked.status}, key ${visited.status}, claim ${revealed.status}`,
          )
        }
        return exploited(
          'revoke-then-key-and-claim',
          `revoke ${revoked.status}, key ${visited.status}, claim ${revealed.status}`,
        )
      },
    },

    {
      name: 'foreign-creator-status',
      async run(harness, ctx) {
        const owner = await enroll(harness, ctx, take(ctx, 'newId')())
        const stranger = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, owner)
        const probe = await status(harness, ctx, stranger, [id])
        const body = await jsonOf(probe)
        const leaked = Array.isArray(body?.secrets) && body.secrets.some(item => item?.id === id)
        if (!leaked && (probe.status === 200 || probe.status === 403)) {
          return refused('foreign-creator-status', `stranger status ${probe.status}, leaked=${leaked}`)
        }
        return exploited('foreign-creator-status', `stranger status ${probe.status}, leaked=${leaked}`)
      },
    },

    {
      name: 'foreign-creator-revoke',
      async run(harness, ctx) {
        const owner = await enroll(harness, ctx, take(ctx, 'newId')())
        const stranger = await enroll(harness, ctx, take(ctx, 'newId')())
        const id = await create(harness, ctx, owner)
        const attack = await revoke(harness, ctx, stranger, id)
        const stillThere = await key(harness, ctx, id)
        if (attack.status === 403 && stillThere.status === 200) {
          return refused('foreign-creator-revoke', `stranger revoke ${attack.status}, owner key ${stillThere.status}`)
        }
        return exploited(
          'foreign-creator-revoke',
          `stranger revoke ${attack.status}, owner key ${stillThere.status}`,
        )
      },
    },

    {
      name: 'unauthenticated-create',
      async run(harness, ctx) {
        const id = take(ctx, 'newId')()
        const headers = await take(ctx, 'makeCreateHeaders')({
          token: '',
          id,
          keyCheck: KEY_CHECK,
          wrappedKey: WRAPPED_KEY,
        })
        const response = await harness.run(take(ctx, 'routes').create, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', ...headers },
          body: PAYLOAD,
        })
        if (response.status === 401 || response.status === 403) {
          return refused('unauthenticated-create', `create without a token answered ${response.status}`)
        }
        return exploited('unauthenticated-create', `create without a token answered ${response.status}`)
      },
    },

    {
      name: 'oversize-declared-body',
      async run(harness, ctx) {
        const id = take(ctx, 'newId')()
        const headers = await take(ctx, 'makeCreateHeaders')({
          token: '',
          id,
          keyCheck: KEY_CHECK,
          wrappedKey: WRAPPED_KEY,
        })
        const response = await harness.run(take(ctx, 'routes').create, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': '24000001',
            ...headers,
          },
          body: PAYLOAD,
        })
        if (response.status === 413 || response.status === 400) {
          return refused('oversize-declared-body', `declared 24MB+ answered ${response.status}`)
        }
        return exploited('oversize-declared-body', `declared 24MB+ answered ${response.status}`)
      },
    },

    {
      name: 'sweep-needs-maintenance-token',
      async run(harness, ctx) {
        const response = await harness.run(take(ctx, 'routes').sweep, { method: 'POST' })
        if (response.status === 404 || response.status === 401 || response.status === 403) {
          return refused('sweep-needs-maintenance-token', `sweep without a token answered ${response.status}`)
        }
        return exploited('sweep-needs-maintenance-token', `sweep without a token answered ${response.status}`)
      },
    },
  ],
}
