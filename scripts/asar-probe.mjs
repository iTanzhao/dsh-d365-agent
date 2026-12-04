import fs from 'node:fs';

const ASAR = '<dsh-install>\\resources\\app.asar';
const fd = fs.openSync(ASAR, 'r');
const sizeBuf = Buffer.alloc(8);
fs.readSync(fd, sizeBuf, 0, 8, 0);
console.log('word0', sizeBuf.readUInt32LE(0), 'word1', sizeBuf.readUInt32LE(4));
const headerSize = sizeBuf.readUInt32LE(4);
const headerBuf = Buffer.alloc(headerSize);
fs.readSync(fd, headerBuf, 0, headerSize, 8);
const header = JSON.parse(headerBuf.toString('utf8').replace(/\u0000+$/, ''));

const out = [];
function walk(node, prefix) {
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const p = `${prefix}/${name}`;
    if (entry.files) walk(entry, p);
    else if (/plugin[\\/]client|dsh-doc|dsh-doc/.test(p) && /\.(ts|md|d\.ts)$/.test(p)) {
      out.push(`${p}  offset=${entry.offset} size=${entry.size}`);
    }
  }
}
walk(header, '');
console.log(out.slice(0, 120).join('\n'));
fs.closeSync(fd);
