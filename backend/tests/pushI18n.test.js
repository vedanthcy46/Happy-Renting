'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DICTIONARY, SUPPORTED_LANGUAGES, t } = require('../services/i18n');

const walk = (dir, out = []) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'tests', 'logs'].includes(f.name)) continue;
    const full = path.join(dir, f.name);
    if (f.isDirectory()) walk(full, out);
    else if (f.name.endsWith('.js')) out.push(full);
  }
  return out;
};

test('every i18nKey / i18nBodyKey used in the backend exists in the dictionary', () => {
  const used = new Set();
  for (const file of walk(path.join(__dirname, '..'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/i18n(?:Body)?Key\s*:\s*[^,\n}]*/g)) {
      for (const k of m[0].matchAll(/'([A-Za-z]+(?:\.[A-Za-z]+)+)'/g)) used.add(k[1]);
    }
  }
  assert.ok(used.size > 0);
  const missing = [...used].filter(k => !DICTIONARY[k]);
  assert.deepEqual(missing, []);
});

test('every dictionary entry is translated into all supported languages', () => {
  for (const [key, entry] of Object.entries(DICTIONARY)) {
    for (const lang of SUPPORTED_LANGUAGES) {
      assert.ok(entry[lang], `${key} missing ${lang}`);
    }
  }
});

test('translations keep their placeholders and use the right script', () => {
  const vars = { amount: 5000, month: '2026-12' };
  assert.equal(t('bill.generated.body', vars, 'en'), 'Your bill of ₹5000 for 2026-12 is ready.');
  for (const lang of SUPPORTED_LANGUAGES) {
    assert.ok(!/\{\{/.test(t('bill.generated.body', vars, lang)), lang);
  }
  // Telugu text must not contain Kannada characters (U+0C80–0CFF).
  for (const [key, entry] of Object.entries(DICTIONARY)) {
    assert.ok(!/[ಀ-೿]/.test(entry.te), `${key} (te) contains Kannada script`);
  }
});
