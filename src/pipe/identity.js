const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { readJsonFile, writeJsonFile } = require('../jsonfile')

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(buf) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31]
  return out
}

const sha256 = (b) => crypto.createHash('sha256').update(b).digest()
const sha256Hex = (b) => crypto.createHash('sha256').update(b).digest('hex')

function pcidOf(pubRaw) {
  return base32(sha256(pubRaw).subarray(0, 13)).slice(0, 20)
}

const newLabel = () => base32(crypto.randomBytes(16))
const labelHash = (label) => sha256Hex(Buffer.from(label, 'utf8'))
const PCID_RE = /^[a-z2-7]{20}$/
const LABEL_RE = /^[a-z2-7]{26}$/

const signedString = (relayHost, pcid, nonce) => 'hubpipe-control-v1\n' + relayHost + '\n' + pcid + '\n' + nonce

function fromPrivateKey(privateKey) {
  const key = typeof privateKey === 'string' ? crypto.createPrivateKey(privateKey) : privateKey
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The pipe identity is not an Ed25519 key.')
  const pubRaw = Buffer.from(crypto.createPublicKey(key).export({ format: 'jwk' }).x, 'base64url')
  return {
    privateKey: key,
    pubRaw,
    pub: pubRaw.toString('base64url'),
    pcid: pcidOf(pubRaw),
    sign: (relayHost, nonce) => crypto.sign(null, Buffer.from(signedString(relayHost, pcidOf(pubRaw), nonce), 'utf8'), key).toString('base64url'),
  }
}

const newIdentity = () => fromPrivateKey(crypto.generateKeyPairSync('ed25519').privateKey)

function loadIdentity(dir) {
  const j = readJsonFile(path.join(dir, 'identity.json'), null)
  if (!j || typeof j.privateKey !== 'string') return null
  const id = fromPrivateKey(j.privateKey)
  if (j.pcid && j.pcid !== id.pcid) throw new Error('identity.json: the pcid does not match the key.')
  return id
}

function ensureIdentity(dir) {
  const have = loadIdentity(dir)
  if (have) return { identity: have, made: false }
  const id = newIdentity()
  fs.mkdirSync(dir, { recursive: true })
  writeJsonFile(path.join(dir, 'identity.json'), {
    pcid: id.pcid, pub: id.pub, privateKey: id.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  })
  return { identity: id, made: true }
}

module.exports = { base32, pcidOf, newLabel, labelHash, signedString, fromPrivateKey, newIdentity, loadIdentity, ensureIdentity, sha256Hex, PCID_RE, LABEL_RE }
