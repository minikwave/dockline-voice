'use strict';
const {dockline}=require('./engine.cjs');
const {TextDecoder}=require('util');
const invalidUtf8 = new TextDecoder('utf-8', {fatal:true});
const say=token=>({type:'text',token,last:true,interruptible:true});
const yes=/^(?:yes|correct|that is correct|that's correct|confirm)$/;
const clean=s=>s.trim().toLowerCase().replace(/[.!?]+$/,'').replace(/\s+/g,' ').trim();
const positiveFlag=s=>yes.test(s) || /^confirm\b/.test(s);
const ask='Please say the total again. For example, nineteen cartons.';
const askConfirm='Please say confirm followed by the number you received, or repeat the corrected count.';
const ready='Awaiting a fresh yes';

// Make one instance per transport. No session IDs, telephone fields, or transcripts
// are stored in this adapter. Only the returned reply is a protocol message.
function createRelay(){
  let phase='new',engine=null,partial=false,confirmed=null,finals=0;
  const summary=()=>{
    const s=engine?.snapshot();
    return {phase,count:s?.count??null,revision:s?.revision??0,partial,
      pending:s?.status===ready,confirmed,finals};
  };
  const result=(reason,reply=null)=>({reason,reply,local:summary()});
  function cancel(){
    partial=false;
    if(engine)engine.handle({type:'interrupt'});
  }
  function reject(code){cancel();return result(code);}
  function close(){cancel();engine=null;confirmed=null;phase='closed';return result('closed');}
  function ingest(raw){
    if(phase==='closed')return result('closed');
    let m;
    try{
      if(raw instanceof Uint8Array){
        if(raw.byteLength>65536)return reject('frame-too-large');
        raw=invalidUtf8.decode(raw);
      }
      if(typeof raw==='string'){
        if(Buffer.byteLength(raw)>65536)return reject('frame-too-large');
        m=JSON.parse(raw);
      } else m=raw;
    }catch{return reject('invalid-json-or-encoding');}
    if(!m||typeof m!=='object'||Array.isArray(m)||typeof m.type!=='string')return reject('invalid-message');
    if(m.type==='setup'){
      if(phase!=='new')return reject('setup-already-seen');
      if(typeof m.sessionId!=='string'||!m.sessionId.trim()||
         (m.connectionType!==undefined&&!['initial','reconnect'].includes(m.connectionType)))return reject('invalid-setup');
      phase='active';engine=dockline();
      return m.connectionType==='reconnect'
        ?result('reconnect-state-reset',say('We reconnected. I have no previous count. Please repeat the total received.'))
        :result('ready',say('Dockline AI demo. We expect twenty-four cartons. How many arrived?'));
    }
    if(phase!=='active')return result('setup-required');
    if(m.type==='error')return reject('relay-error-check-delivery');
    if(m.type==='info')return result('info-ignored');
    if(m.type==='dtmf')return reject('dtmf-unsupported');
    if(m.type==='interrupt')return reject('interrupted');
    if(m.type!=='prompt')return reject('unsupported-type');
    if(typeof m.voicePrompt!=='string'||m.voicePrompt.length>160||typeof m.last!=='boolean')
      return reject('invalid-prompt');
    if(m.lang!==undefined&&(typeof m.lang!=='string'||!/^en(?:-[a-z0-9]{1,8})*$/i.test(m.lang)))
      return reject('unsupported-language');
    if(m.turnState!==undefined&&!(m.last?m.turnState==='end':['start','interim'].includes(m.turnState)))
      return reject('invalid-turn-state');
    if(!m.last){
      if(partial&&m.turnState==='start')cancel();
      partial=true;
      return result('partial');
    }
    partial=false;
    if(++finals>200)return close();
    if(confirmed!==null)return result('already-confirmed-locally');
    const v=clean(m.voicePrompt);
    if(!v)return reject('empty-final');
    if(positiveFlag(v)){
      const current=engine.snapshot();
      if(current.status!==ready)return result('nothing-to-confirm',say(ask));
      if(yes.test(v))return result('explicit-count-required',say(askConfirm));
      const match=v.match(/^confirm[,:]? ([0-9]{1,2}|[a-z -]+?)(?: cartons?| boxes| box)?$/);
      const probe=dockline();
      if(match && !/\b(?:actually|sorry|correction|received|counted|got|change|make|is)\b/.test(match[1]))
        probe.handle({type:'prompt',voicePrompt:match[1],last:true});
      if(probe.snapshot().count!==current.count){
        cancel();
        return result('confirmation-mismatch',say('The confirmation did not match. Please repeat the total received.'));
      }
      const reply=engine.handle({type:'prompt',voicePrompt:'yes',last:true});
      confirmed=current.count;
      return result('confirmed-locally',reply);
    }
    // The final transcript ends the partial turn even if it merely repeats
    // the count. Leave the original revision and its pending check intact.
    const current=engine.snapshot();
    if(current.status===ready){
      const probe=dockline();
      probe.handle({type:'prompt',voicePrompt:v,last:true});
      if(probe.snapshot().count===current.count)return result('duplicate-count');
    }
    const reply=engine.handle({type:'prompt',voicePrompt:v,last:true});
    return result(engine.snapshot().status===ready?'read-back':'clarify',reply);
  }
  return {ingest,summary,close};
}
module.exports={createRelay};
