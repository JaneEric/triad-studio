import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import http from 'node:http'
import { localStudio, seedHistory, until } from './localStudio.mjs'
import { DispatchQueue } from '../dist-server/dispatchQueue.js'
import { normalizeReset } from '../runtime/scripts/quota-check.mjs'

const newId = () => 'chat-' + randomUUID()
function scenario(name, run) {
  test(name, {timeout:30000}, async t => {
    const studio = await localStudio()
    t.after(studio.close)
    await run(studio)
  })
}

scenario('stop invalidates pending routing, queued corrections and consulting, but allows later turns',
  async ({api,send,hold,release,job,calls,finish}) => {
    const task = newId()
    hold('job')
    hold('route')
    const {jobId} = await send(task,'hold','Stop')
    const stop = body => api('jobs/'+jobId+'/cancel',body)
    await until(()=>calls().some(c=>c.codex==='hold'))
    const pending = send(task,'slow')
    await until(()=>calls().some(c=>c.msg==='slow'))
    assert.equal((await send(task,'code queued',undefined,{respondAsync:true})).http,202)
    assert.ok((await stop({executionId:jobId})).ok)
    release('route')
    assert.equal((await pending).error,'已取消')
    const resumed = await send(task,'hold')
    await until(()=>calls().some(c=>c.codex==='hold' && c.resume))
    assert.equal(resumed.jobId,jobId)
    assert.equal((await stop({executionId:jobId})).ok,false)
    assert.equal(job(jobId).status,'running')
    assert.equal(calls().some(c=>c.msg==='code queued' || c.codex==='slow'),false)
    hold('consult')
    const reviewing = send(task,'review design')
    await until(()=>calls().some(c=>c.consult))
    assert.ok((await stop({executionId:resumed.interventionId})).ok)
    release('consult')
    assert.equal((await reviewing).error,'已取消')
    assert.equal((await finish(jobId)).status,'cancelled')
    assert.equal(calls().filter(c=>c.codex).length,2)
    assert.equal((await api('snapshot')).ledger[0].status,'cancelled')
  })

scenario('late stops preserve terminal states and commands retain their position across multiple resumes',
  async ({api,send,finish,blocks,job}) => {
    const task = newId()
    const first = await send(task,'code first','Order')
    for (const text of ['code second','code third']) {
      await finish(first.jobId)
      assert.equal((await send(task,text)).jobId,first.jobId)
    }
    await finish(first.jobId)
    const before = job(first.jobId)
    assert.equal(before.status,'completed')
    await api('jobs/'+first.jobId+'/cancel',{})
    assert.deepEqual(job(first.jobId),before)
    const log = (await blocks(task)).map(b=>b.command||b.markdown||b.text)
    for (const [a,b] of [['first','second'],['second','third']]) {
      const command=log.indexOf('/bin/zsh -lc "echo code '+a+'" in .')
      assert.ok(command>log.indexOf('code '+a) && command<log.indexOf('code '+b),JSON.stringify(log))
      assert.ok(log.indexOf('DONE code '+a)<log.indexOf('code '+b))
    }
    assert.equal(log.at(-1),'DONE code third')
  })

scenario('new and resumed jobs cannot finish or be reviewed without a report for this turn',
  async ({send,finish,blocks,calls,api}) => {
    const task = newId()
    const a = await send(task,'code original','Reports')
    await finish(a.jobId)
    for (const [id,name] of [[task,undefined],[newId(),'Empty']]) {
      const r = await send(id,'review empty',name)
      const meta=await finish(r.jobId)
      assert.equal(meta.status,'failed')
      assert.equal(meta.missingReport,true)
      assert.ok((await blocks(id)).some(b=>b.type==='guard_notice' && b.message.includes('执行报告')))
      await api('jobs/'+r.jobId+'/cancel',{})
      assert.equal((await finish(r.jobId)).status,'failed')
    }
    assert.equal((await blocks(task)).filter(b=>b.markdown==='DONE code original').length,1)
    const retry=await send(task,'review fixed')
    await finish(retry.jobId)
    await until(async ()=>(await blocks(task)).at(-1)?.markdown==='verified')
    assert.equal(calls().filter(c=>c.review).length,1)
    assert.match(calls().find(c=>c.review).review,/DONE review fixed/)
    const log = await blocks(task)
    const warnings = log.filter(b=>b.type==='guard_notice' && b.message.includes('执行报告'))
    assert.equal(warnings.length,1)
    assert.ok(log.indexOf(warnings[0])<log.findIndex(b=>b.text==='review fixed'))
  })

