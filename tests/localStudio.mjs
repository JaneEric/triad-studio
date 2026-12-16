// The real server and bundled adapters run against a disposable home and two
// local scripts. Files named "hold-..." let a test release an exact async step.
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'

export async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(40)
  }
  throw new Error('Timed out waiting for ' + check)
}

export async function localStudio() {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'triad regression ')))
  const data = join(home, '.triad-studio')
  const stub = (name, code) => {
    const file = join(home, name + '.mjs')
    fs.writeFileSync(file, '#!/usr/bin/env node\n' + String.raw`
      import fs from 'node:fs'
      import { setTimeout as delay } from 'node:timers/promises'
      const args = process.argv.slice(2)
      const home = process.env.HOME
      const record = row => fs.appendFileSync(home+'/calls',JSON.stringify(row)+'\n')
      async function gate(name) {
        for(let i=0;i<800 && fs.existsSync(home+'/hold-'+name);i++) await delay(25)
      }
      async function split(text) {
        const bytes = Buffer.from(text)
        const cut = bytes.indexOf(Buffer.from('中'))+1
        process.stdout.write(bytes.subarray(0,cut))
        await delay(40)
        process.stdout.write(bytes.subarray(cut))
      }
    ` + code, { mode: 0o700 })
    return file
  }
  const agy = stub('agy', String.raw`
    if (args[0] === 'usage') {
      record({usage:true})
      await gate('usage')
      console.log('Gemini Models    Five Hour Limit Remaining  55%   2026-12-18 15:58 CST')
    } else if (args[0] === 'models') {
      console.log('gemini-4-neon-high    Gemini 4 Neon (High)\ngemini-4-carbon-low    Gemini 4 Carbon (Low)\nclaude-opus-5-5-medium    Claude Opus (Medium)')
    } else if (args.includes('-p')) {
      const p = args.at(-1)
      const model = args[args.indexOf('--model')+1]
      if (p.startsWith('请为下面')) console.log('示例标题')
      else if (model.startsWith('claude')) {
        record({consult:p,cwd:process.cwd()})
        await gate('consult')
        await split('中文建议')
      } else if (p.startsWith('你是 Triad Studio 中负责验收')) {
        record({review:p.split('# 执行报告').at(-1)})
        console.log(JSON.stringify({route:'direct',reply:'verified'}))
      } else {
        const msg = p.split('# 用户的最新消息\n').at(-1)
        record({model,msg})
        if (msg === 'slow') await gate('route')
        const route = msg.startsWith('review') ? 'review_then_code' : msg.startsWith('ask') ? 'claude'
          : /^(hold|slow|fail|code)/.test(msg) ? 'codex' : 'direct'
        await split(JSON.stringify({route,reply:'中文回复',codexPrompt:msg,claudePrompt:msg,codexSummary:'Test job'}))
      }
    }
  `)
  const codex = stub('codex', String.raw`
    if (args.includes('--version')) process.exit(0)
    const msg = args.at(-1)==='-' ? fs.readFileSync(0,'utf8') : args.at(-1)
    const resume = args.includes('resume')
    const session = resume ? args.at(-2) : crypto.randomUUID()
    record({codex:msg,session,resume,cwd:process.cwd(),args,priority:process.env.TRIAD_STUDIO_PRIORITY})
    if (msg==='failstart') { console.error('login expired'); process.exit(1) }
    console.log('session id: '+session+'\nuser\n'+msg+'\ncodex\ninspect '+msg.split('\n')[0]+'\nexec\n/bin/zsh -lc "echo '+msg.split('\n')[0]+'" in . succeeded in 3ms:\nok')
    if (msg==='hold') await gate('job')
    if (msg.startsWith('fail')) process.exit(1)
    if (msg.startsWith('review empty')) process.exit(0)
    const answer = 'DONE '+msg.split('\n')[0]
    fs.writeFileSync(args[args.indexOf('-o')+1],answer)
    console.log('codex\n'+answer+'\ntokens used\n1')
  `)
  const socket = createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  const child = spawn(process.execPath,['dist-server/index.js'],{
    env:{HOME:home,PATH:process.env.PATH,PORT:String(port),TZ:'Asia/Shanghai',AGY_BIN:agy,CODEX_BIN:codex},
    stdio:['ignore','pipe','inherit']
  })
  const base = 'http://127.0.0.1:'+port+'/api/'
  const api = async (path,body,method=body?'POST':'GET') => {
    const r = await fetch(base+path,{method,headers:{'Content-Type':'application/json'},
      body:body && JSON.stringify(body),signal:AbortSignal.timeout(12000)})
    return {...await r.json(),http:r.status}
  }
  const calls = () => fs.existsSync(join(home,'calls'))
    ? fs.readFileSync(join(home,'calls'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  const job = id => JSON.parse(fs.readFileSync(join(data,'jobs',id,'meta.json'),'utf8'))
  const finish = async id => {
    await until(()=>!['starting','running'].includes(job(id).status))
    return job(id)
  }
  const hold = name => fs.writeFileSync(join(home,'hold-'+name),'')
  const release = name => fs.rmSync(join(home,'hold-'+name),{force:true})
  const send = (taskId,text,projectName,extra={}) => api('intervene',{
    taskId,text,projectName,newChat:!!projectName,taskType:'event',...extra
  })
  const blocks = async id => (await api('stream/event/'+id)).blocks
  const close = async () => {
    for (const gate of ['job','route','consult','usage']) release(gate)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await once(child,'exit')
    }
    // A quota helper can finish writing its cache just after the server exits.
    fs.rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:100})
  }
  try {
    await once(child.stdout,'data',{signal:AbortSignal.timeout(6000)})
    await api('snapshot')
  } catch (e) { await close(); throw e }
  return { home, data, base, api, calls, send, job, finish, hold, release, blocks, close }
}

export function seedHistory(data, cwd, count) {
  for (let i=0; i<count; i++) {
    const id='chat-'+randomUUID()
    const ts = new Date(Date.now()+i).toISOString()
    const summary = 'history-'+i
    const chat = {id,cwd,summary,timestamp:ts,updated:ts,status:'completed',model:'gemini-4-neon'}
    const turn = {id:randomUUID(),text:summary,ts,status:'completed',target:'gemini',geminiReply:'reply '+i}
    fs.writeFileSync(join(data,'chats',id+'.json'),JSON.stringify(chat))
    fs.writeFileSync(join(data,'interventions',id+'.jsonl'),JSON.stringify(turn)+'\n')
  }
}
