#!/usr/bin/env node
/**
 * Keycloak + DPoP: примеры запросов на JavaScript (Node.js >= 18, global fetch).
 * Заменяет прежние cURL-примеры: каждый вызов curl → fetch() с заголовком `DPoP`.
 *
 * Конфигурация через переменные окружения:
 *   KC=https://keycloak.example.com  REALM=demo  CID=my-spa
 *   SECRET=...            # только для confidential client
 *   USERNAME=alice  PASSWORD=s3cret
 *   KEY=./dpop-key.json   # создаётся: node scripts/dpop.mjs keygen
 *
 * Запуск отдельного примера:
 *   node scripts/keycloak-dpop-examples.mjs client-credentials
 */
import { loadKey, jkt, createProof, dpopFetch, normalizeHtu } from './dpop.mjs'

const env = process.env
const KC = env.KC || 'https://keycloak.example.com'
const REALM = env.REALM || 'demo'
const CID = env.CID || 'my-spa'
const SECRET = env.SECRET || ''
const KEY_PATH = env.KEY || './dpop-key.json'

const TOKEN_URL = `${KC}/realms/${REALM}/protocol/openid-connect/token`
const AUTH_URL = `${KC}/realms/${REALM}/protocol/openid-connect/auth`
const LOGOUT_URL = `${KC}/realms/${REALM}/protocol/openid-connect/logout`
const REVOKE_URL = `${KC}/realms/${REALM}/protocol/openid-connect/revoke`
const USERINFO_URL = `${KC}/realms/${REALM}/protocol/openid-connect/userinfo`

const form = (fields) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
})

