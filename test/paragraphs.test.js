import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleParagraphs, replaceLines, selectedDocument, sameSelection } from '../src/paragraphs.js'

const original = 'Source 🏔\n\nDetails pending\nFooter\n'
function editor(text,selection = text) {
  return {tree:'- [25] AXTextArea focused valueWritable=true selectionWritable=true = ' + JSON.stringify(text) +
    ' selection=[0,' + selection.length + '] selectedText=' + JSON.stringify(selection)}
}

test('one multiline editor preserves blank lines and final newline and requires exact selection', () => {
  const change = [['Details pending','Details complete']]
  const view = editor(original)
  assert.deepEqual(visibleParagraphs(view), original.split('\n'))
  const result = replaceLines(view, change)
  assert.equal(result.text,'Source 🏔\n\nDetails complete\nFooter\n')
  assert.ok(result.verify(editor(result.text)))
  assert.equal(result.verify(editor(result.text.trim())),false)
  for (const wrong of [editor(original,original.slice(1)), editor(original,original.replace('Footer','Header')),
    {tree:view.tree.replace(' focused','')}, {...view,secureFocus:true}, {...view,incomplete:true},
    {tree:view.tree+'\n- [44] AXTextArea valueWritable=true = "Another" selection=[0,0]'}]) {
    assert.throws(()=>replaceLines(wrong,change))
  }
})

test('a manual paste fallback requires complete, stable, plain-text structure', () => {
  const text = original.replace('pending','complete')
  const edit = selectedDocument(editor(original),text)
  assert.ok(edit.verify(editor(text)))
  assert.ok(!edit.verify(editor(original)))
  for (const value of [original, 'single', text.trim(), text + '\n', text.replace('complete','\t'), 'x'.repeat(5000)]) {
    assert.equal(selectedDocument(editor(original),value), undefined)
  }
  assert.equal(selectedDocument(editor(original,original.slice(0,-1)), text), undefined)
  assert.equal(selectedDocument({...editor(original),incomplete:true}, text), undefined)
})

test('a complete editor permits a toolbar refresh without accepting a new keyboard target', () => {
  const before = {focused:'one', tree:'- [0] AXWindow "Draft"\n  - AXGroup "Body"\n    ' +
    editor(original).tree + '\n  - AXButton disabled "Copy"'}
  const after = {...before,tree:before.tree.replace('AXButton disabled','[16] AXButton')}
  assert.ok(sameSelection(before,after,'one'))
  for (const other of [{...after,focused:'two'}, {...after,secureFocus:true}, {...after,incomplete:true},
    {...after,image:{}}, {...after,bounds:{x:0}}, ...['Draft','Body','pending','[25]','selectedText='].map(key =>
      ({...after,tree:after.tree.replace(key,'Other')})), ...['AXSheet','AXDialog','AXTextField focused'].map(role =>
      ({...after,tree:after.tree+'\n  - [40] '+role}))]) {
    assert.ok(!sameSelection(before,other,'one'))
  }
})
