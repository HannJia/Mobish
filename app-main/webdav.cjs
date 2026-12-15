function createWebdavBackend(config, request) {
  const authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString('base64')}`

  function send(method, path, headers = {}, body, limit) {
    const object = path.split('/').map(encodeURIComponent).join('/')
    return request(`${config.url}${object}`, { method, headers: { authorization, ...headers }, body }, limit)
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
    propfind: path => send('PROPFIND', path, { depth: '0' }),
    mkcol: path => send('MKCOL', path),
  }
}

module.exports = { createWebdavBackend }
