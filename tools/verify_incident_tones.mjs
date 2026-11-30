#!/usr/bin/env node
/**
 * 运维记录「类型」五色胶囊回归（CDP，零第三方依赖）。
 *
 * 覆盖：五档各命中自己的 `t-*` 色调类 · 计算样式真的落到胶囊上（不是只有 class）
 *       · 超期黄底行里的胶囊仍清晰 · 未分类回落中性且无胶囊 · 首页待跟进复用同一套色
 *       · 无 tone 的 select 字段（凭证类型）不被误着色
 *
 * 用法：node tools/verify_incident_tones.mjs
 * 前置：npm run build 已生成 frontend/dist。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const SHOT_DIR = join(ROOT, 'docs', 'screenshots')
const TOKEN = 'incident-tones-20261130'

/** 五档令牌的期望计算值（styles.css 的 .t-* → rgb） */
const EXPECT = {
  'BUG':      { fg: 'rgb(158, 59, 40)',  bg: 'rgb(250, 238, 234)' },
  '优化':      { fg: 'rgb(53, 87, 125)',  bg: 'rgb(236, 242, 249)' },
  '新需求':    { fg: 'rgb(100, 73, 127)', bg: 'rgb(243, 237, 247)' },
  '业务方案':  { fg: 'rgb(44, 99, 92)',   bg: 'rgb(238, 246, 246)' },
  '流程效率':  { fg: 'rgb(68, 107, 79)',  bg: 'rgb(237, 245, 238)' },
}

const results = []
const sleep = ms => new Promise(r => setTimeout(r, ms))
function check(label, ok, detail = '') {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  —  ' + detail : ''}`)
}

async function freePort() {
  return new Promise((res, rej) => {
    const s = createServer()
    s.once('error', rej)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => res(port))
    })
  })
}

async function waitFor(label, fn, timeout = 30000) {
  const started = Date.now()
  for (;;) {
    try {
      if (await fn()) return
    } catch { /* 重试 */ }
    if (Date.now() - started > timeout) throw new Error('等待超时：' + label)
    await sleep(200)
  }
}

