// 部署网页版（app.mobish.cn）。使用系统自带的 OpenSSH（ssh / scp）和 tar。
//
// 用法（在仓库根目录运行；先 npm run build:web）：
//   node scripts/deploy-web.mjs check                         只检查本机构建，不连服务器
//   node scripts/deploy-web.mjs upload [--dry-run]            检查、上传 dist-web/ 并切换到新版本
//   node scripts/deploy-web.mjs rollback [--dry-run]          切回上一个版本（再运行一次就切回来）
//   node scripts/deploy-web.mjs verify [--url https://app.mobish.cn]   检查线上响应头、缓存和版本号
//
// 连接参数（命令行优先，其次环境变量）：
//   --host <地址或 ~/.ssh/config 里的别名>   或 MOBISH_APP_HOST
//   --user <登录用户>                        或 MOBISH_APP_USER（不填就用 ssh 配置里的）
//   --key  <私钥路径>                        或 MOBISH_APP_KEY（不填就用 ssh 配置或 ssh-agent）
//
// 服务器上的目录（首次部署前按 deploy/web/README.md 建好，属主设为登录用户）：
//   /var/www/mobish-app/releases/<时间>-<版本>/   每次上传一份，保留最近 5 份
//   /var/www/mobish-app/current                  当前版本（nginx 的 root）
//   /var/www/mobish-app/previous                 上一个版本（还开着旧页面的人从这里加载旧代码）

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, relative, resolve, extname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = resolve(fileURLToPath(import.meta.url), '../..')
const NGINX_CONF = join(REPO, 'deploy/web/nginx/mobish-app.conf')
const HEADERS_CONF = join(REPO, 'deploy/web/nginx/mobish-app-headers.conf')
const APP_ROOT = '/var/www/mobish-app'
const KEEP = 5
const DEFAULT_URL = 'https://app.mobish.cn'
// 程序自己按二进制读取的文件，不需要正确的类型（nginx 回 application/octet-stream）。
const BINARY_OK = new Set(['', '.traineddata', '.bcmap', '.pfb'])
const DEV_ORIGINS = new Set(['http://localhost:5173'])
const WEB_ONLY_DIRECTIVES = "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
// OCR 引擎在后台线程里用 data: 地址读取自带的识别程序；网页版不放行会在控制台报错、改走备用方式（2026-12-14 在 Chromium 里看到）。
const WEB_EXTRA_SOURCES = { 'connect-src': ['data:'] }

/** 读 add_header 行，返回 小写头名 → 值。 */
export function parseAddHeaders(text) {
  const headers = new Map()
  for (const match of text.matchAll(/^\s*add_header\s+([\w-]+)\s+"([^"]*)"/gm)) headers.set(match[1].toLowerCase(), match[2])
  return headers
}

/** nginx 配置里 types {} 登记过的扩展名（带点、小写）。 */
export function parseTypes(text) {
  const block = text.match(/^\s*types\s*\{([^}]*)\}/m)?.[1] || ''
  const extensions = new Set()
  for (const line of block.split(';')) {
    const [, ...exts] = line.trim().split(/\s+/)
    for (const ext of exts) if (ext) extensions.add(`.${ext.toLowerCase()}`)
  }
  return extensions
}

/** 由 index.html 里桌面版的安全策略推出网页版应下发的：去掉开发服务器地址，放行后台线程要读的 data: 地址，补上只有响应头才生效的几条。 */
export function webCspFromDesktop(indexHtml) {
  const content = indexHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)?.[1]
  if (!content) throw new Error('index.html 里没有安全策略')
  const directives = content.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const [name, ...sources] = part.split(/\s+/).filter(token => !DEV_ORIGINS.has(token))
    return [name, ...sources, ...(WEB_EXTRA_SOURCES[name] || [])].join(' ')
  })
  return `${directives.join('; ')}; ${WEB_ONLY_DIRECTIVES}`
}

function walk(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(path))
    else files.push(path)
  }
  return files
}

