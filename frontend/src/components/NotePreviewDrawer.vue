<script setup lang="ts">
/**
 * 笔记只读预览抽屉（2026-12-03）：概览页「最近笔记」用。
 *
 * 正文是 TipTap 的 ProseMirror JSON，纯文本兜底会丢标题层级 / 表格 / 图片，
 * 所以这里直接建一个 editable:false 的编辑器实例渲染，扩展集合与记事本同源
 * （utils/note-extensions.ts），保证列宽、行高、图片位置与编辑态一致。
 *
 * 双链 [[页面]] 在只读态保留虚线下划线但不响应点击（wikiLink 派发的
 * `onlyone:wiki-open` 只有记事本页在监听）——概览里点它无处可去，不做假交互。
 */
import { computed, ref, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import { NButton, NSpin, useMessage } from 'naive-ui'
import PreviewDrawerShell from './PreviewDrawerShell.vue'
import ImageLightbox from './ImageLightbox.vue'
import { api } from '@/api/client'
import { noteExtensions } from '@/utils/note-extensions'
import { parseDoc, sanitizeTableCells } from '@/utils/richtext'

const props = withDefaults(defineProps<{
  show: boolean
  noteId: number | null
  /** 概览已有的分区名：省一次请求，也让抽屉在正文加载前就有上下文 */
  section?: string
}>(), { noteId: null, section: '' })

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  /** 「在记事本中编辑」：由宿主决定跳转（概览 → 记事本页签） */
  (e: 'open-in-notes', noteId: number): void
}>()

interface NoteDetail {
  id: number
  title: string
  content_json: string
  section_id: number
  is_private: number
  revision: number
  updated_at: string
}

const message = useMessage()
const detail = ref<NoteDetail | null>(null)
const busy = ref(false)
const empty = ref(true)
const viewerSrc = ref('')

const editor = useEditor({
  extensions: noteExtensions,
  content: '',
  editable: false,
  editorProps: { attributes: { class: 'tiptap-body note-readonly' } },
})

const title = computed(() => detail.value?.title || '笔记预览')
const metaText = computed(() => {
  const d = detail.value
  if (!d) return ''
  const parts = [props.section, d.updated_at].filter(Boolean)
  return parts.join(' · ')
})

/** 同一份数据、同一个容错函数：单元格里的行内节点必须包成段落，否则重建节点会抛异常 */
function applyContent(json: string) {
  const ed = editor.value
  if (!ed) return
  const doc = parseDoc(json)
  const content = doc ? sanitizeTableCells(doc) : (json || '')
  ed.commands.setContent(content as any, { emitUpdate: false })
  empty.value = ed.isEmpty
}

async function loadNote(noteId: number) {
  busy.value = true
  detail.value = null
  empty.value = true
  editor.value?.commands.setContent('', { emitUpdate: false })
  try {
    const d = await api<NoteDetail>('/api/notes/' + noteId)
    detail.value = d
    applyContent(d.content_json)
  } catch (e) {
    message.error('笔记加载失败：' + String(e))
  } finally {
    busy.value = false
  }
}

/** 编辑器实例在异步组件里可能晚于取数就绪，这里补一次内容写入 */
watch(editor, ed => {
  if (ed && detail.value) applyContent(detail.value.content_json)
})

watch(
  () => [props.show, props.noteId] as const,
  ([show, id]) => {
    if (!show || id == null) return
    if (detail.value?.id === id) return
    void loadNote(id)
  },
  { immediate: true },
)

/** 双击图片看原图，与记事本同一手感 */
function onDblClick(e: MouseEvent) {
  const el = e.target as HTMLElement | null
  if (!el || el.tagName !== 'IMG') return
  const src = (el as HTMLImageElement).src
  if (!src) return
  e.preventDefault()
  viewerSrc.value = src
}
</script>

<template>
  <preview-drawer-shell
    :show="show" :title="title"
    @update:show="emit('update:show', $event)"
  >
    <template #actions>
      <div class="grow" />
      <n-button v-if="noteId" size="small" secondary
                @click="emit('open-in-notes', noteId as number)">
        在记事本中编辑
      </n-button>
    </template>

    <n-spin v-if="busy" size="small" />
    <template v-else>
      <div v-if="metaText" class="muted" style="margin-bottom: 10px">{{ metaText }}</div>
      <div class="note-preview" @dblclick="onDblClick">
        <editor-content :editor="editor" class="note-surface" />
        <p v-if="empty" class="muted note-empty">（这一页还没有正文）</p>
      </div>
    </template>
  </preview-drawer-shell>

  <image-lightbox v-if="viewerSrc" :src="viewerSrc" @close="viewerSrc = ''" />
</template>

<style scoped>
.note-preview { padding: 4px 2px 8px; }
.note-surface { outline: none; }
.note-empty { margin: 10px 0 0; font-size: 12px; }

/* 阅读版心与记事本一致：正文与表格 720 居中，图片是唯一允许变宽的元素 */
:deep(.note-readonly) { font-size: 16px; line-height: 1.8; caret-color: transparent; }
:deep(.note-readonly) > :not(img) { max-width: 720px; margin-inline: auto; }
:deep(.note-readonly) > img {
  display: block; margin-inline: auto; max-width: 100%; height: auto;
  border-radius: var(--r-xs); cursor: zoom-in;
}
:deep(.note-readonly h1), :deep(.note-readonly h2), :deep(.note-readonly h3) {
  font-weight: 600; margin: 20px 0 8px;
}
:deep(.note-readonly ul), :deep(.note-readonly ol) { padding-left: 22px; }
:deep(.note-readonly blockquote) {
  margin: 8px 0; padding-left: 10px; border-left: 3px solid var(--line); color: var(--ink-2);
}
:deep(.note-readonly pre) {
  background: var(--paper-2); padding: 10px; border-radius: var(--radius-sm);
  font-size: 13px; overflow-x: auto;
}
:deep(.note-readonly code) {
  background: var(--paper-2); padding: 1px 4px; border-radius: 3px; font-size: 13px;
}
:deep(.note-readonly .wiki-link) {
  color: var(--accent-strong);
  border-bottom: 1px dashed var(--accent);
  cursor: default;
}
/* 宽表横向滚动，不撑破抽屉 */
:deep(.note-readonly .tableWrapper) { overflow-x: auto; }
:deep(.note-readonly table) {
  border-collapse: collapse; table-layout: fixed; width: 100%; margin: 10px 0;
}
:deep(.note-readonly th), :deep(.note-readonly td) {
  position: relative; min-width: 40px; padding: 5px 8px;
  border: 1px solid var(--line); vertical-align: top;
  font-size: 12px; word-break: break-word;
}
:deep(.note-readonly th) { background: var(--paper-3); font-weight: 600; text-align: left; }
/* 行高：由 table 节点的 rowHeight 属性渲染成 --row-h；未设置时回到自然高度 */
:deep(.note-readonly table td), :deep(.note-readonly table th) { height: var(--row-h, auto); }
:deep(.note-readonly th p), :deep(.note-readonly td p) { margin: 0; }
:deep(.note-readonly img) { cursor: zoom-in; }
</style>
