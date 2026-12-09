#!/usr/bin/env node
/**
 * 运维记录列表的界面回归（2026-12-08，CDP，零第三方依赖）。
 *
 * 覆盖
 * ----
 * * 每页条数：选 20 / 50 后表格行数真的变（原先 pageSize 受控导致选择无效）；
 * * 标签列位置：表头顺序里「标签」紧跟「类型」，且不再是右固定列；
 * * 列宽：现象明显变宽，系统 / 公司 / 耗时(分) / 操作 变窄（与旧值对比）。
 *
 * 截图：docs/screenshots/29-incidents-layout.png
 * 用法：node tools/verify_incidents_layout.mjs（需先 npm run build）
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const SHOTS = join(ROOT, 'docs', 'screenshots')
const TOKEN = 'incidents-layout-20261208'

const results = []
const sleep = ms => new Promise(r => setTimeout(r, ms))
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS ' : 'FAIL '}${label}${detail ? '  ' + detail : ''}`)
  results.push(ok)
}
function freePort() {
  return new Promise(res => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) })
  })
}
async function waitFor(label, probe, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { if (await probe()) return true } catch { /* 未就绪 */ }
    await sleep(200)
  }
  throw new Error(`${label} 超时`)
}

let backend, chrome, ws
let dataDir, profileDir
let seq = 0
const pending = new Map()
function cdp(method, params = {}) {
  const id = ++seq
  return new Promise((res, rej) => {
    pending.set(id, { res, rej })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails)
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}
async function shot(name) {
  const data = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(SHOTS, name), Buffer.from(data.data, 'base64'))
  check(`截图 ${name}`, existsSync(join(SHOTS, name)))
}

/** 当前渲染的行数 / 表头列名与像素宽 / 分页选择器文案 */
const PROBE = `(() => {
  const ths = [...document.querySelectorAll('.n-data-table-thead .n-data-table-th')];
  const rows = [...document.querySelectorAll('.n-data-table-tbody .n-data-table-tr')];
  const sizeSel = [...document.querySelectorAll('.n-pagination .n-base-selection')]
    .map(s => s.textContent.trim())[0] || '';
  const scroller = document.querySelector('.n-data-table-base-table-body .n-scrollbar-container')
    || document.querySelector('.n-data-table-base-table-body');
  return JSON.stringify({
    rowCount: rows.length,
    sizeSel,
    headers: ths.map(th => th.innerText.replace(/\\s+/g, ' ').trim()),
    widths: ths.map(th => Math.round(th.getBoundingClientRect().width)),
    lefts: ths.map(th => Math.round(th.getBoundingClientRect().left)),
    viewport: scroller ? { client: scroller.clientWidth, scroll: scroller.scrollWidth, x: Math.round(scroller.scrollLeft) } : null,
  });
})()`

async function readTable() {
  return JSON.parse(await evaluate(PROBE))
}

/** 等下载目录里出现一个已完成的文件（Chrome 下载中会留 .crdownload） */
async function waitForFile(dir, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const names = readdirSync(dir).filter(n => !n.endsWith('.crdownload'))
    if (names.length) {
      const name = names[0]
      const path = join(dir, name)
      const size = statSync(path).size
      if (size > 0) return { name, path, size }
    }
    await sleep(300)
  }
  return null
}

/** 用 zip 目录里的 xl/media 数量判断导出的 xlsx 是否真的带图 */
const COUNT_MEDIA = 'import sys,zipfile;' +
  'z=zipfile.ZipFile(sys.argv[1]);' +
  'print(len([n for n in z.namelist() if n.startswith("xl/media/")]))'

/** 造一张 Pillow/浏览器都能正常解码的 PNG（输出 base64） */
const GEN_PNG = 'import base64,io;' +
  'from PIL import Image;' +
  'b=io.BytesIO();' +
  'Image.new("RGB",(320,200),(23,58,99)).save(b,"PNG");' +
  'print(base64.b64encode(b.getvalue()).decode())'

/** 点开「每页条数」下拉并选一项 */
async function pickPageSize(size) {
  await evaluate(`(() => {
    const sel = document.querySelector('.n-pagination .n-base-selection');
    sel && sel.click();
    return !!sel;
  })()`)
  await sleep(450)
  await evaluate(`(() => {
    const hit = [...document.querySelectorAll('.n-base-select-option')]
      .find(o => o.textContent.trim() === '${size} / 页'
                || o.textContent.trim() === '${size}');
    hit && hit.click();
    return !!hit;
  })()`)
  await sleep(600)
}