/** 上传前检查本机构建。返回 { problems, notes }，problems 不为空就不上传。 */
export function checkBuild({ dir, version, commit, conf }) {
  const problems = []
  const notes = []
  const index = join(dir, 'index.html')
  if (!existsSync(index)) return { problems: [`没有找到 ${relative(REPO, index) || index}，请先运行 npm run build:web`], notes }
  if (/http-equiv="Content-Security-Policy"/.test(readFileSync(index, 'utf8'))) {
    problems.push('index.html 里还有安全策略，这不是网页版构建，请运行 npm run build:web')
  }
  let built = {}
  try { built = JSON.parse(readFileSync(join(dir, 'version.json'), 'utf8')) }
  catch { problems.push('没有可读的 version.json，请运行 npm run build:web') }
  if (built.version && built.version !== version) problems.push(`构建的版本是 ${built.version}，package.json 是 ${version}，请重新构建`)
  if (built.commit && commit && built.commit !== commit) notes.push(`构建时的提交是 ${built.commit}，当前是 ${commit}；如果之后改过代码，请重新构建`)

  const known = parseTypes(conf)
  const unknown = new Map()
  let bytes = 0
  const files = walk(dir)
  for (const file of files) {
    bytes += statSync(file).size
    const ext = extname(file).toLowerCase()
    if (known.has(ext) || BINARY_OK.has(ext)) continue
    if (!unknown.has(ext)) unknown.set(ext, [])
    unknown.get(ext).push(relative(dir, file))
  }
  for (const [ext, list] of unknown) {
    problems.push(`nginx 配置的 types 里没有 ${ext}（${list.length} 个文件，例如 ${list[0]}），先在 deploy/web/nginx/mobish-app.conf 登记`)
  }
  notes.push(`${files.length} 个文件，共 ${(bytes / 1024 / 1024).toFixed(1)} MB`)
  return { problems, notes }
}

/** 在服务器上解包、沿用没变文件的修改时间、切换 current / previous、清理旧版本。 */
export function remoteUploadScript(name, version) {
  return `set -eu
ROOT=${APP_ROOT}
NEW="$ROOT/releases/${name}"
ARCHIVE=/tmp/mobish-app-${name}.tar.gz
test -d "$ROOT/releases"
test ! -e "$NEW"
mkdir "$NEW"
if ! tar -xzf "$ARCHIVE" -C "$NEW" || ! test -f "$NEW/index.html" || ! grep -q '"version":"${version}"' "$NEW/version.json"; then
  rm -rf -- "$NEW" "$ARCHIVE"
  echo "上传的文件不完整或版本号不对，已删除，线上没有变化" >&2
  exit 1
fi
rm -f "$ARCHIVE"
chmod -R a+rX "$NEW"
PREV=$(readlink -f "$ROOT/current" || true)
if [ -n "$PREV" ] && [ -d "$PREV" ]; then
  # 内容没变的 OCR、PDF 文件沿用上一版的修改时间，浏览器缓存继续有效。
  (cd "$NEW" && find ocr-assets pdfjs-assets -type f | while IFS= read -r f; do
    if [ -f "$PREV/$f" ] && cmp -s "$f" "$PREV/$f"; then touch -r "$PREV/$f" "$f"; fi
  done)
  ln -sfn "$PREV" "$ROOT/previous.tmp" && mv -Tf "$ROOT/previous.tmp" "$ROOT/previous"
fi
ln -sfn "$NEW" "$ROOT/current.tmp" && mv -Tf "$ROOT/current.tmp" "$ROOT/current"
CUR_NAME=$(basename "$(readlink -f "$ROOT/current")")
PREV_NAME=$(basename "$(readlink -f "$ROOT/previous" || echo none)")
cd "$ROOT/releases"
ls -1 | sort -r | tail -n +${KEEP + 1} | while IFS= read -r d; do
  [ "$d" = "$CUR_NAME" ] || [ "$d" = "$PREV_NAME" ] || rm -rf -- "$d"
done
echo "已切换到 ${name}"
`
}

