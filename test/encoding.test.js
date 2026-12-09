// The npm tarball is packed from the working tree, so whatever encoding a file
// has locally ships to users. Release 0.6.6 was published with a UTF-8 BOM on
// package.json, index.js, tools/write.js and README.md; the DSH installer reads
// package.json with JSON.parse, which refuses the BOM and rejects the install:
//   SyntaxError: Unexpected token '\uFEFF' ... is not valid JSON
// 0.6.5 had no BOM, so these tests exist to keep it that way.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['.git', 'node_modules', '.tmp', 'audits', 'dist', 'tmp'])
const BOM = Buffer.from([0xEF, 0xBB, 0xBF])

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

function hasBom(file) {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(3)
    const read = fs.readSync(fd, head, 0, 3, 0)
    return read === 3 && head.equals(BOM)
  } finally {
    fs.closeSync(fd)
  }
}

test('no shipped file starts with a UTF-8 BOM', () => {
  const offenders = walk(root)
    .filter((file) => hasBom(file))
    .map((file) => path.relative(root, file))
  assert.deepEqual(offenders, [], `UTF-8 BOM would ship to npm users: ${offenders.join(', ')}`)
})

test('package.json survives JSON.parse exactly as the installer reads it', () => {
  const text = fs.readFileSync(path.join(root, 'package.json'), 'utf8')
  assert.notEqual(text.charCodeAt(0), 0xFEFF, 'package.json starts with a UTF-8 BOM')
  assert.equal(text[0], '{', 'package.json must start with a JSON object')
  assert.doesNotThrow(() => JSON.parse(text))
})