const readJson = async (response) => {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. client_credentials (confidential client)
//    curl: -H "DPoP: $(dpop proof --method POST --url $TOKEN_URL)" -d grant_type=client_credentials
// ─────────────────────────────────────────────────────────────────────────────
export async function clientCredentials(privateJwk) {
  // fetch() не умеет «пред-подписать» запрос, поэтому proof строим вручную
  // и передаём готовые заголовки; helper dpopFetch делает это за нас.
  const response = await dpopFetch(
    TOKEN_URL,
    form({ grant_type: 'client_credentials', client_id: CID, client_secret: SECRET }),
    { privateJwk },
  )
  const tokens = await readJson(response)
  // token_type === 'DPoP', внутри access_token лежит cnf.jkt
  return tokens
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. password grant (public client, без client_secret)
// ─────────────────────────────────────────────────────────────────────────────
export async function passwordGrant(privateJwk) {
  const response = await dpopFetch(
    TOKEN_URL,
    form({
      grant_type: 'password',
      client_id: CID,
      username: env.USERNAME || 'alice',
      password: env.PASSWORD || 's3cret',
      scope: 'openid profile',
    }),
    { privateJwk },
  )
  return readJson(response)
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. authorization_code: dpop_jkt в authorization request + обмен кода
// ─────────────────────────────────────────────────────────────────────────────
export async function authCodeFlow(privateJwk, { code, codeVerifier, redirectUri }) {
  // 3.1 ссылка для браузера: dpop_jkt заранее фиксирует ключ (Keycloak 26.4+)
  const dpopJkt = await jkt({ crv: privateJwk.crv, kty: privateJwk.kty, x: privateJwk.x, y: privateJwk.y })
  const codeChallenge = env.CODE_CHALLENGE || '<S256(code_verifier)>'
  const authorizeUrl = new URL(AUTH_URL)
  authorizeUrl.search = new URLSearchParams({
    client_id: CID,
    response_type: 'code',
    scope: 'openid profile',
    redirect_uri: redirectUri,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    dpop_jkt: dpopJkt,
  }).toString()

  // 3.2 обмен кода: proof подписан ТЕМ ЖЕ ключом, что и dpop_jkt
  const response = await dpopFetch(
    TOKEN_URL,
    form({
      grant_type: 'authorization_code',
      client_id: CID,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
    { privateJwk },
  )
  return { authorizeUrl, tokens: await readJson(response) }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. refresh: у public client refresh_token тоже привязан к ключу
//    (у confidential привязан только access token, но proof всё равно нужен)
// ─────────────────────────────────────────────────────────────────────────────
export async function refresh(privateJwk, refreshToken) {
  const response = await dpopFetch(
    TOKEN_URL,
    form({ grant_type: 'refresh_token', client_id: CID, refresh_token: refreshToken }),
    { privateJwk },
  )
  return readJson(response)
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Защищённый ресурс: схема Authorization — DPoP (не Bearer!), плюс ath в proof
//    curl: -H "Authorization: DPoP $AT" -H "DPoP: $(dpop proof ... --token $AT)"
// ─────────────────────────────────────────────────────────────────────────────
export async function callResource(privateJwk, accessToken, apiUrl) {
  const response = await dpopFetch(apiUrl, { method: 'GET' }, { privateJwk, accessToken })
  return { status: response.status, body: await readJson(response) }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Эндпоинты Keycloak как Resource Server: userinfo / Admin / Account API
//    htu — URL БЕЗ query-строки, даже если реальный запрос с ?max=1
// ─────────────────────────────────────────────────────────────────────────────
export async function callKeycloakApi(privateJwk, accessToken, { url = USERINFO_URL, query = '' } = {}) {
  const target = query ? `${url}?${query}` : url
  const proof = await createProof({
    privateJwk,
    method: 'GET',
    url: normalizeHtu(target),
    accessToken,
  })
  const response = await fetch(target, {
    headers: { Authorization: `DPoP ${accessToken}`, DPoP: proof },
  })
  return { status: response.status, body: await readJson(response) }
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Logout и revocation
// ─────────────────────────────────────────────────────────────────────────────
export async function logout(privateJwk, refreshToken) {
  const response = await dpopFetch(
    LOGOUT_URL,
    form({ client_id: CID, refresh_token: refreshToken }),
    { privateJwk },
  )
  return response.status
}

export async function revoke(privateJwk, token) {
  const response = await dpopFetch(
    REVOKE_URL,
    form({ client_id: CID, token, token_type_hint: 'refresh_token' }),
    { privateJwk },
  )
  return response.status
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Token exchange: Bearer → DPoP (subject_token того же клиента)
// ─────────────────────────────────────────────────────────────────────────────
export async function exchangeBearertoDpop(privateJwk, bearerAccessToken) {
  const response = await dpopFetch(
    TOKEN_URL,
    form({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: bearerAccessToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      client_id: CID,
      client_secret: SECRET,
    }),
    { privateJwk },
  )
  return readJson(response)
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. Nonce: вручную повторяем запрос с nonce из DPoP-Nonce (dpopFetch делает это сам)
// ─────────────────────────────────────────────────────────────────────────────
export async function resourceWithNonce(privateJwk, accessToken, apiUrl) {
  // первый запрос намеренно без nonce, чтобы показать challenge (dpopFetch умеет это сам)
  const proof = await createProof({ privateJwk, method: 'GET', url: apiUrl, accessToken })
  const first = await fetch(apiUrl, {
    headers: { Authorization: `DPoP ${accessToken}`, DPoP: proof },
  })
  if (first.status !== 401) return { nonceRequired: false, status: first.status }

  const nonce = first.headers.get('DPoP-Nonce')
  if (!nonce) return { nonceRequired: false, status: 401 }

  const proofWithNonce = await createProof({ privateJwk, method: 'GET', url: apiUrl, accessToken, nonce })
  const retry = await fetch(apiUrl, {
    headers: { Authorization: `DPoP ${accessToken}`, DPoP: proofWithNonce },
  })
  return { nonceRequired: true, nonce, status: retry.status, body: await readJson(retry) }
}

// ─────────────────────────────────────────────────────────────────────────────
// 10. Проверка результата: token_type и cnf.jkt внутри access_token
// ─────────────────────────────────────────────────────────────────────────────
export function inspectAccessToken(accessToken) {
  const [, payload] = accessToken.split('.')
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
}

/* ------------------------------------------------------------------ demo --- */

const examples = {
  'client-credentials': async (key) => clientCredentials(key.privateJwk),
  password: async (key) => passwordGrant(key.privateJwk),
  resource: async (key, token) =>
    callResource(key.privateJwk, token, env.API || 'https://api.example.com/me'),
  userinfo: async (key, token) => callKeycloakApi(key.privateJwk, token),
  admin: async (key, token) =>
    callKeycloakApi(key.privateJwk, token, {
      url: `${KC}/admin/realms/${REALM}/users`,
      query: 'max=1',
    }),
  logout: async (key, token) => logout(key.privateJwk, token),
  revoke: async (key, token) => revoke(key.privateJwk, token),
  exchange: async (key, token) => exchangeBearertoDpop(key.privateJwk, token),
  nonce: async (key, token) =>
    resourceWithNonce(key.privateJwk, token, env.API || 'https://api.example.com/me'),
}

async function main() {
  const [, , name = 'client-credentials', token] = process.argv
  const runner = examples[name]
  if (!runner) throw new Error(`unknown example: ${name} — use ${Object.keys(examples).join(' | ')}`)

  const key = loadKey(KEY_PATH)
  const result = await runner(key, token)

  if (result?.access_token) {
    const claims = inspectAccessToken(result.access_token)
    console.log(JSON.stringify({ token_type: result.token_type, cnf: claims.cnf, azp: claims.azp }, null, 2))
    return
  }
  console.log(JSON.stringify(result, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