export function remoteRollbackScript() {
  return `set -eu
ROOT=${APP_ROOT}
CUR=$(readlink -f "$ROOT/current")
PREV=$(readlink -f "$ROOT/previous" || true)
if [ -z "$PREV" ] || [ ! -d "$PREV" ]; then echo "没有上一个版本，不能回滚" >&2; exit 1; fi
ln -sfn "$PREV" "$ROOT/current.tmp" && mv -Tf "$ROOT/current.tmp" "$ROOT/current"
ln -sfn "$CUR" "$ROOT/previous.tmp" && mv -Tf "$ROOT/previous.tmp" "$ROOT/previous"
echo "已切到 $(basename "$PREV")；再运行一次 rollback 就切回 $(basename "$CUR")"
`
}

/** 检查线上响应。fetchImpl 可替换，便于测试。返回发现的问题（空数组表示都对）。 */
export async function verifySite(baseUrl, { version, csp, fetchImpl = fetch }) {
  const problems = []
  const base = baseUrl.replace(/\/+$/, '')
  const get = async (path, method = 'GET') => {
    try { return await fetchImpl(base + path, { method, redirect: 'manual' }) }
    catch (error) { problems.push(`${path} 连不上：${error.message}`); return undefined }
  }
  const expectHeader = (path, response, name, test, want) => {
    const value = response.headers.get(name)
    if (!test(value || '')) problems.push(`${path} 的 ${name} 是「${value ?? '（没有）'}」，应为 ${want}`)
  }
  const page = async (path, { cache, type, method = 'HEAD' }) => {
    const response = await get(path, method)
    if (!response) return undefined
    if (response.status !== 200) { problems.push(`${path} 返回 ${response.status}，应为 200`); return undefined }
    expectHeader(path, response, 'cache-control', value => value === cache, cache)
    expectHeader(path, response, 'content-type', value => value.split(';')[0].trim() === type, type)
    expectHeader(path, response, 'x-content-type-options', value => value === 'nosniff', 'nosniff')
    return response
  }

  const index = await page('/', { cache: 'no-cache', type: 'text/html', method: 'GET' })
  if (index) {
    expectHeader('/', index, 'content-security-policy', value => value === csp, '与 mobish-app-headers.conf 相同')
    expectHeader('/', index, 'strict-transport-security', value => value.startsWith('max-age='), 'max-age=…')
    expectHeader('/', index, 'x-frame-options', value => value === 'DENY', 'DENY')
    const html = await index.text()
    const script = html.match(/<script[^>]+src="\.?\/?(assets\/[^"]+\.js)"/)?.[1]
    if (!script) problems.push('首页里找不到入口脚本')
    else await page(`/${script}`, { cache: 'public, max-age=31536000, immutable', type: 'text/javascript' })
  }
  const versionResponse = await page('/version.json', { cache: 'no-store', type: 'application/json', method: 'GET' })
  if (versionResponse) {
    const online = (await versionResponse.json().catch(() => ({}))).version
    if (online !== version) problems.push(`线上版本是 ${online ?? '（读不到）'}，本机是 ${version}`)
  }
  await page('/ocr-assets/worker.min.js', { cache: 'no-cache', type: 'text/javascript' })
  await page('/pdfjs-assets/wasm/openjpeg.wasm', { cache: 'no-cache', type: 'application/wasm' })
  const missing = await get('/no-such-page')
  if (missing && missing.status !== 404) problems.push(`不存在的路径返回 ${missing.status}，应为 404`)
  if (base.startsWith('https://')) {
    let plain
    try { plain = await fetchImpl(`http://${base.slice('https://'.length)}/`, { method: 'HEAD', redirect: 'manual' }) }
    catch { plain = undefined }
    if (!plain) problems.push('http:// 连不上（应跳转到 https）')
    else if (![301, 308].includes(plain.status) || !(plain.headers.get('location') || '').startsWith(`${base}/`)) {
      problems.push(`http:// 返回 ${plain.status}，应跳转到 ${base}/`)
    }
  }
  return problems
}

