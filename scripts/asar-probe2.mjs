import fs from 'node:fs';
const ASAR = '<dsh-install>\\resources\\app.asar';
const fd = fs.openSync(ASAR, 'r');
const buf = Buffer.alloc(64);
fs.readSync(fd, buf, 0, 64, 0);
console.log(buf.toString('hex'));
console.log(JSON.stringify(buf.toString('latin1')));
fs.closeSync(fd);