let backend = null
let chrome = null
let ws = null
let dataDir = ''
let profileDir = ''

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true })
  dataDir = mkdtempSync(join(tmpdir(), 'onlyone_tones_'))
  profileDir = mkdtempSync(join(tmpdir(), 'onlyone_toneschrome_'))
  const port = await freePort()
  const chromePort = await freePort()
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

  const idxDir = join(dataDir, 'idx')
  mkdirSync(idxDir, { recursive: true })
  await api('/api/roots', 'POST', { path: idxDir, kind: 'local' })

  /** 距今天数格式化成后端认的 "yyyy-MM-dd HH:mm" */
  const daysAgo = n => {
    const d = new Date(Date.now() - n * 86400000)
    const p = v => String(v).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }

  const seed = [
    ['BUG',     'SAP-PP',   'open',   12, 'MRP 需求较昨日翻倍，计划订单被重复生成'],
    ['优化',     'SAP-MM',   'closed',  2, '库存报表口径与 MB52 对不上'],
    ['新需求',   '报表平台', 'open',    3, '希望按利润中心拆分毛利表'],
    ['业务方案', 'SRM 审批流', 'open',  1, '三级审批节点合并方案待评审'],
    ['流程效率', 'WMS 拣货', 'closed',  6, '拣货单按波次合并，减少往返'],
    ['',        '历史归档', 'closed', 40, '早期记录没有分类，应保持中性灰'],
  ]
  for (const [category, system, status, days, symptom] of seed) {
    await api('/api/biz/incidents', 'POST', { data: {
      occurred_at: daysAgo(days), category, system, proposer: '张工',
      company: '信息中心', symptom, status, duration_min: 30,
    } })
  }
  // 凭证表有一个无 tone 的 select 字段，用来验证「没配置就不着色」
  await api('/api/biz/credentials', 'POST', { data: {
    name: '验证用凭证', kind: 'SAP', account: 'TONE_TEST',
  } }).catch(() => {})

  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-allow-origins=*',
    `--remote-debugging-port=${chromePort}`, `--user-data-dir=${profileDir}`,
    '--window-size=1600,950', 'about:blank',
  ], { stdio: 'ignore' })
  const devtools = `http://127.0.0.1:${chromePort}`
  await waitFor('Chrome DevTools 就绪', async () => (await fetch(devtools + '/json/version')).ok)
  const targets = await (await fetch(devtools + '/json/list')).json()
  const page = targets.find(t => t.type === 'page')
  if (!page) throw new Error('没有可用的 Chrome page target')

  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP 连接失败')) })
  const pending = new Map()
  let seq = 0
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (!msg.id || !pending.has(msg.id)) return
    const { res, rej } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
  }
  const cdp = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq
    pending.set(id, { res, rej })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expr => {
    const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate 失败')
    return r.result?.value
  }

  await cdp('Page.enable')
  await cdp('Runtime.enable')

  // ---------- 运维记录表格 ----------
  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=incidents` })
  await waitFor('运维记录就绪', async () => await evaluate(
    `document.querySelectorAll('.n-data-table-tr').length >= 6 && !!document.querySelector('.tone-chip')`))
  await sleep(600)

  const chips = JSON.parse(await evaluate(`
    JSON.stringify([...document.querySelectorAll('.tone-chip')].map(el => ({
      text: el.textContent.trim(),
      cls: el.className,
      fg: getComputedStyle(el).color,
      bg: getComputedStyle(el).backgroundColor,
      bd: getComputedStyle(el).borderTopColor,
    })))`))
  check('渲染出 5 枚彩色胶囊（未分类不产胶囊）', chips.length === 5, `count=${chips.length}`)

  for (const [label, want] of Object.entries(EXPECT)) {
    const chip = chips.find(c => c.text === label)
    check(`${label} 胶囊文字色命中令牌`, !!chip && chip.fg === want.fg, chip ? chip.fg : '未找到')
    check(`${label} 胶囊底色命中令牌`, !!chip && chip.bg === want.bg, chip ? chip.bg : '未找到')
  }

  const clsMap = Object.fromEntries(chips.map(c => [c.text, c.cls]))
  check('五档各自带独立色调类', new Set(Object.values(clsMap)).size === 5,
        Object.entries(clsMap).map(([k, v]) => `${k}:${v}`).join(' '))

  // 超期行：BUG 那条 open 且挂了 12 天
  const overdue = JSON.parse(await evaluate(`
    JSON.stringify([...document.querySelectorAll('.n-data-table-tr.row-overdue')]
      .map(tr => tr.innerText.replace(/\\s+/g, ' ').trim()))`))
  check('超期行标黄且只标未关闭那条',
        overdue.length === 1 && overdue[0].includes('BUG'),
        overdue.join('|').slice(0, 80))
  const overdueChipVisible = await evaluate(`
    (() => {
      const tr = document.querySelector('.n-data-table-tr.row-overdue')
      const c = tr && tr.querySelector('.tone-chip')
      if (!c) return false
      const cs = getComputedStyle(c)
      return cs.backgroundColor !== getComputedStyle(tr.querySelector('td')).backgroundColor
    })()`)
  check('超期黄底行里胶囊底色未被行底色吞掉', overdueChipVisible === true)

  const blank = await evaluate(`
    (() => {
      const tr = [...document.querySelectorAll('.n-data-table-tr')]
        .find(t => t.innerText.includes('历史归档'))
      if (!tr) return 'no-row'
      return tr.querySelector('.tone-chip') ? 'has-chip' : 'no-chip'
    })()`)
  check('未分类记录回落中性、不产彩色胶囊', blank === 'no-chip', String(blank))

  const shot = await cdp('Page.captureScreenshot', { format: 'png' })
  const shotTable = join(SHOT_DIR, '24-incident-tones.png')
  writeFileSync(shotTable, Buffer.from(shot.data, 'base64'))
  check('运维记录截图产出', Buffer.from(shot.data, 'base64').length > 12000, shotTable)

  // ---------- 首页待跟进 ----------
  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=home` })
  await waitFor('首页就绪', async () => await evaluate(
    `document.querySelectorAll('.home-row').length > 0`))
  await sleep(600)
  const homeTags = JSON.parse(await evaluate(`
    JSON.stringify([...document.querySelectorAll('.home-row .tag')].map(el => ({
      text: el.textContent.trim(), cls: el.className, fg: getComputedStyle(el).color,
    })))`))
  const toned = homeTags.filter(t => /\bt-(bug|opt|req|plan|flow)\b/.test(t.cls))
  check('首页待跟进标签复用同一套色调', toned.length > 0,
        homeTags.map(t => `${t.text}:${t.cls}`).join(' '))
  const homeBug = homeTags.find(t => t.text === 'BUG')
  check('首页 BUG 标签文字色与表格一致',
        !!homeBug && homeBug.fg === EXPECT['BUG'].fg, homeBug ? homeBug.fg : '未找到')

  const shotHome = join(SHOT_DIR, '25-home-tones.png')
  const shot2 = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(shotHome, Buffer.from(shot2.data, 'base64'))
  check('首页截图产出', Buffer.from(shot2.data, 'base64').length > 12000, shotHome)

  // ---------- 其它业务表不受影响 ----------
  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=credentials` })
  await waitFor('凭据库就绪', async () => await evaluate(
    `!!document.querySelector('.n-data-table-tr') || document.body.innerText.includes('凭据')`))
  await sleep(700)
  const credChips = await evaluate(`document.querySelectorAll('.tone-chip').length`)
  check('凭证表的 select 字段无色块（无 tone 即纯文本）', credChips === 0, `chips=${credChips}`)

  const ok = results.every(Boolean)
  console.log(`\n${ok ? 'ALL PASS' : 'SOME FAILED'}  (${results.filter(Boolean).length}/${results.length})`)
  return ok
}

main()
  .then(ok => { process.exitCode = ok ? 0 : 1 })
  .catch(err => { console.error('ERROR', err.message); process.exitCode = 1 })
  .finally(() => {
    try { ws?.close() } catch {}
    try { chrome?.kill() } catch {}
    try { backend?.kill() } catch {}
    try { rmSync(dataDir, { recursive: true, force: true }) } catch {}
    try { rmSync(profileDir, { recursive: true, force: true }) } catch {}
    // CDP 的 WebSocket 会拖着事件循环，显式退出，否则进程挂住不返回
    setTimeout(() => process.exit(process.exitCode ?? 0), 300).unref()
  })
