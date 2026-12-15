import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkBuild, parseAddHeaders, parseTypes, remoteRollbackScript, remoteUploadScript, verifySite, webCspFromDesktop } from './deploy-web.mjs'

const root = join(__dirname, '..')
const conf = readFileSync(join(root, 'deploy/web/nginx/mobish-app.conf'), 'utf8')
const headers = parseAddHeaders(readFileSync(join(root, 'deploy/web/nginx/mobish-app-headers.conf'), 'utf8'))
const csp = headers.get('content-security-policy')!

describe('网页版 nginx 配置', () => {
  it('安全策略和 index.html 一致，只去掉开发服务器、补上响应头才生效的几条', () => {
    expect(csp).toBe(webCspFromDesktop(readFileSync(join(root, 'index.html'), 'utf8')))
    expect(csp).not.toContain('localhost:5173')
    expect(csp).not.toContain('upgrade-insecure-requests')
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toMatch(/connect-src [^;]* data:;/)
  })

  it('每个带 add_header 的 location 都重新引入安全响应头', () => {
    const blocks = conf.split(/\n\s*location /).slice(1)
    for (const block of blocks.filter(text => text.includes('add_header'))) {
      expect(block).toContain('include snippets/mobish-app-headers.conf;')
    }
    expect(blocks.length).toBeGreaterThan(5)
  })

  it('写明 mjs 和 wasm 的类型，不依赖系统自带的表', () => {
    const types = parseTypes(conf)
    for (const ext of ['.html', '.js', '.mjs', '.css', '.wasm', '.json', '.woff2']) expect(types.has(ext)).toBe(true)
    expect(conf).toMatch(/text\/javascript\s+js mjs;/)
    expect(conf).toMatch(/application\/wasm\s+wasm;/)
  })
})

describe('上传前检查构建', () => {
  let dir = ''
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })
  function build(files: Record<string, string>) {
    dir = mkdtempSync(join(tmpdir(), 'mobish-web-'))
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true })
      writeFileSync(join(dir, name), content)
    }
    return dir
  }

  it('网页版构建、版本一致、类型都登记过就通过', () => {
    const result = checkBuild({ dir: build({
      'index.html': '<!doctype html><script type="module" src="./assets/index-a1.js"></script>',
      'version.json': '{"version":"1.2.10","commit":"abc1234"}',
      'assets/index-a1.js': '', 'assets/pdf.worker-b2.mjs': '', 'ocr-assets/models/chi_sim.traineddata': '',
      'pdfjs-assets/cmaps/GBK-H.bcmap': '', 'ocr-assets/models/LICENSE': '',
    }), version: '1.2.10', commit: 'abc1234', conf })
    expect(result.problems).toEqual([])
    expect(result.notes.at(-1)).toMatch(/^7 个文件/)
  })

  it('桌面版构建、版本不对、类型没登记都拦下；提交不同只提醒', () => {
    const result = checkBuild({ dir: build({
      'index.html': '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
      'version.json': '{"version":"1.2.9","commit":"old0000"}',
      'assets/font-c3.otf': '',
    }), version: '1.2.10', commit: 'abc1234', conf })
    expect(result.problems).toHaveLength(3)
    expect(result.problems[0]).toContain('npm run build:web')
    expect(result.problems[1]).toContain('1.2.9')
    expect(result.problems[2]).toContain('.otf')
    expect(result.notes[0]).toContain('old0000')
  })

  it('没有构建时直接提示先构建', () => {
    expect(checkBuild({ dir: build({}), version: '1.2.10', commit: '', conf }).problems[0]).toContain('npm run build:web')
  })
})

describe('服务器上的切换脚本', () => {
  it('上传：先保留上一版，再原子切换，清理时不删 current 和 previous', () => {
    const script = remoteUploadScript('20261214120000-1.2.10', '1.2.10')
    expect(script.indexOf('$ROOT/previous"')).toBeLessThan(script.indexOf('$ROOT/current"\n'))
    expect(script).toContain('mv -Tf "$ROOT/current.tmp" "$ROOT/current"')
    expect(script).toContain('grep -q \'"version":"1.2.10"\'')
    expect(script).toContain('cmp -s "$f" "$PREV/$f"; then touch -r')
    expect(script).toContain('[ "$d" = "$CUR_NAME" ] || [ "$d" = "$PREV_NAME" ] || rm -rf')
  })

  it('回滚：current 和 previous 互换，没有上一版就停下', () => {
    const script = remoteRollbackScript()
    expect(script).toContain('没有上一个版本')
    expect(script).toContain('ln -sfn "$PREV" "$ROOT/current.tmp"')
    expect(script).toContain('ln -sfn "$CUR" "$ROOT/previous.tmp"')
  })
})

describe('核对线上响应', () => {
  const base = 'https://app.mobish.cn'
  const common = {
    'x-content-type-options': 'nosniff', 'content-security-policy': csp,
    'strict-transport-security': 'max-age=31536000', 'x-frame-options': 'DENY',
  }
  type Route = { status?: number, headers?: Record<string, string>, body?: string }
  function site(overrides: Record<string, Route> = {}) {
    const routes: Record<string, Route> = {
      [`${base}/`]: { headers: { 'cache-control': 'no-cache', 'content-type': 'text/html; charset=utf-8' },
        body: '<script type="module" crossorigin src="./assets/index-a1.js"></script>' },
      [`${base}/assets/index-a1.js`]: { headers: { 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'text/javascript; charset=utf-8' } },
      [`${base}/version.json`]: { headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }, body: '{"version":"1.2.10"}' },
      [`${base}/ocr-assets/worker.min.js`]: { headers: { 'cache-control': 'no-cache', 'content-type': 'text/javascript; charset=utf-8' } },
      [`${base}/pdfjs-assets/wasm/openjpeg.wasm`]: { headers: { 'cache-control': 'no-cache', 'content-type': 'application/wasm' } },
      [`${base}/no-such-page`]: { status: 404 },
      'http://app.mobish.cn/': { status: 301, headers: { location: `${base}/` } },
      ...overrides,
    }
    return async (url: string) => {
      const route = routes[url]
      if (!route) throw new Error('connect failed')
      const all = { ...common, ...route.headers }
      return { status: route.status ?? 200, headers: { get: (name: string) => all[name as keyof typeof all] ?? null },
        text: async () => route.body ?? '', json: async () => JSON.parse(route.body ?? '{}') }
    }
  }

  it('配置正确时没有问题', async () => {
    expect(await verifySite(base, { version: '1.2.10', csp, fetchImpl: site() })).toEqual([])
  })

  it('指出缓存、类型、版本和跳转上的问题', async () => {
    const problems = await verifySite(base, { version: '1.2.10', csp, fetchImpl: site({
      [`${base}/version.json`]: { headers: { 'cache-control': 'max-age=600', 'content-type': 'application/json' }, body: '{"version":"1.2.9"}' },
      [`${base}/pdfjs-assets/wasm/openjpeg.wasm`]: { headers: { 'cache-control': 'no-cache', 'content-type': 'application/octet-stream' } },
      'http://app.mobish.cn/': { status: 200 },
    }) })
    expect(problems).toEqual([
      '/version.json 的 cache-control 是「max-age=600」，应为 no-store',
      '线上版本是 1.2.9，本机是 1.2.10',
      '/pdfjs-assets/wasm/openjpeg.wasm 的 content-type 是「application/octet-stream」，应为 application/wasm',
      'http:// 返回 200，应跳转到 https://app.mobish.cn/',
    ])
  })
})
