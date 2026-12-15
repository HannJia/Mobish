const { createHash, createHmac } = require('node:crypto')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

function signS3Request({ method, url, headers, payloadHash, accessKeyId, secretAccessKey, region, amzDate }) {
  const address = new URL(url)
  const added = { host: address.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate }
  const names = new Headers(headers)
  for (const [name, value] of Object.entries(added)) names.set(name, value)
  const signed = [...names.keys()].sort()
  const canonicalHeaders = signed.map(name => `${name}:${names.get(name).replace(/[ \t]+/g, ' ')}\n`).join('')
  const query = [...address.searchParams].map(pair => pair.map(encode))
  query.sort(([a, av], [b, bv]) => a === b ? (av < bv ? -1 : Number(av > bv)) : (a < b ? -1 : 1))
  const canonicalQuery = query.map(([key, value]) => `${key}=${value}`).join('&')
  const canonicalPath = address.pathname.split('/').map(part => encode(decodeURIComponent(part))).join('/')
  const signedHeaders = signed.join(';')
  const canonical = [method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const date = amzDate.slice(0, 8)
  const scope = `${date}/${region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), 's3'), 'aws4_request')
  const signature = hmac(signingKey, stringToSign).toString('hex')
  return {
    ...added,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

function createS3Backend(config, request, now = Date.now) {
  const { endpoint, bucket, prefix, pathStyle, accessKeyId, secretAccessKey, region } = config
  const address = new URL(endpoint)
  const root = pathStyle ? `${endpoint}/${bucket}/` : `${address.protocol}//${bucket}.${address.host}/`

  function send(method, path, headers = {}, body, limit) {
    const url = root + (prefix + path).split('/').map(encode).join('/')
    const payloadHash = sha256(body ?? '')
    const amzDate = new Date(now()).toISOString().replace(/[:-]|\.\d{3}/g, '')
    const signed = signS3Request({ method, url, headers, payloadHash, accessKeyId, secretAccessKey, region, amzDate })
    return request(url, { method, headers: { ...headers, ...signed }, body }, limit)
  }

  return {
    get: (path, limit) => send('GET', path, {}, undefined, limit),
    put(path, bytes, { ifMatch, ifNoneMatch }) {
      const headers = { 'content-type': 'application/json' }
      if (ifMatch !== undefined) headers['if-match'] = ifMatch
      if (ifNoneMatch !== undefined) headers['if-none-match'] = ifNoneMatch
      return send('PUT', path, headers, bytes)
    },
    del: path => send('DELETE', path),
  }
}

module.exports = { createS3Backend, signS3Request }
