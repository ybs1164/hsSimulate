import { locateSourceError, SourceError, sourceLocation } from './sourceParser.js'
import { checkProgram } from './hsCheck.js'
import { lowerProgram } from './hsLower.js'
import { builtinSchemes } from './builtinSchemes.js'
import { tcon } from './typeSystem.js'
import { inferGraph } from './inferGraph.js'
import { listDynamicInstances } from './prelude.js'
import { derivedInstances } from './typeDecls.js'
import { classEnvironment, declareClasses } from './classDecls.js'
import { createTypedEvaluator } from './typedEvaluator.js'
import { createExecutionTrace } from './executionTrace.js'
import { withDynamicClasses, withDynamicInstances } from './prelude.js'
import { serializeSourceValue } from './sourceValue.js'
import { createSourceTrace } from './sourceTrace.js'
import { validateSourceFiles } from './sourceFiles.js'
import { createSourceGame } from './sourceGame.js'

// Recursion depth is not limited: thunks nested `stackSwitch` deep continue on
// a fresh JS stack (evaluator.js). `depth`/`demandDepth` bound one such stack
// segment only; the work budgets and the time limit end runaway recursion.
export const SOURCE_LIMITS=Object.freeze({stackSwitch:150,depth:1000,demandDepth:1000,calls:200000,nodes:200000,listSteps:200000,milliseconds:1500,events:200000,output:100000,actions:20000})
export function sourceIntegerDivision(a,b,remainder) {
  const x=BigInt(a),y=BigInt(b);let q=x/y
  if(x%y!==0n&&(x<0n)!==(y<0n))q--
  return Number(remainder?x-y*q:q)
}
export const PASTED_SOURCE_ID = 'paste'
export function compileSource(source,version=1){
  return compileSourceFiles([{ id: PASTED_SOURCE_ID, name: '', source }],version)
}
export function compileSourceFiles(files,version=1){
  if (files.length !== 1 || files[0].id !== PASTED_SOURCE_ID) validateSourceFiles(files)
  return compileProgram(files, version)
}

// Native VS Code documents come from the Haskell parser. This path never parses
// the user source again: the existing checker and graph lowerer consume its AST.
export function compileExternalSource(snapshots, version = 1) {
  const files = snapshots.map(({ uri, name, source, documentVersion }) => ({ id: uri, uri, name, source, documentVersion }))
  validateSourceFiles(files)
  if (!files.length) throw new Error('분석할 VS Code 문서가 없습니다.')
  const asts = new Map(files.map((file, index) => [file.id, externalAst(file, snapshots[index].parsed)]))
  return compileProgram(files, version, asts)
}

function externalAst(file, parsed) {
  const fail = (message, stage = 'syntax', span = { start: 0, end: 0 }) => { throw fileError(stage, message, file, span) }
  const validSpan = span => Number.isInteger(span?.start) && Number.isInteger(span?.end) &&
    span.start >= 0 && span.start <= span.end && span.end <= file.source.length
  if (parsed?.version !== 1 || parsed.uri !== file.uri) fail('Haskell 파서 결과가 현재 파일과 일치하지 않습니다.')
  if (parsed.error) {
    const { stage, message, span } = parsed.error
    fail(message, stage, validSpan(span) ? span : undefined)
  }
  const ast = structuredClone(parsed.ast)
  if (!Array.isArray(ast?.imports) || !Array.isArray(ast?.decls)) fail('Haskell 파서 JSON 형식이 올바르지 않습니다.')
  const pending = [ast]
  while (pending.length) {
    const item = pending.pop()
    for (const [key, value] of Object.entries(item)) {
      if ((key === 'span' || key.endsWith('Span')) && value != null && !validSpan(value)) fail('Haskell 파서가 파일 범위를 벗어난 위치를 반환했습니다.')
      if (value && typeof value === 'object') pending.push(value)
    }
    if (item.type === 'int' && typeof item.value === 'string') {
      if (!/^-?\d+$/.test(item.value)) fail('Haskell 파서가 유효하지 않은 정수를 반환했습니다.')
      item.value = BigInt(item.value)
    }
  }
  return ast
}

