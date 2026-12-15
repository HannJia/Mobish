const { verify } = require('node:crypto')

const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAJYqE8alma9gg6x4ejCxhXjjhmbYe0nHapQVg0SsWEQE=
-----END PUBLIC KEY-----`

class ManifestSignatureError extends Error {
  constructor() {
    super('更新清单签名缺失或无效。')
    this.name = 'ManifestSignatureError'
  }
}

function verifyManifestSignature(bytes, sigText, publicKey = UPDATE_PUBLIC_KEY) {
  const base64 = sigText.replace(/\r?\n$/, '')
  const signature = Buffer.from(base64, 'base64')
  if (signature.length !== 64 || signature.toString('base64') !== base64
    || !verify(null, bytes, publicKey, signature)) {
    throw new ManifestSignatureError()
  }
}

function isManifestSignatureError(error) {
  return error instanceof ManifestSignatureError
}

module.exports = { UPDATE_PUBLIC_KEY, verifyManifestSignature, ManifestSignatureError, isManifestSignatureError }
