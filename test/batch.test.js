import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareBatch, runBatch } from '../src/batch.js'
import { connectFlow } from '../src/ptc.js'
import { fixture } from './fixture.js'

const read = { op:'observe', app:'Left' }
const act = { op:'act', app:'Right', plan:'invoke 1' }
const batch = (...steps) => ({ op:'batch', mode:'background', steps })
const signal = new AbortController().signal

test('batch validates every child before input and cannot widen mode or run a nested task', () => {
  for (const last of [{...act,mode:'drive'}, {...act,vision:true}, {...act,plan:'invalid'},
    {...read,screenOnly:true}, {...read,op:'task',goal:'copy'}, batch(read), {op:'stop'},
    {op:'apply',app:'A',fields:[['Label','two\ncommands']]}]) {
    assert.throws(() => prepareBatch(batch(act,last)))
  }
  assert.throws(() => prepareBatch(batch(...Array(7).fill(read))))
  assert.throws(() => prepareBatch({...batch(act),mode:'drive'}))
  assert.equal(prepareBatch({op:'batch',steps:[act]})[0].mode,'preview')
})

test('program preset keeps windows separate and stops on the first stale observation', async () => {
  const d = fixture()
  const flow = connectFlow(() => ({cua:({method,params})=>d.call(method,params,signal)}))
  const res = await flow(batch(read,{...act,frame:'wrong'},act))
  assert.equal(res.stoppedAt,2)
  assert.equal(res.status,'stale')
  assert.deepEqual(res.results.map(x=>x.app),['Left','Right'])
  assert.equal(res.metrics.reads,2)
  assert.equal(res.metrics.dispatched,0)
  assert.ok(!d.calls.some(r=>r.method==='invoke'))
})

test('unverified effects stop later inputs, confirmed effects allow the next window', async () => {
  for(const [status,expected] of [['dispatched',1],['value-mismatch',1],['matched',2]]) {
    const calls = []
    const r = await runBatch(prepareBatch(batch(act,read)), async (part,m) => {
      calls.push(part.app)
      m.reads++
      if (part.op === 'observe') return {status:'observed'}
      m.dispatched++
      m.firstInputMs = 4
      return { status }
    },signal)
    assert.equal(calls.length,expected)
    assert.equal(r.metrics.dispatched,1)
    assert.ok(r.metrics.firstInputMs >= 4)
    assert.equal(r.metrics.reads,expected)
    assert.equal(r.stoppedAt,expected===2 ? undefined : 1)
  }
})

test('a stopped batch cannot deliver pending actions', async () => {
  const c = new AbortController()
  let calls=0
  await assert.rejects(runBatch([read,act],async()=>{calls++; c.abort();return {status:'observed'}},c.signal),/abort/i)
  assert.equal(calls,1)
})
