/**
 * Sandboxed, read-only preview of a Dataverse Web Resource.
 *
 * The design is deliberately defensive: an org's HTML is untrusted content, so
 * it never runs on the settings-page origin and never gets network access.
 * The preview is a local file the user opens themselves, containing one
 * sandboxed iframe (opaque origin, no `allow-same-origin`) whose content is
 * pinned by a CSP that blocks external requests. Scripts stay allowed so
 * animations and local interactivity still work; fetching, forms, top
 * navigation, popups, and plugins do not.
 */
import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'

export const PREVIEW_MAX_BYTES = 256 * 1024
export const PREVIEW_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "script-src 'unsafe-inline'",
].join('; ')

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Compose the wrapper document: banner + sandboxed iframe + CSP for the frame. */
export function buildPreviewDocument({ name, content, generatedAt = new Date() }) {
  const inner = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">${content}`
  const when = generatedAt instanceof Date ? generatedAt.toISOString() : String(generatedAt)
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}; frame-src 'self' data:">
<title>Web 资源预览 · ${escapeHtml(name)}</title>
<style>
  body { margin: 0; font: 13px/1.5 system-ui, sans-serif; background: #f5f5f5; }
  header { padding: 8px 12px; background: #fff; border-bottom: 1px solid #ddd; color: #333; }
  header b { color: #111; }
  header span { color: #777; margin-left: 8px; }
  iframe { display: block; width: 100%; height: calc(100vh - 40px); border: 0; background: #fff; }
</style></head>
<body>
<header>只读预览 · <b>${escapeHtml(name)}</b><span>生成于 ${escapeHtml(when)} · 脚本运行在隔离 iframe（opaque origin）· 禁止外部网络请求 · 关闭此页即结束</span></header>
<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtml(inner)}"></iframe>
</body></html>`
}

/** Absolute path of the preview file for one web resource name. */
export function previewFilePath(dataDir, name, stamp = new Date()) {
  const slug = String(name)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 80) || 'preview'
  const time = stamp.toISOString().replace(/[:.]/g, '-')
  return join(resolve(dataDir), 'previews', `${slug}-${time}.html`)
}

export async function writePreviewFile({ dataDir, name, content, generatedAt }) {
  const target = previewFilePath(dataDir, name, generatedAt ?? new Date())
  await mkdir(join(resolve(dataDir), 'previews'), { recursive: true })
  await writeFile(target, buildPreviewDocument({ name, content, generatedAt }), 'utf8')
  return target
}
