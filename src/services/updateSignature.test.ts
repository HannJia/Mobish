import { describe, expect, it } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'

const requireLocal = createRequire(path.resolve('app-main/main.js'))
const { ManifestSignatureError, verifyManifestSignature } = requireLocal('./updateSignature.cjs')

describe('update manifest signatures', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const bytes = Buffer.from('version: 1.0.3\n')
  const signature = sign(null, bytes, privateKey).toString('base64')

  it('verifies the original bytes with the matching public key', () => {
    expect(() => verifyManifestSignature(bytes, signature, publicKey)).not.toThrow()
    expect(() => verifyManifestSignature(bytes, signature + '\n', publicKey)).not.toThrow()
  })

  it('rejects a different public key', () => {
    const other = generateKeyPairSync('ed25519')
    expect(() => verifyManifestSignature(bytes, signature, other.publicKey)).toThrow(ManifestSignatureError)
  })

  it.each(['version: 1.0.4\n', 'version: 1.0.3\r\n'])('rejects changed manifest bytes %j', changed => {
    expect(() => verifyManifestSignature(Buffer.from(changed), signature, publicKey)).toThrow(ManifestSignatureError)
  })

  it.each(['!' + signature, Buffer.alloc(63).toString('base64')])('rejects invalid signature text %j', invalid => {
    expect(() => verifyManifestSignature(bytes, invalid, publicKey)).toThrow(ManifestSignatureError)
  })
})
