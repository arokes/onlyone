<script setup lang="ts">
/**
 * 运维记录只读预览抽屉（2026-12-03）：概览页「待跟进运维」用。
 *
 * 为什么不复用 BizCrud 的编辑弹窗：那个弹窗的input 是表单控件，点开等于把
 * 「看一眼」变成「拿到一张可写表单」，误改风险与心理负担都不对。这里按
 * IncidentsView 的字段声明单独渲染只读视图（字段顺序、标签保持一致），
 * 富文本字段用 docToHtml 纯函数渲染，不额外创建编辑器实例。
 *
 * 「去编辑」仍然走原链路（jumpToIncident → 运维记录页 → 编辑弹窗），
 * 编辑入口始终只有一处。
 */
import { computed, ref, watch } from 'vue'
import { NButton, NSpin, useMessage } from 'naive-ui'
import PreviewDrawerShell from './PreviewDrawerShell.vue'
import { api } from '@/api/client'
import { docToHtml } from '@/utils/pmHtml'
import {
  INCIDENT_OVERDUE_DAYS, incidentCategoryOptions, incidentDaysOpen, incidentToneClass,
} from './incident-options'

const props = withDefaults(defineProps<{ show: boolean; incidentId: number | null }>(), {
  incidentId: null,
})

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'open-in-incidents', incidentId: number): void
}>()

type Row = Record<string, any>

const message = useMessage()
const row = ref<Row | null>(null)
const busy = ref(false)
const projects = ref<{ id: number; name: string }[]>([])

const RICH_FIELDS = ['symptom', 'root_cause', 'action', 'note'] as const

/** 字段顺序与 IncidentsView 的 fields 一致；只列「值得在只读视图里看」的项 */
const FIELDS: { key: string; label: string; kind?: 'rich' | 'tag' }[] = [
  { key: 'occurred_at', label: '发生时间' },
  { key: 'category', label: '类型', kind: 'tag' },
  { key: 'status', label: '状态', kind: 'tag' },
  { key: 'system', label: '系统' },
  { key: 'proposer', label: '提出人' },
  { key: 'company', label: '公司' },
  { key: 'duration_min', label: '耗时' },
  { key: 'project_id', label: '归属项目' },
]
const RICH_LABELS: Record<string, string> = {
  symptom: '现象', root_cause: '根因', action: '处置', note: '备注',
}

const title = computed(() => {
  const r = row.value
  if (!r) return '运维记录'
  return String(r.system || '未分类系统') + ' · ' + (String(r.symptom_text || '') || '运维记录')
})
const metaText = computed(() => {
  const days = incidentDaysOpen(row.value?.occurred_at)
  if (days === null) return '发生时间异常，未参与超期判断'
  const closed = String(row.value?.status ?? '') !== 'open'
  return closed ? `已关闭 · 自发生起 ${days} 天` : `未关闭 · 已挂起 ${days} 天`
})
const overdue = computed(() => {
  const days = incidentDaysOpen(row.value?.occurred_at)
  return String(row.value?.status ?? '') === 'open'
    && days !== null && days > INCIDENT_OVERDUE_DAYS
})

function textOf(value: unknown): string {
  const text = String(value ?? '').trim()
  return text || '—'
}

/** 富文本字段 → 只读 HTML。渲染一次存表，模板里不再重复调用 */
const richHtml = computed<Record<string, string>>(() => {
  const r = row.value
  if (!r) return {}
  const out: Record<string, string> = {}
  for (const key of RICH_FIELDS) out[key] = docToHtml(r[key])
  return out
})

/** 富文本字段的纯文本摘要（标题里用，避免把标签塞进抽屉标题） */
function excerptOf(value: unknown): string {
  const html = docToHtml(value)
  if (!html) return ''
  const div = document.createElement('div')
  div.innerHTML = html
  return (div.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)
}

function categoryLabel(value: unknown): string {
  const v = String(value ?? '')
  const hit = incidentCategoryOptions.find(o => String(o.value) === v)
  return hit?.label ?? (v || '—')
}

function statusLabel(value: unknown): string {
  const v = String(value ?? '')
  if (v === 'open') return '未关闭'
  if (v === 'closed') return '已关闭'
  return v || '—'
}

function durationText(value: unknown): string {
  const n = Number(value ?? 0)
  return n > 0 ? `${n} 分钟` : '—'
}

function projectName(value: unknown): string {
  const id = Number(value ?? 0)
  if (!id) return '—'
  const hit = projects.value.find(p => p.id === id)
  return hit?.name || `#${id}`
}

async function loadProjects() {
  if (projects.value.length) return
  try {
    projects.value = await api<{ id: number; name: string }[]>('/api/biz/projects')
  } catch {
    // 项目名读不出来时回落 #id，不影响预览主体
  }
}

async function loadIncident(incidentId: number) {
  busy.value = true
  row.value = null
  try {
    const data = await api<Row>('/api/biz/incidents/' + incidentId)
    row.value = { ...data, symptom_text: excerptOf(data.symptom) }
    void loadProjects()
  } catch (e) {
    message.error('运维记录加载失败：' + String(e))
  } finally {
    busy.value = false
  }
}

