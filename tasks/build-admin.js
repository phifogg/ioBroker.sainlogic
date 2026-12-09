'use strict';

// Builds the React components of the admin (src-admin/) and copies them to admin/custom/.
// The result is committed: installs from GitHub and npm run no build step.
// Run `npm ci` in src-admin/ once before (`npm run build:admin -- --install` does it).

const { execSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src-admin');
const build = path.join(src, 'build');
const target = path.join(root, 'admin', 'custom');
const ENTRY = 'customComponents.js';

if (process.argv.includes('--install')) {
    execSync('npm ci', { cwd: src, stdio: 'inherit' });
}

fs.rmSync(build, { recursive: true, force: true });
execSync('npm run build', { cwd: src, stdio: 'inherit' });

fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(build, target, {
    recursive: true,
    // index.html only serves the vite dev server
    filter: file => path.relative(build, file) !== 'index.html',
});

// Browsers kept customComponents.js of the previous version in their cache: the URL in jsonConfig.json
// carries a hash of the file, so it changes with every build that changes the components.
const hash = crypto
    .createHash('sha256')
    // same line endings on every OS (git for Windows checks out with CRLF), see admincomponents.test.js
    .update(fs.readFileSync(path.join(target, ENTRY), 'utf8').replace(/\r\n/g, '\n'))
    .digest('hex')
    .slice(0, 10);
const configFile = path.join(root, 'admin', 'jsonConfig.json');
const config = fs.readFileSync(configFile, 'utf8');
const updated = config.replace(/"custom\/customComponents\.js(\?v=[0-9a-f]*)?"/g, `"custom/${ENTRY}?v=${hash}"`);
if (updated !== config) {
    fs.writeFileSync(configFile, updated);
}

console.log(`Admin components copied to ${path.relative(root, target)}/, version ${hash}`);
