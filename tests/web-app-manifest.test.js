'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));

test('every icon the manifest names exists at the size it claims', () => {
  for (const icon of manifest.icons) {
    const bytes = fs.readFileSync(path.join(root, icon.src));
    if (icon.type !== 'image/png') continue;
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, icon.sizes, icon.src);
  }
  const file = purpose => fs.readFileSync(path.join(root, manifest.icons.find(icon => icon.purpose === purpose && icon.sizes === '512x512').src));
  assert.ok(!file('any').equals(file('maskable')), 'a phone crops the maskable icon, so it needs its own drawing');
});

test('every built page can be installed and has an icon and a link preview', () => {
  for (const page of ['index.html', 'anywhere/index.html', 'sv/index.html', 'sv/anywhere/index.html']) {
    const html = fs.readFileSync(path.join(root, 'frontend/dist', page), 'utf8');
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/, page);
    assert.match(html, /<link rel="apple-touch-icon" href="\/assets\/icons\/apple-touch-icon\.png">/, page);
    assert.match(html, /<meta property="og:title" content="[^"]+">/, page);
  }
});
