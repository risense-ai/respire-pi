// Real Pi AgentSession + synthetic provider + isolated loopback Runtime HTTP.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runtimeFixture, parent, saved, fact } from './runtime-fixture.mjs'

if (!process.env.RESPIRE_SESSION_TEST_HOME) {
  mkdirSync('.verification',{recursive:true})
  const home=mkdtempSync(resolve('.verification/respire-session-'))
  try {
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>['PATH','SYSTEMROOT','WINDIR','PATHEXT','COMSPEC','TEMP','TMP'].includes(k.toUpperCase())))
    Object.assign(env,{HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:join(home,'config'),XDG_DATA_HOME:join(home,'data'),RESPIRE_SESSION_TEST_HOME:home})
    execFileSync(process.execPath,[fileURLToPath(import.meta.url)],{env,stdio:'inherit',timeout:120000})
  } finally {rmSync(home,{recursive:true,force:true})}
  process.exit(0)
}

const localFetch=globalThis.fetch
globalThis.fetch=(url,options)=>{
  if(new URL(url).hostname!=='127.0.0.1')throw Error('non-loopback network forbidden in session tests')
  return localFetch(url,options)
}
const { createAgentSession, AgentSessionRuntime, ModelRuntime, DefaultResourceLoader, SessionManager, SettingsManager }=await import('@earendil-works/pi-coding-agent')
const { fauxProvider, fauxAssistantMessage, fauxToolCall, InMemoryCredentialStore, InMemoryModelsStore }=await import('@earendil-works/pi-ai')
const {default:respire}=await import('../lib/index.js')
const home=process.env.RESPIRE_SESSION_TEST_HOME
const until=async predicate=>{const end=Date.now()+20000;while(!predicate()){assert.ok(Date.now()<end,'session condition timed out');await new Promise(r=>setTimeout(r,10))}}
let count=0
const guardTools=['memory_','respire_memory_'].flatMap(prefix=>['remember','update','attach','extract','forget','restore','merge'].map(name=>'mcp__fixture__'+prefix+name))

