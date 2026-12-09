#!/usr/bin/env node
/**
 * 概览页「内联只读预览」回归（2026-12-03，CDP，零第三方依赖）。
 *
 * 覆盖改动：概览点「最近改动 / 待跟进运维 / 最近笔记」不再跳页，改为在当前页
 * 打开右侧抽屉预览；抽屉底部的「在搜索页打开 / 在记事本中编辑 / 去编辑」
 * 才跳回对应页签。原脚本断言的是"点文件 → 跳搜索页"，行为已变，故整体重写。
 *
 * 断言
 * ----
 * 文件：抽屉打开且仍停在概览（无搜索框）→ 标题为文件名 → 关闭后清单仍在
 *      → 重新打开点「在搜索页打开」→ 落到搜索页、搜索框带去扩展名文件名、抽屉关掉
 * 笔记：抽屉标题为笔记标题；正文渲染出富文本标题与表格（验证扩展同源）
 *      →「在记事本中编辑」进入记事本页
 * 运维：抽屉显示只读字段（现象/根因…）且无保存按钮 →「去编辑」进入运维页并弹出编辑弹窗
 *
 * 用法：node tools/verify_overview_jump.mjs
 * 前置：npm run build 已生成 frontend/dist。脚本自起后端 + 独立临时库，不碰 data/onlyone.db。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const SHOT = join(ROOT, 'docs', 'screenshots', '25-overview-preview.png')
const TOKEN = 'overview-preview-20261203'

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
    try { if (await probe()) return true } catch { /* 尚未就绪 */ }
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

/** 页面内的通用查询：返回 JSON 字符串，由 Node 侧解析 */
const PROBE = `(() => {
  const drawer = [...document.querySelectorAll('.n-drawer')]
    .find(d => d.getBoundingClientRect().width > 0) || null;
  const dtext = drawer ? drawer.innerText : '';
  return JSON.stringify({
    home: !!document.querySelector('.home'),
    search: !!document.querySelector('.onlyone-search input'),
    searchValue: document.querySelector('.onlyone-search input')?.value ?? '',
    notesView: !!document.querySelector('.tiptap'),
    drawerOpen: !!drawer,
    drawerTitle: drawer?.querySelector('.pv-head-title')?.textContent.trim() ?? '',
    hasPreviewText: !!drawer?.querySelector('.pv-text'),
    hasNoteBody: !!drawer?.querySelector('.note-readonly'),
    noteHeadings: [...(drawer?.querySelectorAll('.note-readonly h2, .note-readonly h1') ?? [])]
      .map(h => h.textContent.trim()),
    noteTableCells: [...(drawer?.querySelectorAll('.note-readonly td') ?? [])]
      .map(td => td.textContent.trim()).slice(0, 6),
    hasFacts: !!drawer?.querySelector('.facts'),
    drawerText: dtext,
    modalText: [...document.querySelectorAll('.n-modal')]
      .map(m => m.innerText.replace(/\\s+/g, ' ').trim()).join(' | '),
    homeRows: document.querySelectorAll('.home-row').length,
  });
})()`

/** 操作区（footer 里的按钮组）位置：用于断言"不滚动也可见、滚动后不动" */
const ACTION_PROBE = `(() => {
  const drawer = [...document.querySelectorAll('.n-drawer')]
    .find(d => d.getBoundingClientRect().width > 0);
  const el = drawer?.querySelector('.pv-actions');
  const r = el?.getBoundingClientRect();
  return JSON.stringify({
    top: r ? r.top : -1,
    bottom: r ? r.bottom : -1,
    viewport: window.innerHeight,
    buttons: el ? [...el.querySelectorAll('button')].map(b => b.innerText.trim()) : [],
    scrollable: (() => {
      const c = drawer?.querySelector('.n-scrollbar-container');
      return c ? c.scrollHeight - c.clientHeight : 0;
    })(),
  });
})()`

async function actionRect() {
  return JSON.parse(await evaluate(ACTION_PROBE))
}

