<script setup lang="ts">
/**
 * 全局搜索（M2 + M3 + M6）：正文检索、按类型分组、命中片段、只读预览、
 * 「关联到项目」闭环、跨页跳转，以及语义相近 / 外部索引两个独立分组。
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { NButton, NInput, NModal, NSelect, NTooltip, useMessage } from 'naive-ui'
import { api } from '@/api/client'
import { useJumpStore } from '@/stores/jump'
import EmptyState from '@/components/EmptyState.vue'
import EntryPreviewDrawer from '@/components/EntryPreviewDrawer.vue'
import { useSearchStore, type SearchItem } from '@/stores/search'

type Item = SearchItem
interface Project { id: number; name: string; entry_id: number | null }
interface Group {
  key: string
  label: string
  list: Item[]
  kind: 'literal' | 'semantic' | 'plugin'
  actions: boolean
}

interface SearchResult {
  query: string
  mode: string
  items: Item[]
  semantic_items?: Item[]
  plugin_items?: Item[]
}

const TYPE_LABEL: Record<string, string> = {
  file: '文件', project: '项目事项', worklog: '工作日志',
  incident: '运维记录', link: '企微链接',
}

/** 结果行操作图标（组合丙）：线性 1.5px，与 SideNav.vue 的 ICONS 同一套语言 */
const ICON_PATHS: Record<string, string[]> = {
  preview: [
    'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z',
    'M12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z',
  ],
  open: [
    'M14 4h6v6',
    'M20 4l-9 9',
    'M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5',
  ],
  folder: ['M3 6h6l2 2h10v10.5H3z'],
  note: [
    'M6 3h8l4 4v14H6z',
    'M14 3v4h4',
    'M9 12h6',
    'M9 16h4',
  ],
  incident: ['M12 4 3.5 19.5h17L12 4Z', 'M12 10v4.5', 'M12 17v.5'],
  link: [
    'M10 14 14 10',
    'M8.6 12.4 6.2 14.8a3.4 3.4 0 0 0 4.8 4.8l2.4-2.4',
    'M15.4 11.6 17.8 9.2a3.4 3.4 0 0 0-4.8-4.8L10.6 6.8',
  ],
}

const message = useMessage()

const jump = useJumpStore()
const search = useSearchStore()
// 检索状态放在 store：页签切换会销毁本组件，状态不能留在组件内
const { q, items, semanticItems, pluginItems, mode, searched } = storeToRefs(search)
const busy = ref(false)

/** 标签过滤（2026-11-25）：与关键词可组合，也可单独使用 */
const activeTag = ref('')
const tagOptions = ref<{ tag: string; count: number }[]>([])

const showPreview = ref(false)
const previewEntryId = ref<number | null>(null)

const showLink = ref(false)
const linking = ref(false)
const linkTarget = ref<Item | null>(null)
const linkProjectId = ref<number | null>(null)
const projects = ref<Project[]>([])
const projectOptions = computed(() =>
  projects.value
    .filter(p => p.entry_id != null)
    .map(p => ({ label: p.name, value: p.id })),
)

const groups = computed(() => {
  const m = new Map<string, Item[]>()
  for (const it of items.value) {
    const key = it.type || 'file'
    if (!m.has(key)) m.set(key, [])
    m.get(key)!.push(it)
  }
  return Array.from(m.entries()).map(([key, list]) => ({
    key, label: TYPE_LABEL[key] ?? key, list,
  }))
})

const allGroups = computed<Group[]>(() => {
  const out: Group[] = groups.value.map(g => ({
    key: g.key, label: g.label, list: g.list, kind: 'literal', actions: true,
  }))
  if (semanticItems.value.length) {
    out.push({ key: 'semantic', label: '语义相近', list: semanticItems.value,
               kind: 'semantic', actions: true })
  }
  if (pluginItems.value.length) {
    out.push({ key: 'plugin', label: '外部索引', list: pluginItems.value,
               kind: 'plugin', actions: false })
  }
  return out
})

async function run() {
  const keyword = q.value.trim()
  if (!keyword && !activeTag.value) {
    search.clear()
    return
  }
  busy.value = true
  searched.value = true
  try {
    const params = new URLSearchParams()
    if (keyword) params.set('q', keyword)
    if (activeTag.value) params.set('tag', activeTag.value)
    const r = await api<SearchResult>('/api/search?' + params.toString())
    search.setResult(r)
  } catch (e) {
    message.error(String(e))
  } finally {
    busy.value = false
  }
}

async function loadTags() {
  try {
    tagOptions.value = await api<{ tag: string; count: number }[]>('/api/tags')
  } catch {
    // 标签读不出来不影响检索
  }
}

function pickTag(tag: string) {
  activeTag.value = tag
  if (!tag && !q.value.trim()) {
    search.clear()
    return
  }
  run()
}