scenario('only a pre-session failure starts a new job and the original read-only limit is retained',
  async ({api,send,finish,calls,blocks}) => {
    const task = newId()
    await api('config',{permissions:{codexReadOnly:true}},'PUT')
    const first=await send(task,'failstart','Retry')
    assert.equal((await finish(first.jobId)).status,'failed')
    await api('config',{permissions:{codexReadOnly:false}},'PUT')
    const second=await send(task,'code retry')
    assert.ok(second.ok)
    assert.notEqual(first.jobId,second.jobId)
    assert.equal((await finish(second.jobId)).status,'completed')
    const retry=calls().find(c=>c.codex==='code retry')
    assert.equal(retry.resume,false)
    assert.ok(retry.args.includes('read-only'))
    assert.ok((await blocks(task)).some(b=>b.title==='已重新启动 Codex'))
    const third=await send(task,'code next')
    assert.equal(third.jobId,second.jobId)
    await finish(third.jobId)
    assert.equal(calls().find(c=>c.codex==='code next').session,retry.session)
    assert.equal((await api('snapshot')).ledger.length,1)
  })

scenario('HTTP and CLI chunk boundaries preserve Unicode and every reply keeps its actual model',
  async ({api,send,blocks,calls,base}) => {
    const id=newId()
    await api('config',{gemini:{model:'gemini-4-carbon',effort:'low'}},'PUT')
    await send(id,'first','Unicode')
    await api('config',{gemini:{model:'gemini-4-neon',effort:'max'}},'PUT')
    const text='检查中文分段🧰'+'测'.repeat(50000)
    const body=Buffer.from(JSON.stringify({taskId:id,taskType:'event',text}))
    const cut=body.indexOf(Buffer.from('中'))+1
    await new Promise((resolve,reject)=>{
      const req=http.request(base+'intervene',{method:'POST',headers:{'Content-Type':'application/json',
        'Content-Length':body.length}},res=>{res.resume();res.on('end',()=>resolve())})
      req.on('error',reject)
      req.write(body.subarray(0,cut))
      setTimeout(()=>req.end(body.subarray(cut)),100)
    })
    assert.equal(calls().at(-1).msg,text)
    const log=await blocks(id)
    assert.equal(log.at(-2).text,text)
    assert.deepEqual(log.filter(b=>b.type==='final_markdown').map(b=>[b.model,b.markdown]),
      [['gemini-4-carbon-low','中文回复'],['gemini-4-neon-xhigh','中文回复']])
    await send(id,'ask opinion')
    assert.ok((await blocks(id)).some(b=>b.markdown==='中文建议'))
    assert.equal((await api('intervene',{text:'测'.repeat(90000)})).http,413)
  })

scenario('history beyond 120 items remains indexed, including active threads and project counts',
  async ({api,send,home,data,hold,finish,release}) => {
    hold('job')
    const id=newId()
    const first=await send(id,'hold','Live')
    seedHistory(data,home,121)
    const snap=await api('snapshot')
    assert.equal(snap.ledger.length,122)
    assert.ok(snap.ledger.some(e=>e.summary==='history-0'))
    assert.ok(snap.ledger.some(e=>e.id===id && e.runningCodexIds.includes(first.jobId)))
    assert.equal(snap.projects.find(p=>p.name==='Live').counts.running,1)
    assert.equal(snap.projects.find(p=>p.cwd===home).counts.total,121)
    release('job')
    await finish(first.jobId)
  })