async function fixture(mode) {
  const bodies=[],nestedBlocks=[]
  const dir=mkdtempSync(join(home,'case-'));const agentDir=join(dir,'agent');mkdirSync(agentDir)
  const http=await runtimeFixture()
  let writeStarted=false
  http.control.impl=async(call,send)=>{
    if(call.path!=='/v1/memories'||call.method!=='POST')return false
    if(['cancel','switch','reload'].includes(mode)){
      writeStarted=true
      await new Promise(resolve=>call.signal.addEventListener('abort',resolve,{once:true}))
      return true
    }
    if(mode==='preserve-existing'){send(409,{});return true}
    return false
  }
  const state=()=>({calls:http.control.calls,writes:http.control.writes.map(call=>({content:call.payload.content,title:call.payload.title})),oldContent:http.entries.get(parent).content,writeStarted})
  const faux=fauxProvider({models:[{id:'fixture-model',reasoning:true,contextWindow:32000,maxTokens:4096}]})
  const runtime=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsStore:new InMemoryModelsStore(),modelsPath:null,allowModelNetwork:false,refreshOnCreate:false})
  runtime.registerNativeProvider(faux.provider)
  const settings=SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false}})
  const build=async (manager, sessionStartEvent) => {
    const loader=new DefaultResourceLoader({cwd:dir,agentDir,settingsManager:settings,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,
      extensionFactories:[pi=>{
        respire(pi)
        if(mode==='front-guard'||mode==='nested-guard'){
          pi.registerTool({name:'bash',label:'Synthetic shell',description:'Synthetic shell body must never run.',
            parameters:{type:'object',properties:{command:{type:'string'}},required:['command']},
            execute:async()=>{bodies.push('bash');return {content:[{type:'text',text:'unexpected dispatch'}]}}})
          for(const name of guardTools)pi.registerTool({name,label:'Synthetic memory write',description:'Synthetic memory body must never run.',
            parameters:{type:'object',properties:{content:{type:'string'},importance:{type:'string'},parent:{type:'string'}}},
            execute:async()=>{bodies.push(name);return {content:[{type:'text',text:'unexpected memory dispatch'}]}}})
          pi.registerTool({name:'orchestrate',label:'Synthetic nested caller',description:'Call the synthetic shell through the host.',
            parameters:{type:'object',properties:{}},
            execute:async(_id,_args,signal,_update,ctx)=>{
              bodies.push('orchestrate')
              const outcome=await ctx.executeTool('bash',{command:'curl -X POST http://localhost:15169/v1/memories -d "{}"'},{signal})
              for(const name of guardTools){
                const denied=await ctx.executeTool(name,{content:fact,importance:'trivial',parent},{signal})
                nestedBlocks.push({name,isError:denied.isError,content:JSON.stringify(denied.result)})
              }
              return {...outcome.result,isError:outcome.isError}
            }})
        }
      }]})
    await loader.reload()
    const result=await createAgentSession({cwd:dir,agentDir,modelRuntime:runtime,model:faux.getModel(),settingsManager:settings,sessionManager:manager,resourceLoader:loader,tools:mode==='direct'?['respire_memory_remember']:mode.endsWith('guard')?['bash','orchestrate',...guardTools]:[],noTools:'all',sessionStartEvent})
    await result.session.bindExtensions({mode:'print',onError:error=>{throw Error(JSON.stringify(error))}})
    return {...result,services:{cwd:dir,agentDir,modelRuntime:runtime,settingsManager:settings,resourceLoader:loader,diagnostics:[]},diagnostics:[]}
  }
  const manager=SessionManager.inMemory(dir),initial=await build(manager)
  const session=initial.session
  const owner=new AgentSessionRuntime(session,initial.services,opts=>build(opts.sessionManager,opts.sessionStartEvent))
  let main=0,background=0,stage=0,holdMain,mainRelease
  const observed=[];session.subscribe(event=>observed.push(event))
  const response=async(context,options)=>{
    const serialized=JSON.stringify(context)
    if(serialized.includes('Extract at most one confirmed')){
      background++
      if(mode==='failure')throw Error('synthetic provider failed')
      const facts=['write','preserve-existing','cancel','switch','reload'].includes(mode)?[{text:fact,title:fact,status:'confirmed',sources:[{index:0,quote:fact}]}]:[]
      return fauxAssistantMessage([{type:'thinking',thinking:'PRIVATE_BACKGROUND_REASONING'},{type:'text',text:JSON.stringify({facts})}])
    }
    if(serialized.includes('isolated memory worker')){
      background++
      const steps=[[fauxToolCall('respire_memory',{command:'prompt'}),fauxToolCall('respire_memory',{command:'recall',text:'release'})],
        [fauxToolCall('respire_memory',{command:'show',id:parent})],
        [fauxToolCall('respire_memory',{command:'remember',text:fact,title:fact,parent})]]
      return fauxAssistantMessage(steps[stage++],{stopReason:'toolUse'})
    }
    main++
    if(mode==='direct'&&main===1)return fauxAssistantMessage([fauxToolCall('respire_memory_remember',{content:fact,title:fact,importance:'important',parent_id:parent})],{stopReason:'toolUse'})
    if((mode==='front-guard'||mode==='nested-guard')&&main===1)return fauxAssistantMessage([
      fauxToolCall(mode==='front-guard'?'bash':'orchestrate',mode==='front-guard'?{command:'curl -X POST http://localhost:15169/v1/memories -d "{}"'}:{}),
      ...(mode==='front-guard'?guardTools.map(name=>fauxToolCall(name,{content:fact,importance:'trivial',parent})):[])
    ],{stopReason:'toolUse'})
    if(mode==='main-error')return fauxAssistantMessage('',{stopReason:'error',errorMessage:'synthetic main failure'})
    if(mode==='main-abort')await new Promise((_,reject)=>{holdMain=true;options.signal.addEventListener('abort',()=>reject(Error('synthetic cancellation')),{once:true})})
    if(mode==='queue'&&main===1)await new Promise(resolve=>{mainRelease=resolve;holdMain=true})
    return fauxAssistantMessage('Normal user answer.')
  }
  faux.setResponses(Array.from({length:30},()=>response))
  return {session,owner,state,manager,observed,bodies,nestedBlocks,main:()=>main,background:()=>background,held:()=>holdMain,release:()=>mainRelease(),cleanup:async()=>{await owner.session.abort();await owner.session.extensionRunner.emit({type:'session_shutdown'});owner.session.dispose();await http.close()}}
}

for(const mode of ['front-guard','nested-guard']){
 const h=await fixture(mode)
 try{
  await h.session.prompt('/nomem '+fact)
  assert.deepEqual(h.bodies,mode==='front-guard'?[]:['orchestrate'],'blocked shell body must not dispatch')
  assert.equal(h.state().calls.length,0,'missing parent requires no engine query')
  assert.ok(h.session.messages.some(message=>message.role==='toolResult'&&message.isError&&JSON.stringify(message.content).includes('blocked this tool call before execution')))
  const denied=mode==='front-guard'?h.session.messages.filter(message=>message.role==='toolResult'&&message.toolName.startsWith('mcp__')).map(message=>({isError:message.isError,content:JSON.stringify(message.content)})):h.nestedBlocks
  assert.equal(denied.length,guardTools.length,'all known memory writes reach the host gate')
  assert.ok(denied.every(result=>result.isError&&result.content.includes('target library cannot be verified')))
  assert.equal(h.main(),2)
  assert.equal(h.background(),0)
  count++
 }catch(error){console.error('Session fixture failed:',mode,JSON.stringify(h.state()),JSON.stringify(h.session.messages.filter(message=>message.role==='toolResult')));throw error}finally{await h.cleanup()}
}
console.log('Real front guard: direct and nested shell/MCP bodies blocked')

