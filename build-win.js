// ScreenForge — Windows build script.
// Builds the portable exe and the NSIS installer, giving each its own name
// (electron-builder uses one artifactName for all targets).
'use strict';
const { execSync } = require('child_process');
const fs = require('node:fs');
const path = require('node:path');

const version = require('./package.json').version;
const dist = path.join(__dirname, 'dist');

function build(target) {
  console.log(`\n>>> Building ${target}…`);
  execSync(`npx electron-builder --win ${target}`, { stdio: 'inherit' });
}

function rename(from, to) {
  const f = path.join(dist, from);
  const t = path.join(dist, to);
  if (fs.existsSync(f)) {
    fs.renameSync(f, t);
    console.log(`>>> ${from}  ->  ${to}`);
  }
}

build('portable');
rename(`ScreenForge-Setup-${version}.exe`, `ScreenForge-Portable-${version}.exe`);
build('nsis');

console.log('\nDone. Artifacts in ./dist:');
for (const f of fs.readdirSync(dist).filter((f) => f.endsWith('.exe'))) {
  const mb = (fs.statSync(path.join(dist, f)).size / (1024 * 1024)).toFixed(1);
  console.log(`  ${f}  (${mb} MB)`);
}
