const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { sign } = require('node:crypto')
const { verifyManifestSignature } = require('../app-main/updateSignature.cjs')

const releaseDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'release'))
let privateKey = process.env.UPDATE_MANIFEST_SIGNING_KEY
if (!privateKey) {
  const keyFile = process.env.UPDATE_MANIFEST_SIGNING_KEY_FILE
    || path.join(os.homedir(), '.mobish-signing', 'update-manifest-ed25519.pem')
  try {
    privateKey = fs.readFileSync(keyFile, 'utf8')
  } catch {
    throw new Error('无法读取更新清单签名私钥。请设置 UPDATE_MANIFEST_SIGNING_KEY 或 UPDATE_MANIFEST_SIGNING_KEY_FILE。')
  }
}

const bytes = fs.readFileSync(path.join(releaseDir, 'latest.yml'))
const signature = sign(null, bytes, privateKey).toString('base64') + '\n'
verifyManifestSignature(bytes, signature)
fs.writeFileSync(path.join(releaseDir, 'latest.yml.sig'), signature)
