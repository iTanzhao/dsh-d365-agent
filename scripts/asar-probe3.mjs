import fs from 'node:fs';
const ASAR = '<dsh-install>\\resources\\app.asar';
const fd = fs.openSync(ASAR, 'r');
const sizeBuf = Buffer.alloc(16);
fs.readSync(fd, sizeBuf, 0, 16, 0);
const headerSize = sizeBuf.readUInt32LE(4);
const headerBuf = Buffer.alloc(headerSize);
fs.readSync(fd, headerBuf, 0, headerSize, 16);
const text = headerBuf.toString('utf8');
const end = text.lastIndexOf('}');
const header = JSON.parse(text.slice(0, end + 1));

const out = [];
function walk(node, prefix) {
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const p = `${prefix}/${name}`;
    if (entry.files) walk(entry, p);
    else if (/plugin[\\/]client|dsh-doc|ui-plugin|skill/i.test(p) && /\.(ts|md|mjs)$/.test(p)) out.push(p);
  }
}
walk(header, '');
console.log('matches:', out.length);
console.log(out.filter((p) => !p.includes('node_modules')).slice(0, 80).join('\n'));
fs.closeSync(fd);