function compileProgram(files, version, asts) {
  const program=checkProgram(files, asts)
  let lowered
  try { lowered=lowerProgram(program,version,builtinArity) }
  catch(error) {
    if(error.span){const file=program.files.find(f=>f.id===error.span.fileId);throw fileError(error.stage||'support',error.message,file,error.span)}
    throw error
  }
  const {nodes,functionBodies,locations,functions,sourceBinders}=lowered
  // Classes and instances name their methods' implementations by function node id.
  const node=key=>key&&`code:${version}:${key}`
  const classes=Object.fromEntries(Object.entries(program.engineClasses).map(([name,c])=>[name,{...c,methods:c.methods.map(m=>({...m,default:node(m.default)})),
    instances:c.instances.map(i=>({...i,methods:Object.fromEntries(Object.entries(i.methods).map(([m,k])=>[m,node(k)]))}))}]))
  const instances=Object.fromEntries(Object.entries(program.engineInstances).map(([cls,list])=>[cls,list.map(i=>({...i,methods:Object.fromEntries(Object.entries(i.methods).map(([m,k])=>[m,node(k)]))}))]))
  const document={source:files[0].source,files:program.files.map(file=>({...file,moduleName:program.modules.find(m=>m.file.id===file.id)?.name||'Main'})),version,nodes,functionBodies,locations,functions,sourceBinders,
    types:program.types,classes,instances,enumTypes:program.enumTypes}
  // The graphs go through the app's own type pass too (it picks the class dictionaries).
  sourceEnvironment(document,()=>{
    const probes=Object.fromEntries(Object.keys(functionBodies).filter(id=>nodes[id]?.custom||nodes[id]?.sourceMatch).map(id=>[`probe:${id}`,{id:`probe:${id}`,type:'function',sourceFunctionId:id,params:[],mounted:[]}]))
    const resolved=declareClasses(document.classes,document.types,[],document.instances)
    const env=classEnvironment(resolved)
    withDynamicClasses(env.classes,()=>withDynamicInstances([...listDynamicInstances(),...derivedInstances(document.types),...env.instances],()=>{
      const pass=inferGraph({...nodes},functionBodies,probes)
      const broken=Object.entries(pass.brokenFunctions)[0]
      if(broken||pass.brokenEdges.length){
        const [fnId,problems]=broken||[]
        const at=locations[problems?.[0]?.nodeId]||locations[fnId]||Object.values(locations)[0]
        const file=document.files.find(f=>f.id===at?.fileId)
        throw fileError('graph-types',`생성된 그래프의 타입 검사에 실패했습니다${problems?.[0]?.message?`: ${problems[0].message}`:''}. (분석기 내부 불일치)`,file,at)
      }
    }))
  })
  return document
}
/** How many arguments builtin `id` takes (its type's arrows; a class method's parameters). */
function builtinArity(id){
  if(id==='listOf')return 0
  const sch=builtinSchemes[id]
  if(!sch)throw new Error(`builtin ${id} has no type`)
  let n=0,t=sch.type
  while(t.kind==='fun'){n++;t=t.to}
  return n
}
/** Run `fn` with only the document's own classes and instances in scope (not the manual project's). */
export function sourceEnvironment(document,fn){
  const enumInstances=(document.enumTypes||[]).flatMap(name=>['Enum','Bounded'].map(cls=>({cls,head:tcon(name),context:[],key:`${cls}@${name}`,how:'prim'})))
  return withDynamicClasses([],()=>withDynamicInstances(enumInstances,fn))
}

const fileError=(stage,message,file,range)=>locateSourceError(new SourceError(stage,message,file?.source || '',range),file)

/**
 * Run top-level value `functionId` of a compiled document. An `IO` value is
 * performed (its standard output collected); when it asks for a line of
 * input the result is `{ waiting: 'getLine', output, resume(line) }` and
 * `resume` goes on from there (another such result, or the final one).
 * `options.input`: lines to answer getLine with, in order, before waiting.
 */
