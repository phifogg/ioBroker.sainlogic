'use strict';

// Builds the React components of the admin (src-admin/) and copies them to admin/custom/.
// The result is committed: installs from GitHub and npm run no build step.
// Run `npm ci` in src-admin/ once before (`npm run build:admin -- --install` does it).

const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'src-admin');
const build = path.join(src, 'build');
const target = path.join(root, 'admin', 'custom');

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
fs.cpSync(path.join(src, 'src', 'i18n'), path.join(target, 'i18n'), { recursive: true });

console.log(`Admin components copied to ${path.relative(root, target)}/`);
