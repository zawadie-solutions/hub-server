const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStore } = require('../data/systemInstructions');
const { documentSignatureOk } = require('../services/fileParser');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ombeni-instr-'));

test('each save keeps the version it replaced, with who and where from', () => {
  const store = createStore(tmp());
  store.set('Be formal.', 'Ann', 'Typed in Settings');
  store.set('Be brief.', 'Ben', 'Uploaded file: policy.pdf');
  assert.equal(store.get().body, 'Be brief.');
  assert.equal(store.get().source, 'Uploaded file: policy.pdf');
  const [prev] = store.history();
  assert.equal(prev.body, 'Be formal.');
  assert.equal(prev.savedBy, 'Ann');
});

test('restore brings back an earlier version and keeps the current one', () => {
  const store = createStore(tmp());
  store.set('v1', 'Ann');
  store.set('v2', 'Ann');
  const v1 = store.history().find(v => v.body === 'v1');
  store.restore(v1.id, 'Ben');
  assert.equal(store.get().body, 'v1');
  assert.match(store.get().source, /^Restored/);
  assert.ok(store.history().some(v => v.body === 'v2'));
  assert.equal(store.restore('nope', 'Ben'), null);
});

test('history is capped at 10 and oversized text is refused', () => {
  const store = createStore(tmp());
  for (let i = 0; i < 15; i++) store.set(`v${i}`, 'Ann');
  assert.equal(store.history().length, 10);
  assert.throws(() => store.set('x'.repeat(50001), 'Ann'), /limited/);
});

test('a renamed file is refused by its first bytes', () => {
  assert.equal(documentSignatureOk('.pdf', Buffer.from('%PDF-1.7 ...')), true);
  assert.equal(documentSignatureOk('.pdf', Buffer.from('MZ\x90\x00 not a pdf')), false);
  assert.equal(documentSignatureOk('.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14])), true);
  assert.equal(documentSignatureOk('.docx', Buffer.from('hello world')), false);
  assert.equal(documentSignatureOk('.txt', Buffer.from('anything')), true);
});
