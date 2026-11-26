#!/usr/bin/env node
/**
 * DPoP (RFC 9449) helper for Keycloak — ES256 / P-256, WebCrypto only.
 *
 * Requires: Node.js >= 18 (global fetch, node:crypto webcrypto)
 *
 * CLI:
 *   node scripts/dpop.mjs keygen [--key PATH]     generate key pair (default ./dpop-key.json)
 *   node scripts/dpop.mjs jkt    [--key PATH]     RFC 7638 thumbprint (cnf.jkt / dpop_jkt)
 *   node scripts/dpop.mjs proof  --method METHOD --url URL [--key PATH]
 *                                [--token ACCESS_TOKEN] [--nonce N]
 *
 * As a module:
 *   import { generateKey, saveKey, loadKey, jkt, createProof, dpopFetch } from './scripts/dpop.mjs'
 */
import { webcrypto as crypto } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const subtle = crypto.subtle
const utf8 = (s) => new TextEncoder().encode(s)

export const b64url = (data) => Buffer.from(data).toString('base64url')

/** Public part of a private JWK (crv/kty/x/y only). */
export const publicJwkOf = ({ crv, kty, x, y }) => ({ crv, kty, x, y })

/** RFC 7638 JWK thumbprint — the value Keycloak puts into `cnf.jkt`. */
export async function jkt(jwk) {
  const { crv, kty, x, y } = jwk
  const canonical = JSON.stringify({ crv, kty, x, y })
  return b64url(await subtle.digest('SHA-256', utf8(canonical)))
}

/** base64url(SHA-256(access_token)) — the `ath` claim. */
export async function ath(accessToken) {
  return b64url(await subtle.digest('SHA-256', utf8(accessToken)))
}

/** RFC 9449: `htu` must be an absolute URI without query and fragment. */
export function normalizeHtu(url) {
  const u = new URL(url)
  u.search = ''
  u.hash = ''
  return u.toString()
}

export async function generateKey() {
  const keyPair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const privateJwk = await subtle.exportKey('jwk', keyPair.privateKey)
  const publicJwk = await subtle.exportKey('jwk', keyPair.publicKey)
  return { privateJwk, publicJwk }
}

export function saveKey(path, { privateJwk }) {
  writeFileSync(path, JSON.stringify({ privateJwk }, null, 2), { mode: 0o600 })
  return path
}

export function loadKey(path) {
  const { privateJwk } = JSON.parse(readFileSync(path, 'utf8'))
  if (!privateJwk?.d) throw new Error(`${path} does not contain a private JWK`)
  return { privateJwk }
}

/**
 * Build a new DPoP proof JWT.
 * @param {object}        opts
 * @param {object}        opts.privateJwk  private JWK (EC P-256)
 * @param {string}        opts.method      HTTP method
 * @param {string}        opts.url         request URL (query/fragment are dropped)
 * @param {string}       [opts.accessToken] adds `ath` — required when calling a resource
 * @param {string}       [opts.nonce]      server-provided nonce
 * @param {number}       [opts.iat]        unix seconds, defaults to now
 */
export async function createProof({ privateJwk, method, url, accessToken, nonce, iat }) {
  const key = await subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )

  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwkOf(privateJwk) }
  const payload = {
    jti: crypto.randomUUID(),
    htm: method.toUpperCase(),
    htu: normalizeHtu(url),
    iat: iat ?? Math.floor(Date.now() / 1000),
  }
  if (accessToken) payload.ath = await ath(accessToken)
  if (nonce) payload.nonce = nonce

  const signingInput = `${b64url(utf8(JSON.stringify(header)))}.${b64url(utf8(JSON.stringify(payload)))}`
  // WebCrypto ECDSA already returns the JOSE raw R||S form (64 bytes) — no DER here.
  const signature = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(signingInput))
  return `${signingInput}.${b64url(signature)}`
}

/**
 * fetch() wrapper that signs the request with DPoP and retries once on a
 * `DPoP-Nonce` challenge (`401` + `DPoP-Nonce` header or `error: use_dpop_nonce`).
 */
export async function dpopFetch(url, init = {}, { privateJwk, accessToken, nonce } = {}) {
  const request = { ...init }
  request.headers = { ...(init.headers || {}) }

  const doRequest = async (nonceValue) => {
    const proof = await createProof({
      privateJwk,
      method: init.method || 'GET',
      url,
      accessToken,
      nonce: nonceValue,
    })
    const headers = { ...init.headers, DPoP: proof }
    if (accessToken) headers.Authorization = `DPoP ${accessToken}`
    return fetch(url, { ...init, headers })
  }

  let response = await doRequest(nonce)
  const nextNonce = response.headers.get('DPoP-Nonce')
  if (response.status === 401 && nextNonce) response = await doRequest(nextNonce)
  return response
}

/* ------------------------------------------------------------------ CLI --- */

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const value = argv[i + 1]
    args[arg.slice(2)] = value && !value.startsWith('--') ? (i += 1, value) : true
  }
  return args
}

async function main() {
  const [, , command, ...rest] = process.argv
  const args = parseArgs(rest)
  const keyPath = args.key || './dpop-key.json'

  if (command === 'keygen') {
    if (existsSync(keyPath)) throw new Error(`already exists: ${keyPath}`)
    saveKey(keyPath, await generateKey())
    console.log(`generated ${keyPath}`)
    return
  }

  if (command === 'jkt' || command === 'proof') {
    if (!existsSync(keyPath)) throw new Error(`no key: ${keyPath} (run keygen first)`)
    const { privateJwk } = loadKey(keyPath)

    if (command === 'jkt') {
      console.log(await jkt(publicJwkOf(privateJwk)))
      return
    }
    if (!args.method || !args.url) throw new Error('proof requires --method and --url')
    console.log(
      await createProof({
        privateJwk,
        method: args.method,
        url: args.url,
        accessToken: args.token,
        nonce: args.nonce,
      }),
    )
    return
  }

  throw new Error(`unknown command: ${command ?? '(none)'} — use keygen | jkt | proof`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
