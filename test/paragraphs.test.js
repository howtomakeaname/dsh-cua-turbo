import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleParagraphs, replaceLines } from '../src/paragraphs.js'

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