function fail(message) { console.error(`错误：${message}`); process.exit(1) }

function gitCommit() {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : ''
}

function localExpectations() {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  const csp = parseAddHeaders(readFileSync(HEADERS_CONF, 'utf8')).get('content-security-policy')
  return { version: pkg.version, csp }
}

async function main() {
  const args = process.argv.slice(2)
  const flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
  const command = args[0]
  const dryRun = args.includes('--dry-run')
  if (!['check', 'upload', 'rollback', 'verify'].includes(command)) fail('第一个参数应为 check、upload、rollback 或 verify。用法见脚本开头注释。')

  const { version, csp } = localExpectations()
  if (command === 'verify') {
    const url = flag('url') || DEFAULT_URL
    const problems = await verifySite(url, { version, csp })
    if (problems.length) { for (const problem of problems) console.error(`✗ ${problem}`); process.exit(1) }
    console.log(`✓ ${url} 响应头、缓存规则和版本号（${version}）都对。`)
    return
  }

  if (command !== 'rollback') {
    const dir = join(REPO, 'dist-web')
    const { problems, notes } = checkBuild({ dir, version, commit: gitCommit(), conf: readFileSync(NGINX_CONF, 'utf8') })
    for (const note of notes) console.log(`· ${note}`)
    if (problems.length) { for (const problem of problems) console.error(`✗ ${problem}`); process.exit(1) }
    console.log(`✓ dist-web 可以上传（版本 ${version}）。`)
    if (command === 'check') return
  }

  const host = flag('host') || process.env.MOBISH_APP_HOST
  const user = flag('user') || process.env.MOBISH_APP_USER
  const key = flag('key') || process.env.MOBISH_APP_KEY
  if (!host && !dryRun) fail('缺少服务器地址：--host 或环境变量 MOBISH_APP_HOST')
  if (key && !dryRun && !existsSync(key)) fail(`找不到私钥文件：${key}`)
  const target = `${user ? `${user}@` : ''}${host || '<服务器>'}`
  const sshOptions = [...(key ? ['-i', key, '-o', 'IdentitiesOnly=yes'] : []), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new']
  const run = (bin, argv, input) => {
    console.log(`${dryRun ? '[演练] ' : '$ '}${[basename(bin), ...argv].map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`)
    if (dryRun) { if (input) console.log(input.replace(/^/gm, '    ')); return }
    const result = spawnSync(bin, argv, { stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit', input, encoding: 'utf8' })
    if (result.status !== 0) fail(`${basename(bin)} 执行失败（退出码 ${result.status}）`)
  }

  if (command === 'rollback') {
    run('ssh', [...sshOptions, target, 'sh -s'], remoteRollbackScript())
    if (!dryRun) console.log('回滚完成。运行 node scripts/deploy-web.mjs verify 检查（版本号对不上是正常的）。')
    return
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const name = `${stamp}-${version}`
  const archive = join(tmpdir(), `mobish-app-${name}.tar.gz`)
  // Windows 用系统自带的 bsdtar：Git Bash 里的 GNU tar 会把 C:\ 开头的路径当成远程主机。
  const systemTar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  run(existsSync(systemTar) ? systemTar : 'tar', ['-czf', archive, '-C', join(REPO, 'dist-web'), '.'])
  run('scp', [...sshOptions, archive, `${target}:/tmp/mobish-app-${name}.tar.gz`])
  if (!dryRun) rmSync(archive, { force: true })
  run('ssh', [...sshOptions, target, 'sh -s'], remoteUploadScript(name, version))
  console.log(dryRun ? '演练结束，没有连接服务器。' : '网页版已更新。运行 node scripts/deploy-web.mjs verify 检查线上响应；出问题时运行 rollback。')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
