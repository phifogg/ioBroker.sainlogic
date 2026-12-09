'use strict';

const { expect } = require('chai');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// React components of the admin: sources in src-admin/, build result in admin/custom/ (npm run build:admin)
describe('Admin components', () => {
    const i18nDir = path.join(__dirname, 'src-admin', 'src', 'i18n');
    const en = JSON.parse(fs.readFileSync(path.join(i18nDir, 'en.json'), 'utf8'));
    const sources = fs
        .readdirSync(path.join(__dirname, 'src-admin', 'src'))
        .filter(file => /\.tsx?$/.test(file))
        .map(file => fs.readFileSync(path.join(__dirname, 'src-admin', 'src', file), 'utf8'))
        .join('\n');

    it('loads the current build: the URL in jsonConfig carries the hash of customComponents.js', () => {
        // line endings as built: git for Windows checks the file out with CRLF
        const entry = fs
            .readFileSync(path.join(__dirname, 'admin', 'custom', 'customComponents.js'), 'utf8')
            .replace(/\r\n/g, '\n');
        const hash = crypto.createHash('sha256').update(entry).digest('hex').slice(0, 10);
        const config = fs.readFileSync(path.join(__dirname, 'admin', 'jsonConfig.json'), 'utf8');
        const urls = config.match(/"custom\/customComponents\.js[^"]*"/g) ?? [];
        expect(urls).to.not.be.empty;
        for (const url of urls) {
            expect(url, 'run npm run build:admin').to.equal(`"custom/customComponents.js?v=${hash}"`);
        }
    });

    it('has the same texts in every language, English not empty (translate-adapter once emptied it)', () => {
        expect(Object.keys(en)).to.have.length.above(10);
        for (const file of fs.readdirSync(i18nDir)) {
            const words = JSON.parse(fs.readFileSync(path.join(i18nDir, file), 'utf8'));
            expect(Object.keys(words).sort(), file).to.deep.equal(Object.keys(en).sort());
            for (const [key, text] of Object.entries(words)) {
                expect(text, `${file}: ${key}`).to.be.a('string').and.not.equal('');
                // the placeholders of the summary must survive the translation
                expect(text.split('%s').length, `${file}: ${key}`).to.equal(en[key].split('%s').length);
            }
        }
    });

    it('has a text for every key used in the components', () => {
        const used = [...sources.matchAll(/\bt\('([A-Za-z_]+)'/g)].map(match => match[1]);
        expect(used).to.not.be.empty;
        // status chips use t(`status_${status}`) and t(`status_${status}_hint`)
        const union = /export type FieldStatus =([^;]+);/.exec(sources)?.[1] ?? '';
        const statuses = [...union.matchAll(/\|\s*'(\w+)'/g)].map(match => match[1]);
        expect(statuses).to.include('active');
        for (const status of statuses) {
            used.push(`status_${status}`, `status_${status}_hint`);
        }
        for (const key of used) {
            expect(en, key).to.have.property(`sainlogic_${key}`);
        }
    });
});