async function probe() {
  return JSON.parse(await evaluate(PROBE))
}

/** 点概览卡片里的第一行（按卡片标题定位） */
function clickHomeRow(cardTitle) {
  return evaluate(`(() => {
    const card = [...document.querySelectorAll('.card')]
      .find(c => c.textContent.includes(${JSON.stringify(cardTitle)}));
    const row = card?.querySelector('.home-row');
    if (!row) return 'no-row';
    const text = row.querySelector('.cell-main')?.textContent.trim() || '';
    row.click();
    return text;
  })()`)
}

/** 点当前打开的抽屉里某个按钮（按文字） */
function clickDrawerAction(text) {
  return evaluate(`(() => {
    const drawer = [...document.querySelectorAll('.n-drawer')]
      .find(d => d.getBoundingClientRect().width > 0);
    if (!drawer) return 'no-drawer';
    const btn = [...drawer.querySelectorAll('button')]
      .find(b => b.innerText.trim() === ${JSON.stringify(text)});
    if (!btn) return 'no-button';
    btn.click();
    return 'ok';
  })()`)
}

function clickDrawerClose() {
  return evaluate(`(() => {
    const drawer = [...document.querySelectorAll('.n-drawer')]
      .find(d => d.getBoundingClientRect().width > 0);
    const btn = drawer?.querySelector('.n-base-close');
    if (!btn) return 'no-close';
    btn.click();
    return 'ok';
  })()`)
}