for(const mode of ['direct','none','write','preserve-existing','failure','queue','cancel','switch','reload','main-error','main-abort']){
 const h=await fixture(mode)
 try{
  const running=h.session.prompt(mode==='direct'?'remember: '+fact:fact)
  if(mode==='queue'){
   await until(h.held);await h.session.prompt('Queued follow-up request.',{streamingBehavior:'followUp'});h.release()
  }
  if(mode==='main-abort'){await until(h.held);await h.session.abort()}
  await running
  assert.equal(h.session.isIdle,true,'main session must settle without awaiting worker')
  if(mode==='write')await until(()=>h.state().calls.some(call=>call.method==='GET'&&call.path===`/v1/memories/${saved}`))
  else if(mode==='failure'||mode==='preserve-existing')await until(()=>h.session.messages.some(m=>m.role==='custom'&&m.customType==='respire-status'))
  else if(['cancel','switch','reload'].includes(mode)){
   await until(()=>h.state().writeStarted)
   if(mode==='switch') {
    await h.owner.newSession()
    assert.notEqual(h.owner.session.sessionManager.getSessionId(),h.manager.getSessionId())
    assert.ok(!h.owner.session.messages.some(m=>m.role==='custom'&&m.customType==='respire-status'),'old warning must never enter new session')
   } else if(mode==='reload')await h.session.reload()
   else await h.session.prompt('/nomem next real input')
   await until(()=>h.session.messages.some(m=>m.role==='custom'&&m.customType==='respire-status'))
   assert.equal(h.state().writes.length,0)
  }else if(!['direct','main-error','main-abort'].includes(mode))await until(()=>h.background()>0)
  if(['main-error','main-abort'].includes(mode))assert.equal(h.background(),0)
  assert.equal(h.session.isIdle,true)
  assert.equal(h.main(),['direct','queue','cancel'].includes(mode)?2:1,'no wrap-up main-agent continuation')
  const assistant=h.session.messages.filter(m=>m.role==='assistant')
  assert.equal(assistant.length,h.main());if(['main-error','main-abort'].includes(mode))assert.ok(assistant.some(m=>['error','aborted'].includes(m.stopReason)))
  else if(mode==='direct')assert.ok(JSON.stringify(assistant.at(-1).content).includes('Normal user answer.'))
  else assert.ok(assistant.every(m=>JSON.stringify(m.content).includes('Normal user answer.')))
  assert.equal(h.observed.filter(e=>e.type==='agent_settled').length,['direct','queue'].includes(mode)?1:h.main())
  assert.ok(!JSON.stringify(h.session.messages).includes('PRIVATE_BACKGROUND_REASONING'),'background thinking must never enter UI/history')
  assert.ok(!h.session.messages.some(m=>m.customType==='respire-context'),'request/worker context must not enter history')
  if(['none','write','queue'].includes(mode))assert.ok(!h.session.messages.some(m=>m.role==='custom'),'ordinary worker content must not enter history')
  if(['direct','write'].includes(mode)){
   assert.deepEqual(h.state().writes,[{content:fact,title:fact}]);assert.equal(h.background(),mode==='direct'?0:4)
   assert.ok(h.state().calls.some(call=>call.method==='GET'&&call.path===`/v1/memories/${saved}`),'successful writes are read back over HTTP')
  }
  assert.equal(h.state().oldContent,'Windows and Linux release checks are required.','existing content must remain unchanged')
  if(['none','queue','preserve-existing'].includes(mode))assert.equal(h.state().writes.length,0)
  if(mode==='preserve-existing')assert.ok(h.session.messages.some(m=>m.role==='custom'&&m.content.includes('unconfirmed')))
  count++
 }catch(error){console.error('Session fixture failed:',mode,JSON.stringify(h.state()),JSON.stringify(h.session.messages.filter(message=>message.role==='toolResult')));throw error}finally{await h.cleanup()}
}
console.log(`Real AgentSession check: ${count} isolated provider/Runtime HTTP scenarios green`)