async function main() {
  if (!existsSync(CHROME)) throw new Error('未找到 Chrome：' + CHROME)
  if (!existsSync(join(ROOT, 'frontend', 'dist', 'index.html')))
    throw new Error('前端未构建，请先 npm run build')
  mkdirSync(SHOTS, { recursive: true })

  dataDir = mkdtempSync(join(tmpdir(), 'onlyone_layout_'))
  profileDir = mkdtempSync(join(tmpdir(), 'onlyone_layout_chrome_'))
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`

  backend = spawn('py', ['-3', join(ROOT, 'backend', 'run.py'),
                         '--no-window', '--port', String(port)], {
    cwd: join(ROOT, 'backend'),
    env: { ...process.env, ONLYONE_TOKEN: TOKEN, ONLYONE_DATA_DIR: dataDir },
    stdio: 'ignore',
  })
  await waitFor('后端就绪', async () => (await fetch(base + '/api/meta/status')).ok)

  async function api(path, method = 'GET', body) {
    const r = await fetch(base + path, {
      method,
      headers: { 'X-OnlyOne-Token': TOKEN, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`)
    return r.json()
  }

  // 25 条：足够区分 10 / 20 / 50 三档
  // 最新一条（i=25）额外贴一张截图，供「导出 Excel 带图」用。
  // 这里现造 PNG 而不是用仓库里的 PNG_1PX：那张 1×1 的测试图 Pillow 解不开（数据流截断），
  // 导出时会按"无法解码"跳过，测的就不是主流程了。
  const pngB64 = spawnSync('py', ['-3', '-c', GEN_PNG], { encoding: 'utf8' }).stdout.trim()
  if (!pngB64) throw new Error('生成测试 PNG 失败')
  const img = await api('/api/attachments/images', 'POST', {
    data: 'data:image/png;base64,' + pngB64, name: 'shot.png',
  })
  const richDoc = images => JSON.stringify({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'MRP 需求数量翻倍，已截图留证' }] },
      ...images.map(src => ({ type: 'image', attrs: { src } })),
    ],
  })

  for (let i = 1; i <= 25; i++) {
    const created = await api('/api/biz/incidents', 'POST', { data: {
      occurred_at: `2026-11-${String(i).padStart(2, '0')} 09:00`,
      category: i % 2 ? 'BUG' : '优化',
      system: i % 2 ? 'SAP-PP' : 'SAP-MM',
      proposer: '张工',
      company: '信息中心',
      symptom: i === 25
        ? richDoc([img.url])
        : `第 ${i} 条：MRP 需求数量在运行后翻倍，需核对上层生产订单与库存预留的取数逻辑是否一致`,
      status: i % 3 ? 'open' : 'closed',
      duration_min: 30 + i,
    } })
    // 列表按发生时间倒序，标签挂在最新的三条上，保证第一页就能看到 chip
    if (i >= 23 && created?.entry_id) {
      await api(`/api/entries/${created.entry_id}/tags`, 'PUT', { tags: ['MRP', '根因分析'] })
    }
  }

  const chromePort = await freePort()
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-allow-origins=*',
    `--remote-debugging-port=${chromePort}`, `--user-data-dir=${profileDir}`,
    '--window-size=1600,950', 'about:blank',
  ], { stdio: 'ignore' })
  const devtools = `http://127.0.0.1:${chromePort}`
  await waitFor('Chrome 就绪', async () => (await fetch(devtools + '/json/version')).ok)
  const targets = await (await fetch(devtools + '/json/list')).json()
  const page = targets.find(t => t.type === 'page')
  if (!page) throw new Error('没有 page target')

  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')) })
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (!msg.id || !pending.has(msg.id)) return
    const { res, rej } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
  }
  await cdp('Page.enable')
  await cdp('Runtime.enable')

  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=incidents` })
  await waitFor('运维记录就绪', async () => await evaluate(
    `!!document.querySelector('.n-data-table-tbody') && document.body.innerText.includes('运维记录')`))
  await sleep(800)
  // 全新数据目录会弹「首次启动向导」，挡住表格，先跳过（与本次改动无关）
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.n-modal button')]
      .find(b => b.textContent.trim() === '跳过');
    btn && btn.click();
    return !!btn;
  })()`)
  await sleep(500)

  // ---------------------------------------------------------- 列布局
  const t0 = await readTable()
  console.log('表头：', JSON.stringify(t0.headers))
  console.log('列宽：', JSON.stringify(t0.widths))
  console.log('左边界：', JSON.stringify(t0.lefts))
  console.log('滚动视口：', JSON.stringify(t0.viewport))
  const tagIdx = t0.headers.indexOf('标签')
  const typeIdx = t0.headers.indexOf('类型')
  check('标签列紧跟类型', tagIdx === typeIdx + 1, `类型=${typeIdx} 标签=${tagIdx}`)
  const fixedRight = await evaluate(`(() => {
    const ths = [...document.querySelectorAll('.n-data-table-thead .n-data-table-th')];
    return ths.filter(th => th.className.includes('fixed-right'))
      .map(th => th.innerText.replace(/\\s+/g, ' ').trim()).join(',');
  })()`)
  check('标签列不再是右固定列', !fixedRight.includes('标签'), `固定列=${fixedRight}`)

  const w = name => t0.widths[t0.headers.indexOf(name)] ?? 0
  check('现象列 ≥ 300px', w('现象') >= 300, `现象=${w('现象')}`)
  check('系统列 ≤ 110px', w('系统') <= 110, `系统=${w('系统')}`)
  check('公司列 ≤ 96px', w('公司') <= 96, `公司=${w('公司')}`)
  check('耗时列 ≤ 90px', w('耗时(分)') <= 90, `耗时=${w('耗时(分)')}`)
  check('操作列 ≤ 130px', w('操作') <= 130, `操作=${w('操作')}`)
  check('默认每页 10 条', t0.rowCount === 10, `rows=${t0.rowCount}`)

  // 标签仍渲染成 chip（换位置不能把内容弄丢）
  const chipInfo = await evaluate(`(() => {
    const ths = [...document.querySelectorAll('.n-data-table-thead .n-data-table-th')];
    const idx = ths.findIndex(th => th.innerText.trim() === '标签');
    const rows = [...document.querySelectorAll('.n-data-table-tbody .n-data-table-tr')];
    const inTagCol = rows.map(tr => tr.children[idx]?.querySelectorAll('.tag-chip').length || 0);
    return JSON.stringify({ total: inTagCol.reduce((a, b) => a + b, 0), rowsWithTag: inTagCol.filter(n => n).length });
  })()`)
  const chips = JSON.parse(chipInfo)
  check('标签列渲染 chip', chips.total >= 6 && chips.rowsWithTag === 3, chipInfo)

  // ---------------------------------------------------------- 每页条数
  await pickPageSize(20)
  const t20 = await readTable()
  check('选 20 / 页 → 渲染 20 行', t20.rowCount === 20, `rows=${t20.rowCount} sel=${t20.sizeSel}`)

  await pickPageSize(50)
  const t50 = await readTable()
  check('选 50 / 页 → 渲染 25 行（全部）', t50.rowCount === 25, `rows=${t50.rowCount} sel=${t50.sizeSel}`)

  // 翻页后条数仍生效（受控 pageSize 不该被重置）
  await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.n-pagination button')]
      .find(b => b.textContent.trim() === '2' || b.innerText.trim() === '2');
    btn && btn.click();
  })()`)
  await sleep(400)
  const t50b = await readTable()
  check('50 / 页在翻页后仍生效', t50b.sizeSel.startsWith('50'), `sel=${t50b.sizeSel}`)

  // 切页签再回来：App.vue 用 v-if，组件会卸载，条数靠 viewState 记忆恢复
  const clickNav = label => evaluate(`(() => {
    const hit = [...document.querySelectorAll('.nav-item')]
      .find(el => el.textContent.trim() === '${label}');
    hit && hit.click();
    return !!hit;
  })()`)
  await clickNav('概览')
  await sleep(900)
  await clickNav('运维记录')
  await sleep(1400)
  const back = await readTable()
  check('切页签回来仍是 50 / 页', back.sizeSel.startsWith('50') && back.rowCount === 25,
        `sel=${back.sizeSel} rows=${back.rowCount}`)

  // ---------------------------------------------------------- 导出 Excel（含图片）
  const dlDir = mkdtempSync(join(tmpdir(), 'onlyone_dl_'))
  await cdp('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir })
  const clicked = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('button')]
      .find(b => b.textContent.trim() === '导出 Excel');
    btn && btn.click();
    return !!btn;
  })()`)
  check('工具栏出现「导出 Excel」', clicked)
  // 浏览器模式没有桌面壳：/save 返回 409，前端回退成 blob 下载
  const dl = await waitForFile(dlDir, 40000)
  check('导出文件落盘', !!dl && dl.size > 5000, dl ? `${dl.name} ${dl.size} B` : 'none')
  if (dl) {
    const magic = readFileSync(dl.path).subarray(0, 2).toString('latin1')
    check('导出文件是 xlsx（PK 头）', magic === 'PK', magic)
    const r = spawnSync('py', ['-3', '-c', COUNT_MEDIA, dl.path], { encoding: 'utf8' })
    check('导出文件里带 1 张图', (r.stdout || '').trim() === '1',
          (r.stdout || r.stderr || '').trim().slice(0, 120))
  }
  rmSync(dlDir, { recursive: true, force: true })

  await shot('29-incidents-layout.png')

  const ok = results.every(Boolean)
  console.log(`\n${ok ? 'ALL PASS' : 'SOME FAILED'}  (${results.filter(Boolean).length}/${results.length})`)
  return ok
}

main()
  .then(ok => { cleanup(); process.exit(ok ? 0 : 1) })
  .catch(err => { console.error('FAIL', err.message || err); cleanup(); process.exit(1) })

function cleanup() {
  for (const proc of [chrome, backend]) {
    if (proc && !proc.killed) { try { proc.kill() } catch { /* 已退出 */ } }
  }
  for (const dir of [profileDir, dataDir]) {
    if (dir) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ } }
  }
}
