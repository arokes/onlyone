/**
 * 记事本富文本的扩展集合（2026-12-03）：编辑器与只读预览共用同一份。
 *
 * 只读预览（概览抽屉）必须与编辑态渲染一致，尤其是表格：colwidth 由
 * prosemirror-tables 的 columnResizing 插件渲染成 <colgroup>，rowHeight 由自定义属性
 * 渲染成 CSS 变量 --row-h。两处各自 configure 一次迟早会漂移，所以只有这一份。
 * 只读编辑器里 view.editable=false，插件的鼠标手柄不会响应，不需要单独裁剪配置。
 */
import StarterKit from '@tiptap/starter-kit'
import TiptapImage from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { WikiLink } from './wikiLink'

/** 表格节点：在原生 Table 上加 rowHeight 属性（px）。
 *
 * Tiptap 没有行高概念（合并单元格下"行高"本身有歧义），这里用整表行高：
 * 属性随 content_json 持久化，渲染成 CSS 变量 --row-h，由单元格 height 生效。
 * 列宽仍走原生 resizable（写 colwidth，随文档保存，换设备不再重算跳动）。
 */
export const TableWithHeight = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      rowHeight: {
        default: null,
        parseHTML: el => el.getAttribute('data-row-height'),
        renderHTML: attrs => (attrs.rowHeight
          ? { 'data-row-height': String(attrs.rowHeight), style: `--row-h:${attrs.rowHeight}px` }
          : {}),
      },
    }
  },
})

/** 扩展实例可跨编辑器复用（TipTap 按编辑器创建各自的 context），因此直接用常量数组。 */
export const noteExtensions = [
  StarterKit,
  TiptapImage,
  // allowTableNodeSelection 让点表格边缘可整表选中，方便删除 / 剪切。
  TableWithHeight.configure({
    resizable: true,
    // 默认 5px 的命中区太窄，稍微偏一点就变成选中文字；8px 更好抓
    handleWidth: 8,
    lastColumnResizable: true,
    allowTableNodeSelection: true,
  }),
  TableRow,
  TableHeader,
  TableCell,
  // [[页面标题]] 的虚线下划线 + 点击跳转（只做装饰，不改文档结构）
  WikiLink,
]