export function evaluateSource(document, functionId, limits = SOURCE_LIMITS, options = {}) {
  const errorAt=(stage,message,range)=>fileError(stage,message,document.files.find(file=>file.id===range?.fileId),range)
  const fn = document.functions.find(f => f.id === functionId)
  if (!fn || fn.arity) throw errorAt('evaluation', '인자가 없는 최상위 값을 선택하세요. 함수 직접 테스트는 후속 기능입니다.', document.locations[functionId])
  const graph = document.functionBodies[functionId], trace = createExecutionTrace(graph), events = []
  const history = createSourceTrace(limits.debugSteps)
  const queued = [...(options.input || [])]
  function recordStep(event) {
    const { functionId, nodeId, equationId, site } = event
    const id = equationId || (event.kind === 'node' ? nodeId : functionId)
    const span = document.locations[id === 'output' ? `${functionId}:output` : id]
    const siteSpan = document.locations[site?.nodeId]
    history.record({ ...event, span, ...(site && { site: siteSpan ? { ...site, span: siteSpan } : null }) })
  }
  let exceededTrace=false
  const ev = createTypedEvaluator({ ...document, types: document.types || {}, classes: document.classes || {}, instances: document.instances || {}, executionLimits:limits, integerDivision:sourceIntegerDivision, sourceEvaluation:true, serializeResult:serializeSourceValue,
    onSourceCall:recordStep,
  })
  // main :: IO (): performed by the IO runtime (ioRuntime.js); its standard output is the result.
  const io = /^IO\b/.test(fn.signature)
  let output = ''
  function onEffect({ text }) {
    output += text
    if (output.length > limits.output) throw errorAt('limit', `표준 출력이 ${limits.output.toLocaleString()}자를 넘었습니다.`, document.locations[functionId])
  }
  const onNode = ({ value, ...event }) => {
    const {graph, frame, ...step}=event
    recordStep({kind:'node', ...step, value})
    if(events.length>=limits.events){exceededTrace=true;return}
    events.push(event);trace.record(event)
  }
  let totalActions = 0
  function settle(run) {
    try {
      const performed = sourceEnvironment(document, run)
      if (exceededTrace) throw errorAt('limit','실행 기록 제한을 초과했습니다. 결과로 처리하지 않습니다.',document.locations[functionId])
      if (!io) { history.record({kind:'finish', functionId}); return { value: performed, events: trace.events, allEvents: events, debug:history.finish() } }
      totalActions += performed.actions || 0
      if (performed.status === 'waiting') {
        // play: the game runs from here on (sourceGame.js); main's run so far is the trace.
        if (performed.effect === 'play') {
          history.record({kind:'finish', functionId})
          const game = createSourceGame(ev, performed.program, document, run => sourceEnvironment(document, run))
          return { value: { kind: 'source-io', output, actions: totalActions }, output, game, events: trace.events, allEvents: events, debug: history.finish() }
        }
        const resume = (line) => settle(() => performed.resume(String(line ?? ''), { onNode, onEffect, maxActions: limits.actions }))
        if (queued.length) { const line = queued.shift(); output += `${line}\n`; return resume(line) }
        return { waiting: 'getLine', output, resume: (line) => { output += `${line}\n`; return resume(line) }, events: trace.events, allEvents: events, debug: history.snapshot?.() }
      }
      history.record({kind:'finish', functionId})
      return { value: { kind: 'source-io', output, actions: totalActions }, output, events: trace.events, allEvents: events, debug:history.finish() }
    } catch (error) {
      return failure(error)
    }
  }
  function failure(error) {
    const origin=events.find(e=>e.phase==='error'&&e.origin)
    if(!(error instanceof SourceError)) {
      const owner=origin?.functionId || functionId
      const range=document.locations[origin?.nodeId==='output'?`${owner}:output`:origin?.nodeId] || document.locations[functionId]
      error=errorAt('evaluation',error.message,range)
    }
    const originOwner=origin?.functionId
    const caller=events.find(e=>e.phase==='error'&&!e.origin&&document.locations[e.nodeId]?.targetDefinition===originOwner)
    if(caller){
      error.callSpan=document.locations[caller.nodeId]
      const file=document.files.find(file=>file.id===error.callSpan.fileId)
      if(file){
        const at=sourceLocation(file.source,error.callSpan.start)
        error.message+=` (호출: ${file.name ? file.name + ' · ' : ''}${at.line}행 ${at.column}열)`
      }
    }
    trace.fail(graph.output.source, error)
    history.record({kind:'finish', functionId:origin?.functionId || functionId,
      callId:origin?.callId, nodeId:origin?.nodeId, span:error.span})
    return { error, output: io ? output : undefined, events: trace.events, allEvents: events, debug:history.finish() }
  }
  // A one-node top-level graph: the type pass then types each function from its own definition first.
  const entry = { [functionId]: { id: functionId, type: 'function', sourceFunctionId: functionId, label: fn.name, params: [], mounted: [] } }
  return settle(() => io ? ev.runIO(entry, functionId, { onNode, onEffect, maxActions: limits.actions }) : ev.run(entry, functionId, { onNode }))
}