scenario('two real worker failures count on their conversation only, including a failed resume',
  async ({api,send,finish}) => {
    const id=newId()
    const other=newId()
    await send(other,'question','Other')
    const first=await send(id,'fail one','Failures')
    await finish(first.jobId)
    const next=await send(id,'fail two')
    assert.equal(next.jobId,first.jobId)
    await finish(next.jobId)
    const snap=await api('snapshot')
    assert.equal(snap.ledger.find(e=>e.id===id).failedCodexRounds,2)
    assert.equal(snap.ledger.find(e=>e.id===other).failedCodexRounds,0)
    await finish((await send(id,'code recovered')).jobId)
    assert.equal((await api('snapshot')).ledger.find(e=>e.id===id).failedCodexRounds,2)
  })

scenario('the creation response is immediately usable while a slow quota refresh is outstanding',
  async ({api,send,blocks,calls,hold,release}) => {
    hold('usage')
    const refreshing=api('quota/refresh',{})
    await until(()=>calls().filter(c=>c.usage).length>1)
    const id=newId()
    const first=await send(id,'one','Chat',{respondAsync:true})
    assert.equal(first.entry.id,id)
    assert.equal(first.entry.detailSource.type,'event')
    assert.equal((await send(first.entry.id,'two',undefined,{respondAsync:true})).http,202)
    await until(async ()=>(await blocks(id)).filter(b=>b.type==='final_markdown').length===2)
    assert.deepEqual((await blocks(id)).filter(b=>b.type==='user_message').map(b=>b.text),['one','two'])
    release('usage')
    assert.ok((await refreshing).ledger.some(e=>e.id===id))
  })

scenario('standalone consultation, explicit project dispatch, priority and quota time reach the adapters',
  async ({home,api,calls,finish}) => {
    const consult=await api('consult/claude',{summary:'test',prompt:'test'})
    assert.equal(consult.output,'中文建议')
    assert.equal(calls().find(c=>c.consult).cwd,join(home,'Documents','Triad Studio','Consultations'))
    const spec={summary:'test',prompt:'test',priority:'high'}
    for (const cwd of ['', 'relative','~/missing']) {
      assert.equal((await api('dispatch/codex',{...spec,cwd})).http,400)
    }
    const r=await api('dispatch/codex',{...spec,cwd:home})
    assert.equal((await finish(r.jobId)).priority,'high')
    assert.equal(calls().find(c=>c.codex).priority,'high')
    assert.equal(calls().find(c=>c.codex).cwd,home)
    assert.equal((await api('snapshot')).quota.gemini.fiveHourResetsAt,'2026-12-18T07:58:00.000Z')
  })

test('high priority jumps pending standard launches, preserves FIFO and never preempts an active launch',async()=>{
  const queue=new DispatchQueue()
  const order=[]
  const gate=Promise.withResolvers()
  const first=queue.submit('normal',async()=>{ order.push(1); await gate.promise })
  const others=['normal','high','high','normal'].map((priority,i)=>queue.submit(priority,async()=>{
    order.push(i+2)
    if (i===1) throw Error('launch failed')
  }))
  assert.deepEqual(order,[1])
  gate.resolve()
  await Promise.allSettled([first,...others])
  assert.deepEqual(order,[1,3,4,2,5])
})

test('CST depends on the CLI zone, unknown sources retain the raw timestamp',()=>{
  const value='2026-12-18 15:58 CST'
  assert.equal(normalizeReset(value,'Asia/Shanghai'),'2026-12-18T07:58:00.000Z')
  assert.equal(normalizeReset(value,'America/Chicago'),'2026-12-18T21:58:00.000Z')
  assert.equal(normalizeReset(value,'UTC'),value)
  assert.equal(normalizeReset(null),null)
})
