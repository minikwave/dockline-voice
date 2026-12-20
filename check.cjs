'use strict';
const assert=require('assert').strict;
const {createDelivery}=require('./call.cjs');
const setup={type:'setup',sessionId:'EXAMPLE'};
const text=(voicePrompt,last=true)=>({type:'prompt',voicePrompt,last,lang:'en-US'});
const start=(d,re=false)=>{
  const c=d.open();
  c.ingest({...setup,connectionType:re?'reconnect':'initial'});
  return c;
};
const send=(c,s)=>c.ingest(typeof s==='string'?text(s):s);
function demo(){
  const d=createDelivery();let c=start(d);
  for(const m of ['18','eighteen cartons',text('actually nineteen',false),'confirm 18 check one','19','confirm 19 check one','confirm 19 check two']){
    const r=send(c,m);
    console.log(typeof m==='string'?m:'partial correction','=>',r.reason,r.reply?.token||'');
  }
  c.close();c=start(d,true);
  console.log('reconnect =>',send(c,'confirm 19 check two').reason,d.summary());
}
if(process.argv.includes('--demo'))demo();
let now=0;
const d=createDelivery(()=>now),a=start(d);
assert.equal(send(a,'19').local.ticket,1);
now=29000;
assert.equal(send(a,'nineteen cartons').reason,'duplicate-count');
assert.equal(send(a,'19').local.revision,1);
now=30000;
assert.equal(send(a,'confirm 19 check one').reason,'expired');
assert.equal(send(a,'repeat').local.ticket,2);
now+=30000;assert.equal(a.poll().reason,'expired');
assert.equal(send(a,'confirm 19 check two').local.accepted,null);
assert.equal(send(a,'18').local.ticket,3);
assert.equal(send(a,text('actually nineteen',false)).local.pending,false);
assert.equal(send(a,'confirm 18 check three').local.accepted,null);
assert.equal(send(a,'19').local.ticket,4);
assert.equal(send(a,'18').local.ticket,5);
assert.equal(send(a,'confirm 18 check three').reason,'check-required');
assert.equal(send(a,'confirm 18').local.accepted,null);
assert.equal(send(a,'yes').local.accepted,null);
assert.equal(send(a,{type:'interrupt'}).local.pending,false);
assert.equal(send(a,'confirm 18 check five').local.accepted,null);
assert.equal(send(a,'repeat').local.ticket,6);
const lag=d.open(),b=start(d,true);
assert.equal(lag.ingest(setup).reason,'closed');
assert.equal(send(a,'confirm 18 check six').reason,'closed');
assert.equal(send(b,'confirm 18 check six').local.accepted,null);
assert.equal(send(b,'18').local.ticket,7);
assert.equal(send(b,'confirm 18 check 6').local.accepted,null);
assert.equal(send(b,'confirm 19 check 7').reason,'confirmation-mismatch');
assert.equal(send(b,'18').local.ticket,8);
assert.equal(send(b,'confirm 18 check eight').local.accepted,18);
b.close();
const c=start(d,true);
assert.equal(send(c,'19').reason,'already-recorded');
assert.deepEqual(d.summary(),{accepted:18,changes:1});
for(const f of [{type:'error'},{type:'dtmf'},Buffer.from([255]),Buffer.alloc(65537),null,
  {...text('confirm 19 check one'),lang:'fr'},
  {...text('confirm 19 check one'),turnState:'start'},
  {...text('confirm 19 check one'),last:'true'},'{']){
  const x=start(createDelivery());
  send(x,'19');assert.equal(x.ingest(f).local.pending,false);
  assert.equal(send(x,'confirm 19 check one').local.accepted,null);
}
for(let n=0;n<100;n++){
  const o=createDelivery(),x=start(o);
  send(x,String(n));send(x,text('confirm',false));
  const msg=Buffer.from(JSON.stringify(text('confirm '+n+' check one')));
  assert.equal(x.ingest(msg).local.accepted,n);
  assert.equal(x.ingest(msg).reason,'already-recorded');
  const y=start(o,true);
  assert.equal(send(y,'22').reason,'already-recorded');
  assert.deepEqual(o.summary(),{accepted:n,changes:1});
}
const z=start(createDelivery());
for(let j=1;j<=12;j++)assert.equal(send(z,j===1?'19':'repeat').local.ticket,j);
assert.equal(send(z,'confirm nineteen check one two').local.accepted,19);
console.log('PASS: duplicate, expiry, partial correction, interruption, stale checks, reconnection, 9 invalidating events, counts 0..99 and repeated confirmations.');

function permutations(a){
  return a.length?a.flatMap((x,i)=>permutations(a.filter((_,j)=>i!==j)).map(xs=>[x,...xs])):[[]];
}
const runs=permutations(['confirm 18 check one','confirm 19 check two','19','interrupt','reconnect','confirm 19 check 2']);
for(const actions of runs){
  const o=createDelivery();let conn=start(o);
  send(conn,'18');send(conn,'19');
  for(const op of actions){
    if(op==='reconnect')conn=start(o,true);
    else send(conn,op==='interrupt'?{type:'interrupt'}:op);
    assert([null,19].includes(o.summary().accepted));
    assert(o.summary().changes<=1);
  }
}
console.log('PASS:',runs.length,'event permutations after correction, no earlier count accepted or double commit.');