async function openByPath(path: string | null, reveal: boolean) {
  if (!path) return
  try {
    await api('/api/open', {
      method: 'POST',
      body: JSON.stringify({ path, reveal }),
    })
    message.success(reveal ? '已在资源管理器中定位' : '已交回本机程序打开')
  } catch (e) {
    message.error(String(e))
  }
}

function openFile(item: Item, reveal: boolean) {
  return openByPath(item.abs_path, reveal)
}

function openExternal(url: string | undefined) {
  if (!url) return
  if (!/^https?:\/\//i.test(url)) {
    message.error('只允许打开 http/https 链接')
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** 打开只读预览：取数与渲染都在抽屉组件内部，这里只记「打开哪一条」 */
function openPreviewById(entryId: number) {
  previewEntryId.value = entryId
  showPreview.value = true
}

function openPreview(item: Item) {
  return openPreviewById(item.id)
}

async function loadProjects() {
  try {
    projects.value = await api<Project[]>('/api/biz/projects')
  } catch (e) {
    message.error(String(e))
  }
}

function openLinkDialog(item: Item) {
  linkTarget.value = item
  linkProjectId.value = null
  showLink.value = true
  loadProjects()
}

async function submitLink() {
  if (!linkTarget.value || !linkProjectId.value) return
  linking.value = true
  try {
    await api(`/api/entries/${linkTarget.value.id}/link-project`, {
      method: 'POST',
      body: JSON.stringify({ project_id: linkProjectId.value }),
    })
    message.success('已关联到项目')
    showLink.value = false
  } catch (e) {
    message.error(String(e))
  } finally {
    linking.value = false
  }
}

function sourceLabel(it: Item) {
  if (it.type === 'plugin') return it.source || '外部索引'
  if (it.type === 'link') return '企微链接'
  if (it.type === 'note') return '记事本'
  if (it.type === 'incident') return '运维记录'
  if (it.type !== 'file') return '业务记录'
  return it.root_kind === 'anyshare_sync' ? '爱数同步盘' : '本地'
}

/** 记事本条目：跳到记事本页签并直接打开对应页面（jump store 由 NotesView 消费） */
function openInNotes(it: Item) {
  const noteId = Number(it.ref_id || 0)
  if (!noteId) { message.warning('这条记录还没有对应的记事本页面'); return }
  jump.jumpToNote(noteId)
}

/** 运维记录条目：跳回运维记录页签并直接打开该条的编辑弹窗（jump store 由 IncidentsView 消费） */
function openInIncidents(it: Item) {
  const incidentId = Number(it.ref_id || 0)
  if (!incidentId) { message.warning('这条记录没有对应的运维记录明细'); return }
  jump.jumpToIncident(incidentId)
}

function groupEyebrow(g: Group) {
  if (g.kind === 'semantic') return '语义扩展'
  if (g.kind === 'plugin') return '外部来源'
  return '字面命中'
}

function escapeHtml(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 命中词高亮：先转义正文再包裹 <mark>，避免文件内容被当作 HTML 执行 */
function highlight(text: string) {
  const safe = escapeHtml(text)
  const raw = q.value.trim()
  if (!raw) return safe
  const terms = raw.split(/\s+/).filter(Boolean).map(t => escapeRe(escapeHtml(t)))
  if (!terms.length) return safe
  try {
    return safe.replace(new RegExp('(' + terms.join('|') + ')', 'gi'), '<mark>$1</mark>')
  } catch {
    return safe
  }
}

function focusSearch() {
  window.requestAnimationFrame(() => {
    const el = document.querySelector<HTMLInputElement>('.onlyone-search input')
    el?.focus()
    el?.select()
  })
}

function onKey(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    focusSearch()
  }
}

// 关键词变化即落盘；结果含正文片段，只保留在内存中
watch(q, () => search.persistQuery())

watch(() => jump.pendingEntryId, (val) => {
  if (!val) return
  const id = jump.consumeEntryId()
  if (id) openPreviewById(id)
}, { immediate: true })

watch(() => jump.pendingQuery, (val) => {
  if (!val) return
  const query = jump.consumeQuery()
  if (query) {
    // 外部跳转带来的是明确的关键词，清掉上一次的标签过滤，避免两个条件叠加出空结果
    activeTag.value = ''
    q.value = query
    run()
  }
}, { immediate: true })

/** 空状态主操作：只有「搜过但没结果」时才渲染按钮 —— 清空关键词回到初始态。
 *  没有索引目录的情况交给首启向导处理，这里不再放「去添加索引目录」，避免误导。 */
function onEmptyAction() {
  q.value = ''
  items.value = []
  semanticItems.value = []
  pluginItems.value = []
  searched.value = false
  focusSearch()
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('onlyone:focus-search', focusSearch)
  loadProjects()
  loadTags()
  // 跨重启只留关键词：有词且本次会话尚未检索过时，自动重跑一次。
  // URL 深链接 ?q= 走 pendingQuery 的 immediate watch，会先把 searched 置真，避免重复请求。
  if (q.value.trim() && !searched.value) void run()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('onlyone:focus-search', focusSearch)
})
</script>

<template>
  <div class="card">
    <div class="row">
      <n-input
        v-model:value="q" class="onlyone-search grow"
        placeholder="搜索文件正文、标题或业务记录；Ctrl+K 聚焦" @keyup.enter="run"
      />
      <n-button type="primary" :loading="busy" @click="run">搜索</n-button>
    </div>
    <div v-if="tagOptions.length" class="tag-bar">
      <span class="tag-bar-label">标签</span>
      <span class="tag-pill" :class="{ active: !activeTag }" @click="pickTag('')">全部</span>
      <span v-for="t in tagOptions.slice(0, 12)" :key="t.tag" class="tag-pill"
            :class="{ active: activeTag === t.tag }" @click="pickTag(t.tag)">
        {{ t.tag }}<span class="tag-pill-count">{{ t.count }}</span>
      </span>
      <span v-if="activeTag" class="tag-bar-clear" @click="pickTag('')">清除标签</span>
    </div>
    <div v-if="searched" class="result-bar">
      <span class="metric"><b>{{ items.length }}</b> 字面命中</span>
      <span class="metric"><b>{{ semanticItems.length }}</b> 语义相近</span>
      <span class="metric"><b>{{ pluginItems.length }}</b> 外部索引</span>
      <span class="mode">{{ mode === 'fts5_trigram' ? 'FTS5 trigram' : 'LIKE 兜底（短词）' }}</span>
    </div>
  </div>

  <div v-if="!allGroups.length" class="card" style="margin-top: 14px">
    <empty-state
      :title="searched ? `没找到与「${q.trim()}」匹配的内容` : '输入关键词开始搜索'"
      :desc="searched
        ? '试试更短的词或只保留关键词；两个字以内的短词会自动退回字面匹配，命中率更高。'
        : '可搜索文件正文与标题，以及项目、运维记录、企微链接与记事本；多个词用空格分隔即可。'"
      :action-text="searched ? '清空关键词' : ''"
      :hint="searched ? '或按 Ctrl+K 重新聚焦搜索框' : '按 Ctrl+K 可随时聚焦搜索框'"
      @action="onEmptyAction"
    />
  </div>

  <div v-for="g in allGroups" :key="g.key" class="card" style="margin-top: 14px">
    <h3 class="group-title">
      <span class="eyebrow">{{ groupEyebrow(g) }}</span>
      <span class="group-label">{{ g.label }}</span>
      <span class="count-chip">{{ g.list.length }}</span>
      <span v-if="g.kind === 'plugin'" class="muted">只读外部索引，不参与关联</span>
    </h3>
    <div v-for="it in g.list" :key="it.id" class="hit">
      <div class="hit-head">
        <span class="hit-badge" :class="{ 'is-title': it.hit_in_title }">
          {{ it.hit_in_title ? '标题命中'
             : (g.kind === 'semantic' ? '语义' : (g.kind === 'plugin' ? '外部' : '正文命中')) }}
        </span>
        <span class="hit-title" :title="it.title">{{ it.title }}</span>
        <span class="hit-source">
          {{ g.kind === 'semantic' ? '相似度 ' + (it.score ?? 0).toFixed(2) : sourceLabel(it) }}
        </span>
      </div>
      <div v-if="it.snippet" class="snippet-row">
        <div class="snippet" v-html="highlight(it.snippet)" />
        <span v-if="it.hit_count" class="hit-count">共 {{ it.hit_count }} 处</span>
      </div>
      <div class="hit-foot">
        <span class="path" :title="it.abs_path ?? (it.url || '—')">
          {{ it.abs_path ?? (it.url || '—') }}
        </span>
        <div v-if="g.actions" class="actions">
          <n-tooltip v-if="it.type === 'note'" trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="在记事本中打开"
                      @click="openInNotes(it)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.note" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            在记事本中打开
          </n-tooltip>
          <n-tooltip v-if="it.type === 'incident'" trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="在运维记录中打开"
                      @click="openInIncidents(it)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.incident" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            在运维记录中打开
          </n-tooltip>
          <n-tooltip trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="只读预览" @click="openPreview(it)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.preview" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            只读预览
          </n-tooltip>
          <n-tooltip trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="用本机程序打开"
                      :disabled="!it.abs_path" @click="openFile(it, false)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.open" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            用本机程序打开
          </n-tooltip>
          <n-tooltip trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="在资源管理器中显示"
                      :disabled="!it.abs_path" @click="openFile(it, true)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.folder" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            在资源管理器中显示
          </n-tooltip>
          <n-tooltip trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="关联到项目"
                      @click="openLinkDialog(it)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.link" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            关联到项目
          </n-tooltip>
        </div>
        <div v-else-if="it.url" class="actions">
          <n-tooltip trigger="hover">
            <template #trigger>
              <button class="icon-btn" type="button" aria-label="用默认浏览器打开"
                      @click="openExternal(it.url)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <path v-for="d in ICON_PATHS.open" :key="d" :d="d" />
                </svg>
              </button>
            </template>
            用默认浏览器打开
          </n-tooltip>
        </div>
      </div>
    </div>
  </div>

  <entry-preview-drawer v-model:show="showPreview" :entry-id="previewEntryId" />

  <n-modal v-model:show="showLink" preset="card" title="关联到项目" style="width: 420px">
    <div class="muted" style="margin-bottom: 10px">
      把「{{ linkTarget?.title }}」关联到项目
    </div>
    <n-select v-model:value="linkProjectId" :options="projectOptions" placeholder="选择项目" />
    <template #footer>
      <div class="row" style="justify-content: flex-end">
        <n-button @click="showLink = false">取消</n-button>
        <n-button type="primary" :disabled="!linkProjectId" :loading="linking" @click="submitLink">
          关联
        </n-button>
      </div>
    </template>
  </n-modal>
</template>

<style scoped>
.tag-bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
  margin-top: 10px; padding: 6px 2px;
}
.tag-bar-label { font-size: 11px; color: var(--ink-3); margin-right: 2px; }
.tag-pill {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 12px; line-height: 20px; padding: 0 8px;
  color: var(--ink-2); background: var(--paper-2);
  border: 1px solid transparent; border-radius: 999px; cursor: pointer;
}
.tag-pill:hover { border-color: var(--line); }
.tag-pill.active { color: var(--accent-strong); background: var(--accent-soft); }
.tag-pill-count { font-size: 11px; color: var(--ink-3); }
.tag-pill.active .tag-pill-count { color: var(--accent-strong); }
.tag-bar-clear { font-size: 11px; color: var(--info-deep); cursor: pointer; text-decoration: underline; }
.result-bar {
  display: flex; align-items: center; gap: 14px; flex-wrap: wrap;
  margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line-soft);
  font-size: 12px; color: var(--ink-3);
}
.result-bar .metric b { font-size: 14px; font-weight: 500; color: var(--ink); margin-right: 3px; }
.result-bar .mode {
  margin-left: auto; font-size: 12px; letter-spacing: 0.04em;
  color: var(--info-deep); background: var(--info-soft);
  border-radius: 4px; padding: 2px 7px;
}
.group-title { display: flex; align-items: baseline; gap: 8px; margin-bottom: 10px; }
.group-label { font-size: 14px; font-weight: 500; color: var(--ink); }
.hit { padding: 12px 0; border-top: 1px solid var(--line-soft); }
.hit:first-of-type { border-top: none; }
.hit-head { display: flex; align-items: center; gap: 8px; }
.hit-badge {
  flex: 0 0 auto; font-size: 12px; line-height: 18px; padding: 0 7px;
  border-radius: 4px; background: var(--paper-2); color: var(--ink-2);
}
.hit-badge.is-title { background: var(--info-soft); color: var(--info-deep); }
.hit-title {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 14px; font-weight: 500; color: var(--ink);
  background: transparent; padding: 4px 0;
}
.hit-source { flex: 0 0 auto; font-size: 12px; color: var(--ink-3); }
.snippet-row { display: flex; align-items: flex-start; gap: 8px; margin-top: 7px; }
.snippet {
  flex: 1; min-width: 0; border-left: 2px solid var(--line); padding-left: 10px;
  font-size: 12px; color: var(--ink-2); line-height: 1.65;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden; word-break: break-word;
}
.snippet :deep(mark) { font-weight: 500; }
.hit-count { flex: 0 0 auto; font-size: 12px; color: var(--ink-3); padding-top: 2px; }
.hit-foot { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.path {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font-size: 12px; color: var(--ink-3);
}
.actions { flex: 0 0 auto; display: flex; gap: 5px; }
.icon-btn {
  width: 28px; height: 28px; flex: 0 0 auto; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--line-soft); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--ink-2); cursor: pointer;
}
.icon-btn:hover:not(:disabled) { border-color: var(--line); background: var(--paper-2); color: var(--ink); }
.icon-btn:disabled { opacity: 0.38; cursor: not-allowed; }
.icon-btn svg { width: 16px; height: 16px; }
</style>
