/* Copies browser libraries from node_modules into public/vendor so the app works offline.
 * Runs after `npm install`. Missing files are skipped: the app falls back to the CDN. */
const fs = require('fs');
const path = require('path');

const jobs = [
  ['pdfjs-dist/build/pdf.min.js', 'pdf.min.js'],
  ['pdfjs-dist/build/pdf.worker.min.js', 'pdf.worker.min.js'],
  ['mammoth/mammoth.browser.min.js', 'mammoth.browser.min.js']
];
const out = path.join(__dirname, '..', 'public', 'vendor');
fs.mkdirSync(out, { recursive: true });

let copied = 0;
for (const [from, to] of jobs) {
  const source = path.join(__dirname, '..', 'node_modules', from);
  if (fs.existsSync(source)) { fs.copyFileSync(source, path.join(out, to)); copied++; }
  else console.log('vendor: skipped ' + from + ' (not installed). The CDN copy will be used.');
}
console.log(`vendor: copied ${copied} of ${jobs.length} files to public/vendor`);
