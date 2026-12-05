import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  PREVIEW_CSP,
  PREVIEW_MAX_BYTES,
  buildPreviewDocument,
  escapeHtml,
  previewFilePath,
} from '../lib/preview.js'

test('escapeHtml closes every markup path inside srcdoc', () => {
  const out = escapeHtml('<script>alert("x")</script> & \'y\'')
  assert.equal(out, '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;')
})

test('preview document sandboxes the frame and pins it with the CSP', () => {
  const html = buildPreviewDocument({
    name: 'new_/pages/demo.html',
    content: '<h1>hello</h1><script>document.body.dataset.ok = 1</script>',
    generatedAt: new Date('2026-12-05T00:00:00Z'),
  })
  assert.match(html, /sandbox="allow-scripts"/)
  assert.doesNotMatch(html, /allow-same-origin/)
  assert.ok(html.includes(PREVIEW_CSP))
  assert.match(html, /2026-12-05T00:00:00\.000Z/)
  // the resource body only ever appears escaped inside the srcdoc attribute
  assert.ok(html.includes('&lt;h1&gt;hello&lt;/h1&gt;'))
  assert.ok(!html.includes('<h1>hello</h1>'))
  // the page itself refuses network access and framing from elsewhere
  assert.match(html, /default-src 'none'/)
})

test('preview file path stays inside the data directory', () => {
  const path = previewFilePath('E:\\data', 'new_/pages/../../evil.html', new Date('2026-12-05T00:00:00Z'))
  assert.ok(path.includes('previews'))
  assert.ok(!path.includes('..'))
  assert.ok(path.endsWith('.html'))
  assert.equal(PREVIEW_MAX_BYTES, 256 * 1024)
})

test('preview document escapes the resource name in the banner', () => {
  const html = buildPreviewDocument({ name: '<img src=x onerror=alert(1)>', content: 'hi' })
  assert.ok(!html.includes('<img src=x'))
  assert.ok(html.includes('&lt;img src=x'))
})
