/**
 * ProseMirror JSON → 只读 HTML（2026-12-03）。
 *
 * 用途：概览抽屉里的运维记录只读视图。业务记录的富文本字段比记事本窄得多
 * （RichTextField 只配了 StarterKit + Image，没有表格/双链），所以不值得为 4 个字段
 * 各建一个 TipTap 实例；一个纯函数渲染即可，也不涉及编辑器生命周期。
 *
 * 安全：文本一律先转义再拼标签，属性只取白名单字段并按 HTML 属性转义；
 * 图片只接受 /api/ 开头的站内地址（与后端"图片走附件端点"的约定一致），
 * 拒绝 data: 与外部 http(s)，避免把用户内容当远程资源加载。
 */
import { parseDoc, type PMNode } from './richtext'

const BLOCK_TAGS: Record<string, string> = {
  paragraph: 'p',
  blockquote: 'blockquote',
  codeBlock: 'pre',
  heading: '',          // 由 level 决定
  bulletList: 'ul',
  orderedList: 'ol',
  listItem: 'li',
  table: 'table',
  tableRow: 'tr',
  tableHeader: 'th',
  tableCell: 'td',
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;')
}

function safeSrc(src: unknown): string {
  const value = String(src ?? '')
  return value.startsWith('/api/') ? value : ''
}

function renderMarks(text: string, marks: any[]): string {
  let html = escapeHtml(text)
  for (const mark of marks) {
    const type = mark?.type
    if (type === 'bold') html = `<strong>${html}</strong>`
    else if (type === 'italic') html = `<em>${html}</em>`
    else if (type === 'strike') html = `<s>${html}</s>`
    else if (type === 'code') html = `<code>${html}</code>`
    else if (type === 'link') {
      // 只放行 http/https：站内相对链接在只读预览里点了会离开当前应用
      const href = String(mark?.attrs?.href ?? '')
      if (/^https?:\/\//i.test(href)) {
        html = `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`
      }
    }
  }
  return html
}

function renderNode(node: PMNode | undefined): string {
  if (!node || typeof node !== 'object') return ''
  const type = String(node.type ?? '')
  const children = Array.isArray(node.content) ? node.content : []

  if (type === 'text') return renderMarks(String(node.text ?? ''), (node as any).marks ?? [])
  if (type === 'hardBreak') return '<br>'
  if (type === 'horizontalRule') return '<hr>'
  if (type === 'image') {
    const src = safeSrc(node.attrs?.src)
    if (!src) return ''
    const alt = escapeAttr(String(node.attrs?.alt ?? '图'))
    const title = node.attrs?.title ? ` title="${escapeAttr(String(node.attrs.title))}"` : ''
    return `<img src="${escapeAttr(src)}" alt="${alt}"${title} loading="lazy">`
  }

  const inner = children.map(renderNode).join('')
  if (type === 'heading') {
    const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2))
    return `<h${level}>${inner}</h${level}>`
  }
  if (type === 'codeBlock') return `<pre><code>${inner}</code></pre>`
  const tag = BLOCK_TAGS[type]
  if (!tag) return inner          // 未知节点：保留内容，不丢字
  return `<${tag}>${inner}</${tag}>`
}

/** 富文本列值（JSON 字符串 / 对象 / 旧纯文本）→ 只读 HTML。空值返回空串。 */
export function docToHtml(value: unknown): string {
  const doc = parseDoc(value)
  if (!doc) {
    const text = typeof value === 'string' ? value.trim() : ''
    return text ? `<p>${escapeHtml(text)}</p>` : ''
  }
  const html = (doc.content ?? []).map(renderNode).join('')
  // 空段落会渲染成 0 高度的空行，这里合并掉连续空 <p>
  return html.replace(/<p><\/p>/g, '')
}
