'use strict';
const {createRelay}=require('./relay.cjs');
const {dockline}=require('./engine.cjs');
const {TextDecoder}=require('util');
const {performance}=require('perf_hooks');
const {explain}=require('./intent.cjs');
const speak=token=>({type:'text',token,last:true,interruptible:true});
const clean=s=>s.trim().toLowerCase().replace(/[.!?]+$/,'').replace(/\s+/g,' ').trim();
const digits='zero one two three four five six seven eight nine'.split(' ');
const spoken=n=>[...String(n)].map(c=>digits[Number(c)]).join(' ');
const sequence=s=>s.split(' ').map(word=>/^\d+$/.test(word)?word:digits.includes(word)?String(digits.indexOf(word)):'?').join('');
function countOf(text){
  const probe=dockline();
  probe.handle({type:'prompt',voicePrompt:text,last:true});
  return probe.snapshot().count;
}
// One in-memory owner per demonstration delivery. The transport binds
// the call to its owner. No network or persistence in this module.
function createDelivery(clock=()=>performance.now()){
  let created=0,latest=0,live=null,number=0,accepted=null,changes=0;
  const summary=()=>({accepted,changes});
  function open(){
    const generation=++created,base=createRelay();
    let ended=false,ticket=null,deadline=0;
    const answer=(reason,reply=null)=>({reason,reply,local:{...summary(),ticket,
      pending:ticket!==null,phase:ended?'closed':base.summary().phase,
      count:base.summary().count,revision:base.summary().revision}});
    function stop(){ticket=null;deadline=0;base.ingest({type:'interrupt'});}
    function close(){
      if(!ended){ended=true;ticket=null;base.close();}
      if(live===close)live=null;
      return answer('closed');
    }
    function expire(){
      if(ticket!==null&&clock()>=deadline){stop();return true;}
      return false;
    }
    function poll(){
      if(ended)return answer('closed');
      return expire()?answer('expired',speak('That check expired. Please repeat the count.')):answer('idle');
    }
    function ingest(raw){
      if(ended)return answer('closed');
      let m=raw;
      try{
        if(m instanceof Uint8Array){
          if(m.byteLength>65536)throw Error();
          m=new TextDecoder('utf-8',{fatal:true}).decode(m);
        }
        if(typeof m==='string'){
          if(Buffer.byteLength(m)>65536)throw Error();
          m=JSON.parse(m);
        }
      }catch{stop();return answer('invalid-frame');}
      if(base.summary().phase==='new'){
        const init=base.ingest(m);
        if(init.local.phase!=='active')return answer(init.reason);
        if(generation<latest)return close();
        latest=generation;
        if(live)live();
        live=close;
        return accepted!==null?answer('already-recorded',speak('This delivery is already confirmed locally.')):answer(init.reason,init.reply);
      }
      const elapsed=expire();
      const isPrompt=m&&m.type==='prompt'&&typeof m.voicePrompt==='string'&&m.voicePrompt.length<=160;
      const v=isPrompt?clean(m.voicePrompt).replace(/[,;:]\s*(?=check\b)/g,' '):'';
      if(isPrompt&&m.last===false&&ticket!==null&&
        !(v&&('confirm'.startsWith(v)||/^confirm\b/.test(v))))stop();
      // Speech recognition can add punctuation or render "number two" as "#2".
      // Both the count and the actual check digits are still required.
      const match=isPrompt&&m.last===true&&v.match(/^confirm[,:]? (.+?) check[,:]? (?:number |#\s*)?(.+)$/);
      const flag=isPrompt&&m.last===true&&/^confirm\b/.test(v);
      const validShape=isPrompt&&m.last===true&&
        (m.turnState===undefined||m.turnState==='end')&&
        (m.lang===undefined||(typeof m.lang==='string'&&/^en(?:-[a-z0-9]{1,8})*$/i.test(m.lang)));
      if(accepted!==null) {
        const tip=validShape && !flag && explain(v,{accepted});
        return answer('already-recorded',tip?speak(tip):null);
      }
      if(validShape&&flag){
        if(ticket===null)return answer(elapsed?'expired':'no-active-check',speak('Please repeat the count first.'));
        if(!match||sequence(match[2])!==String(ticket))
          return answer('check-required',speak('That did not match. Say repeat to hear the current count and a new check number.'));
        m={...m,voicePrompt:'confirm '+match[1]};
      }else if(validShape&&ticket!==null&&countOf(v)===base.summary().count){
        return answer('duplicate-count');
      }
      const r=base.ingest(m);
      if(r.local.phase==='closed')return close();
      if(!r.local.pending)ticket=null;
      if(validShape&&r.reason==='clarify'&&!flag){
        const tip=explain(v,{count:r.local.count,accepted});
        if(tip)return answer('question',speak(tip));
      }
      if(r.reason==='read-back'){
        ticket=++number;deadline=clock()+30000;
        const prefix=r.reply.token.split(' To confirm,')[0].replace('For delivery D K zero four two, ','');
        return answer('read-back',speak(prefix+' Say confirm, '+r.local.count+', check '+spoken(ticket)+'.'));
      }
      if(r.reason==='confirmed-locally'){
        accepted=r.local.confirmed;changes++;
        return answer('confirmed-locally',r.reply);
      }
      if(r.reason==='explicit-count-required')return answer('check-required',
        speak('Please say confirm, the count and the check number. Say repeat for a new check.'));
      return answer(r.reason,r.reply);
    }
    return {ingest,close,poll};
  }
  return {open,summary};
}
module.exports={createDelivery};