watch(
  () => [props.show, props.incidentId] as const,
  ([show, id]) => {
    if (!show || id == null) return
    if (row.value?.id === id) return
    void loadIncident(id)
  },
  { immediate: true },
)
</script>

<template>
  <preview-drawer-shell
    :show="show" :title="title" :default-width="760"
    @update:show="emit('update:show', $event)"
  >
    <template #actions>
      <div class="grow" />
      <n-button v-if="incidentId" size="small" secondary
                @click="emit('open-in-incidents', incidentId as number)">
        去编辑
      </n-button>
    </template>

    <n-spin v-if="busy" size="small" />
    <template v-else-if="row">
      <div class="meta" :class="{ overdue }">{{ metaText }}</div>

      <dl class="facts">
        <template v-for="f in FIELDS" :key="f.key">
          <dt>{{ f.label }}</dt>
          <dd>
            <span v-if="f.kind === 'tag' && f.key === 'category'" class="tag"
                  :class="incidentToneClass(row.category)">
              {{ categoryLabel(row.category) }}
            </span>
            <span v-else-if="f.kind === 'tag'" class="tag"
                  :class="{ 'is-closed': String(row.status) !== 'open' }">
              {{ statusLabel(row.status) }}
            </span>
            <span v-else-if="f.key === 'duration_min'">{{ durationText(row.duration_min) }}</span>
            <span v-else-if="f.key === 'project_id'">{{ projectName(row.project_id) }}</span>
            <span v-else>{{ textOf(row[f.key]) }}</span>
          </dd>
        </template>
      </dl>

      <section v-for="key in RICH_FIELDS" :key="key" class="rich-block">
        <h4 class="rich-title">{{ RICH_LABELS[key] }}</h4>
        <!-- 内容来自本机数据库中的用户编辑结果：docToHtml 已转义文本、限制图片为站内地址 -->
        <div v-if="richHtml[key]" class="rich-body" v-html="richHtml[key]" />
        <p v-else class="muted rich-empty">—</p>
      </section>
    </template>
    <div v-else class="muted">没有可显示的内容。</div>
  </preview-drawer-shell>
</template>

<style scoped>
.meta { margin-bottom: 10px; font-size: 12px; color: var(--ink-3); }
.meta.overdue { color: var(--danger); }

.facts {
  display: grid; grid-template-columns: 72px minmax(0, 1fr);
  gap: 6px 12px; margin: 0 0 14px;
  padding: 10px 12px; background: var(--paper-2);
  border: 1px solid var(--line-soft); border-radius: var(--radius-sm);
}
.facts dt { font-size: 12px; color: var(--ink-3); line-height: 22px; }
.facts dd {
  margin: 0; min-width: 0; font-size: 13px; color: var(--ink);
  line-height: 22px; word-break: break-word;
}
.tag {
  display: inline-block; font-size: 11px; line-height: 18px; padding: 0 6px;
  color: var(--tone-fg, var(--ink-2));
  background: var(--tone-bg, var(--paper));
  border: 1px solid var(--tone-bd, var(--line));
  border-radius: var(--r-xs);
}
.tag.is-closed { color: var(--ink-3); }

.rich-block { margin-top: 14px; }
.rich-title {
  margin: 0 0 6px; font-size: 12px; font-weight: 500; color: var(--ink-3);
  letter-spacing: 0.02em;
}
.rich-body {
  font-size: 13px; line-height: 1.75; color: var(--ink);
  padding: 9px 12px; background: var(--paper-2);
  border-radius: var(--radius-sm);
  word-break: break-word;
  overflow-wrap: anywhere;
}
.rich-body :deep(p) { margin: 0 0 6px; }
.rich-body :deep(p:last-child) { margin-bottom: 0; }
.rich-body :deep(h1), .rich-body :deep(h2), .rich-body :deep(h3) {
  font-size: 14px; font-weight: 600; margin: 10px 0 4px;
}
.rich-body :deep(ul), .rich-body :deep(ol) { padding-left: 20px; margin: 4px 0; }
.rich-body :deep(blockquote) {
  margin: 6px 0; padding-left: 10px; border-left: 3px solid var(--line); color: var(--ink-2);
}
.rich-body :deep(pre) {
  background: var(--paper-2); padding: 8px; border-radius: var(--radius-sm);
  font-size: 12px; overflow-x: auto; margin: 6px 0;
}
.rich-body :deep(code) {
  background: var(--paper-2); padding: 1px 4px; border-radius: 3px; font-size: 12px;
}
.rich-body :deep(img) {
  display: block; max-width: 100%; height: auto; margin: 6px 0;
  border-radius: var(--r-xs); border: 1px solid var(--line);
}
.rich-body :deep(a) { color: var(--info-deep); overflow-wrap: anywhere; }
.rich-body :deep(table) { border-collapse: collapse; width: 100%; margin: 6px 0; }
.rich-body :deep(th), .rich-body :deep(td) {
  border: 1px solid var(--line); padding: 4px 8px; font-size: 12px; vertical-align: top;
  word-break: break-word; overflow-wrap: anywhere;
}
.rich-body :deep(th) { background: var(--paper-3); font-weight: 600; text-align: left; }
.rich-empty { margin: 0; font-size: 12px; }
</style>
