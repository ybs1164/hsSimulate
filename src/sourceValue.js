// A bounded display request, not serialization of every lazy field or closure.
export const SOURCE_PREVIEW_LIMIT=100
export function serializeSourceValue(value,{force}) {
  let remaining=300
  function visit(v,depth=0){
    if(remaining--<=0||depth>=8)return {kind:'source-omitted'}
    v=force(v)
    if(v?.kind==='closure')return {kind:'source-function',name:v.callee}
    if(v?.kind!=='data')return v
    if(v.type!=='List'){
      // A tuple or a constructor with its fields (Haskell's show, without field names).
      const args=v.args.map(a=>visit(a,depth+1))
      return /^\(,+\)$/.test(v.type)?{kind:'source-tuple',items:args}:{kind:'source-data',ctor:v.ctor,args}
    }
    const items=[];let rest=v
    for(let i=0;i<SOURCE_PREVIEW_LIMIT;i++){
      if(rest.ctorIndex===0)return {kind:'source-list',items,truncated:false}
      if(remaining<=0)return {kind:'source-list',items,truncated:true}
      items.push(visit(rest.args[0],depth+1))
      // Do not demand the next cell merely to decide if an ellipsis is needed.
      if(i===SOURCE_PREVIEW_LIMIT-1||remaining<=0)return {kind:'source-list',items,truncated:true}
      rest=force(rest.args[1])
    }
  }
  return visit(value)
}
const escapeChar=(c,quote)=>c===quote||c==='\\'?'\\'+c:c==='\n'?'\\n':c==='\t'?'\\t':c
export function formatSourceValue(value,nested=false){
  if(value?.kind==='source-io')return `IO 실행 완료 · 출력 ${value.output.split('\n').filter(Boolean).length}줄`
  if(value?.kind==='source-list'){
    if(value.items.length&&value.items.every(x=>typeof x==='string'))return `"${value.items.map(c=>escapeChar(c,'"')).join('')}${value.truncated?'…':''}"`
    return `[${value.items.map(x=>formatSourceValue(x)).join(',')}${value.truncated?(value.items.length?',…':'…'):''}]`
  }
  if(value?.kind==='source-tuple')return `(${value.items.map(x=>formatSourceValue(x)).join(',')})`
  if(value?.kind==='source-data'){
    if(!value.args.length)return value.ctor
    const text=`${value.ctor} ${value.args.map(x=>formatSourceValue(x,true)).join(' ')}`
    return nested?`(${text})`:text
  }
  if(value?.kind==='source-function')return '함수 값 (캡처한 인자는 강제하지 않음)'
  if(value?.kind==='source-omitted')return '…'
  if(typeof value==='string')return `'${escapeChar(value,"'")}'`
  if(typeof value==='boolean')return value?'True':'False'
  const text=String(value)
  return nested&&text.startsWith('-')?`(${text})`:text
}
export function sourceValueTruncated(value){
  if(value?.kind==='source-omitted')return true
  if(value?.kind==='source-list')return value.truncated||value.items.some(sourceValueTruncated)
  if(value?.kind==='source-tuple')return value.items.some(sourceValueTruncated)
  if(value?.kind==='source-data')return value.args.some(sourceValueTruncated)
  return false
}
