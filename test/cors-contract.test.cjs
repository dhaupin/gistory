const assert = require('node:assert/strict')
const { test } = require('node:test')

// Node strips the types on import; the module has no other imports of its own.
const load = () => import('../functions/_shared/sync.ts')

test('the shared helpers send no origin unless one is allowed', async () => {
  const { CORS_HEADERS, json, errorResponse, preflight } = await load()

  assert.equal(CORS_HEADERS['Access-Control-Allow-Origin'], undefined)
  for (const res of [json({ ok: true }), errorResponse('nope', 400), preflight()]) {
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
  }
  // The rest of the CORS contract is unchanged.
  assert.equal(preflight().headers.get('Cache-Control'), 'no-store')
  assert.match(preflight().headers.get('Access-Control-Allow-Headers'), /X-Gistry-Write-Secret/)
})

test('corsOrigin echoes a listed origin and refuses everything else', async () => {
  const { corsOrigin } = await load()
  const app = 'https://gistory.creadev.org'

  assert.deepEqual(corsOrigin(app, `${app},http://localhost:5173`), {
    'Access-Control-Allow-Origin': app,
    Vary: 'Origin',
  })
  assert.deepEqual(corsOrigin('http://localhost:5173', app), { Vary: 'Origin' })
  // Exact match: a prefix, a suffix, and a bare host are all misses.
  for (const near of [`${app}.evil`, `${app}/path`, 'gistory.creadev.org']) {
    assert.equal(corsOrigin(near, app)['Access-Control-Allow-Origin'], undefined)
  }
  assert.deepEqual(corsOrigin(app, undefined), { Vary: 'Origin' })
  assert.deepEqual(corsOrigin(app, ' , '), { Vary: 'Origin' })
  assert.deepEqual(corsOrigin(null, app), {})
  assert.deepEqual(corsOrigin(null, '*'), {})
})

test('corsOrigin honours the explicit wildcard', async () => {
  const { corsOrigin } = await load()
  assert.deepEqual(corsOrigin('https://any.example', '*'), {
    'Access-Control-Allow-Origin': '*',
  })
  assert.deepEqual(corsOrigin('https://any.example', ' https://a.example , * '), {
    'Access-Control-Allow-Origin': '*',
  })
})

test('a caller can hand the origin headers to a response', async () => {
  const { corsOrigin, json } = await load()
  const app = 'https://gistory.creadev.org'
  const res = json({ ok: true }, 200, corsOrigin(app, app))
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), app)
  assert.equal(res.headers.get('Vary'), 'Origin')
  assert.equal(res.headers.get('Cache-Control'), 'no-store')
})