async function main() {
  if (!existsSync(CHROME)) throw new Error('未找到 Chrome：' + CHROME)
  if (!existsSync(join(ROOT, 'frontend', 'dist', 'index.html')))
    throw new Error('前端未构建，请先 npm run build')

  dataDir = mkdtempSync(join(tmpdir(), 'onlyone_prev_'))
  profileDir = mkdtempSync(join(tmpdir(), 'onlyone_prevchrome_'))
  const indexDir = join(dataDir, 'idx')
  mkdirSync(indexDir, { recursive: true })
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`

  backend = spawn('py', ['-3', join(ROOT, 'backend', 'run.py'),
                         '--no-window', '--port', String(port)], {
    cwd: join(ROOT, 'backend'),
    env: { ...process.env, ONLYONE_TOKEN: TOKEN, ONLYONE_DATA_DIR: dataDir },
    stdio: 'ignore',
  })
  await waitFor('后端就绪', async () => (await fetch(base + '/api/meta/status')).ok)

  // 直接写库：走 API 注册目录会触发 watcher 校准，把这里伪造的文件行当成"已消失"清掉。
  // 正文要能真的抽出来：预览走 /api/preview，虚拟路径会 403/抽取失败
  const TARGET = 'JS-PP-09 产销协调流程操作手册.txt'
  const INDEXED = join(indexDir, 'a.txt')
  // 正文写长：只有真实可滚动时，才能验证"操作区固定在底部、不随正文滚走"
  writeFileSync(INDEXED, Array.from({ length: 160 }, (_, i) =>
    `第 ${i + 1} 行：产销协调流程，确认订单下达要求与交货节奏。`).join('\n'), 'utf8')
  const NOTE_TITLE = '产销协调会纪要（预览回归）'
  const now = Math.floor(Date.now() / 1000)
  const q = v => "'" + String(v).replace(/'/g, "''") + "'"
  const noteDoc = JSON.stringify({
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '一、议题' }] },
      { type: 'paragraph', content: [{ type: 'text', text: '确认下周的产销协调节奏。' }] },
      {
        type: 'table',
        attrs: { rowHeight: 40 },
        content: [
          { type: 'tableRow', content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '系统' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '状态' }] }] },
          ] },
          { type: 'tableRow', content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SAP' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '已确认' }] }] },
          ] },
        ],
      },
    ],
  })
  const richDoc = '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"盘点差异导致扣账失败"}]}]}'
  const seedSql = `
INSERT INTO roots(path, kind) VALUES(${q(indexDir)}, 'local');
INSERT INTO files(root_id, rel_path, abs_path, ext, size, mtime, sha256, extract_status, indexed_at)
  SELECT id, ${q('SAP\\' + TARGET)}, ${q(INDEXED)}, 'txt', 40960, ${now - 600},
         '', 'ok', datetime('now','localtime') FROM roots LIMIT 1;
INSERT INTO files(root_id, rel_path, abs_path, ext, size, mtime, sha256, extract_status, indexed_at)
  SELECT id, ${q('制度\\BOM和工艺路线接口报错汇总.docx')}, ${q(join(indexDir, 'b.docx'))}, 'docx', 98304, ${now - 7200},
         '', 'ok', datetime('now','localtime') FROM roots LIMIT 1;
INSERT INTO entries(type, ref_id, title, summary, occurred_at, tags)
  SELECT 'file', id, ${q(TARGET)}, ${q(TARGET)}, datetime('now','localtime'), '文件'
  FROM files ORDER BY mtime DESC LIMIT 1;
INSERT INTO fts_entries(entry_id, title, body, tags)
  SELECT id, title, ${q(TARGET + '\n产销协调流程与订单下达要求')}, '文件'
  FROM entries WHERE type='file' ORDER BY id DESC LIMIT 1;

INSERT INTO notebooks(name) VALUES('工作笔记');
INSERT INTO sections(notebook_id, name) SELECT id, '产销协调' FROM notebooks ORDER BY id DESC LIMIT 1;
INSERT INTO notes(section_id, title, content_json, content_text, updated_at)
  SELECT id, ${q(NOTE_TITLE)}, ${q(noteDoc)}, '一、议题 确认下周的产销协调节奏。系统 状态 SAP 已确认',
         datetime('now','localtime') FROM sections ORDER BY id DESC LIMIT 1;
INSERT INTO entries(type, ref_id, title, summary, occurred_at, tags)
  SELECT 'note', id, title, '一、议题', datetime('now','localtime'), '记事' FROM notes ORDER BY id DESC LIMIT 1;

INSERT INTO incidents(occurred_at, category, system, proposer, company, symptom, root_cause,
                      action, status, duration_min, note)
  VALUES (datetime('now','localtime','-12 days'), 'BUG', 'WMS-PLANNING-RUN-2026-12-03-BATCH', '张三', '示例公司',
          ${q(richDoc)}, ${q(richDoc)}, ${q(richDoc)}, 'open', 45, '');
`
  const sqlPath = join(dataDir, 'seed.sql')
  writeFileSync(sqlPath, seedSql, 'utf8')
  const seeded = spawnSync('py', ['-3', '-c',
    "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript(open(sys.argv[2], encoding='utf-8').read()); c.commit(); c.close()",
    join(dataDir, 'onlyone.db'), sqlPath], { encoding: 'utf8' })
  if (seeded.status !== 0) throw new Error('造数据失败：' + (seeded.stderr || seeded.stdout))

  const chromePort = await freePort()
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
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (!msg.id || !pending.has(msg.id)) return
    const { res, rej } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
  }
  await cdp('Page.enable')
  await cdp('Runtime.enable')

  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}` })
  await waitFor('概览就绪', async () => await evaluate(
    `!!document.querySelector('.home-row') && document.body.innerText.includes('最近改动')`))
  await sleep(500)

  const base0 = await probe()
  check('概览初始有三组清单', base0.homeRows > 0, `rows=${base0.homeRows}`)

  /* —— 1. 文件：本页预览 —— */
  const fileTitle = await clickHomeRow('最近改动')
  check('点到最近改动第一行', fileTitle !== 'no-row' && !!fileTitle, String(fileTitle))
  await sleep(2200)

  const f1 = await probe()
  check('抽屉在概览页打开', f1.drawerOpen, f1.drawerOpen ? '' : 'no drawer')
  check('仍停留在概览（未跳搜索页）', f1.home && !f1.search,
        `home=${f1.home} search=${f1.search}`)
  check('抽屉标题为文件名', f1.drawerTitle === fileTitle, `"${f1.drawerTitle}"`)
  check('抽屉内有正文预览', f1.hasPreviewText)

  // footer 自带 border-top（naive-ui .n-drawer-footer），操作区不能再画一条
  const lines = JSON.parse(await evaluate(`(() => {
    const d = [...document.querySelectorAll('.n-drawer')]
      .find(x => x.getBoundingClientRect().width > 0);
    const f = d?.querySelector('.n-drawer-footer');
    const a = d?.querySelector('.pv-actions');
    return JSON.stringify({
      footer: f ? getComputedStyle(f).borderTopWidth : '',
      actions: a ? getComputedStyle(a).borderTopWidth : '',
    });
  })()`))
  check('只有 footer 一条分隔线（操作区不重复画线）',
        lines.footer === '1px' && lines.actions === '0px',
        `footer=${lines.footer} actions=${lines.actions}`)

  const a1 = await actionRect()
  check('操作区无需滚动即可见（在视口内）',
        a1.top >= 0 && a1.bottom <= a1.viewport + 1,
        `top=${Math.round(a1.top)} bottom=${Math.round(a1.bottom)} vh=${a1.viewport}`)
  check('文件抽屉按钮齐全',
        ['用本机程序打开', '在资源管理器中显示', '在搜索页打开'].every(t => a1.buttons.includes(t)),
        JSON.stringify(a1.buttons))
  check('正文确实可滚动（回归前提成立）', a1.scrollable > 100, `overflow=${a1.scrollable}`)

  // 把正文滚到底，操作区必须原地不动
  await evaluate(`(() => {
    const d = [...document.querySelectorAll('.n-drawer')].find(x => x.getBoundingClientRect().width > 0);
    const c = d?.querySelector('.n-scrollbar-container');
    if (c) c.scrollTop = c.scrollHeight;
  })()`)
  await sleep(400)
  const a2 = await actionRect()
  check('滚动到正文末尾后操作区位置不变（已固定）',
        Math.abs(a2.top - a1.top) < 1 && Math.abs(a2.bottom - a1.bottom) < 1,
        `${Math.round(a1.top)} → ${Math.round(a2.top)}`)
  check('滚到底后按钮仍在视口内', a2.bottom <= a2.viewport + 1)

  const fileShot = await cdp('Page.captureScreenshot', { format: 'png' })
  if (fileShot.data) {
    writeFileSync(join(ROOT, 'docs', 'screenshots', '25-overview-file-preview.png'),
                  Buffer.from(fileShot.data, 'base64'))
    check('文件预览截图产出', true)
  } else {
    check('文件预览截图产出', false, 'captureScreenshot 无数据')
  }

  const closed = await clickDrawerClose()
  await sleep(700)
  const f2 = await probe()
  check('关闭抽屉', closed === 'ok', closed)
  check('关闭后仍在概览且清单未丢', f2.home && !f2.drawerOpen && f2.homeRows === base0.homeRows,
        `rows=${f2.homeRows}`)

  // 再开一次，走「在搜索页打开」
  await clickHomeRow('最近改动')
  await sleep(1200)
  const goto = await clickDrawerAction('在搜索页打开')
  check('抽屉底部有「在搜索页打开」', goto === 'ok', goto)
  await sleep(2600)
  const f3 = await probe()
  const expected = fileTitle.replace(/\.[A-Za-z0-9]{1,5}$/, '')
  check('落到搜索页且搜索框带文件名', f3.search && f3.searchValue === expected,
        `search=${f3.search} value="${f3.searchValue}"`)
  // 「在搜索页打开」沿用原链路：搜索页会再打开同一条的预览，抽屉随宿主切换重建
  check('搜索页沿原链路打开预览', f3.drawerOpen && f3.drawerTitle === fileTitle,
        `"${f3.drawerTitle}"`)

  /* —— 2. 笔记：富文本只读 —— */
  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=home` })
  await waitFor('回到概览', async () => await evaluate(`!!document.querySelector('.home')`))
  await sleep(700)

  const noteTitle = await clickHomeRow('最近笔记')
  check('点到最近笔记第一行', noteTitle !== 'no-row' && !!noteTitle, String(noteTitle))
  await sleep(1800)
  const n1 = await probe()
  check('笔记抽屉打开', n1.drawerOpen)
  check('抽屉标题为笔记标题', n1.drawerTitle === NOTE_TITLE, `"${n1.drawerTitle}"`)
  check('正文用只读富文本渲染', n1.hasNoteBody)
  check('渲染出二级标题（富文本未降级为纯文本）',
        n1.noteHeadings.includes('一、议题'), JSON.stringify(n1.noteHeadings))
  check('表格单元格已渲染', n1.noteTableCells.includes('已确认'),
        JSON.stringify(n1.noteTableCells))

  const noteGoto = await clickDrawerAction('在记事本中编辑')
  check('抽屉底部有「在记事本中编辑」', noteGoto === 'ok', noteGoto)
  await sleep(2600)
  const n2 = await probe()
  check('跳到记事本页', n2.notesView && !n2.drawerOpen, `notes=${n2.notesView}`)

  /* —— 3. 运维：只读字段 —— */
  await cdp('Page.navigate', { url: `${base}/?token=${TOKEN}&tab=home` })
  await waitFor('回到概览', async () => await evaluate(`!!document.querySelector('.home')`))
  await sleep(700)

  const incTitle = await clickHomeRow('待跟进运维')
  check('点到待跟进运维第一行', incTitle !== 'no-row' && !!incTitle, String(incTitle))
  await sleep(1600)
  const i1 = await probe()
  check('运维抽屉打开', i1.drawerOpen)
  check('显示只读字段区', i1.hasFacts)
  check('含「现象」「根因」标题', i1.drawerText.includes('现象') && i1.drawerText.includes('根因'))
  check('抽屉内没有保存按钮（只读）', !i1.drawerText.includes('保存'))
  // 长标题不能把抽屉撑出横向滚动条（naive header 包裹层缺 min-width:0 的老坑）
  const fit = JSON.parse(await evaluate(`(() => {
    const d = [...document.querySelectorAll('.n-drawer')]
      .find(x => x.getBoundingClientRect().width > 0);
    const h = d?.querySelector('.n-drawer-header');
    const c = d?.querySelector('.n-drawer-content');
    const t = d?.querySelector('.pv-head-title');
    const ell = t ? getComputedStyle(t).textOverflow : '';
    return JSON.stringify({
      headerOver: h ? h.scrollWidth - h.clientWidth : -1,
      contentOver: c ? c.scrollWidth - c.clientWidth : -1,
      ellipsis: ell,
    });
  })()`))
  check('长标题不撑宽抽屉（头部无横向溢出）', fit.headerOver <= 1 && fit.contentOver <= 1,
        `header+${fit.headerOver} content+${fit.contentOver}`)
  check('标题用省略号收尾而不是被裁断', fit.ellipsis === 'ellipsis', fit.ellipsis)

  const a3 = await actionRect()
  check('运维抽屉的「去编辑」固定在视口内',
        a3.top >= 0 && a3.bottom <= a3.viewport + 1 && a3.buttons.includes('去编辑'),
        `top=${Math.round(a3.top)} buttons=${JSON.stringify(a3.buttons)}`)

  const shot = await cdp('Page.captureScreenshot', { format: 'png' })
  if (shot.data) {
    writeFileSync(SHOT, Buffer.from(shot.data, 'base64'))
    check('截图产出', true, SHOT)
  } else {
    check('截图产出', false, 'captureScreenshot 无数据')
  }

  const incGoto = await clickDrawerAction('去编辑')
  check('抽屉底部有「去编辑」', incGoto === 'ok', incGoto)
  await sleep(2600)
  const i2 = await probe()
  check('进入运维页并弹出编辑弹窗', i2.modalText.includes('编辑运维记录'),
        i2.modalText.slice(0, 60))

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
