'use strict';
const {test} = require('node:test');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {WebSocket} = require('ws');
const twilio = require('twilio');
const {createServer} = require('./server.cjs');
const {classify} = require('./intent.cjs');
const {createDelivery} = require('./call.cjs');

const prompt = voicePrompt => ({type:'prompt',last:true,lang:'en-US',voicePrompt});
const id = prefix => prefix+randomBytes(16).toString('hex');

test('intent routing for sample paraphrases and two abstentions',()=>{
  const examples = {
    expected:['what did you expect on this delivery','how many cartons were expected'],
    difference:['was anything missing','are we over or short'],
    status:['what was the last number','did you record my count'],
    help:['please help me out','can you explain this']
  };
  for (const [kind,rows] of Object.entries(examples))
    for (const phrase of rows) assert.equal(classify(phrase),kind,phrase);
  for (const text of ['what is the weather','what is this item']) assert.equal(classify(text),null);
});

test('a question revokes the last check and cannot confirm a count',()=>{
  const d=createDelivery(),c=d.open();
  c.ingest({type:'setup',sessionId:'sample'});
  c.ingest(prompt('19'));
  const result=c.ingest(prompt('How many short are we?'));
  assert.equal(result.reason,'question');
  assert.match(result.reply.token,/5 cartons short/);
  assert.equal(c.ingest(prompt('Confirm 19, check 1.')).local.accepted,null);
  c.ingest(prompt('19 cartons.'));
  assert.equal(c.ingest(prompt('Confirm 19, check 2.')).local.accepted,19);
  assert.match(c.ingest(prompt('What did I say?')).reply.token,/confirmed 19/);
  assert.deepEqual(d.summary(),{accepted:19,changes:1});
});

test('preview works with missing or malformed settings and leaves voice offline',async()=>{
  const all={TWILIO_ACCOUNT_SID:id('AC'),TWILIO_AUTH_TOKEN:randomBytes(20).toString('hex'),
    PUBLIC_ORIGIN:'https://dockline.example',TWILIO_NUMBER:'+12025550145'};
  for (const settings of [{}, ...Object.keys(all).map(k=>({...all,[k]:undefined})),
    {...all,PUBLIC_ORIGIN:all.TWILIO_AUTH_TOKEN}, {...all,TWILIO_AUTH_TOKEN:'   '},
    {...all,TWILIO_NUMBER:'wrong'}, {...all,TWILIO_ACCOUNT_SID:'invalid'}]) {
    const server=createServer(settings);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const host='127.0.0.1:'+server.address().port;
    const base='http://'+host;
    try {
      const page=await (await fetch(base+'/')).text();
      assert.match(page,/Phone disconnected/);
      assert.match(page,/19 received · 5 short/);
      assert.match(page,/5 cartons short/);
      assert.equal((page.match(/<details/g)||[]).length,6);
      for (const value of Object.values(all)) assert.ok(!page.includes(value));
      assert.equal((await fetch(base+'/healthz')).status,200);
      assert.equal((await fetch(base+'/readyz')).status,503);
      assert.equal((await fetch(base+'/voice',{method:'POST'})).status,503);
      await assert.rejects(once(new WebSocket('ws://'+host+'/relay/'),'open'),/503/);
    } finally { await new Promise(resolve=>server.close(resolve)); }
  }
});

test('inbound voice, signed upgrades, two independent calls and reconnect',{timeout:12000},async t=>{
  // These identifiers and the signing key exist only for this loopback test.
  const TWILIO_AUTH_TOKEN=randomBytes(20).toString('hex');
  const TWILIO_ACCOUNT_SID=id('AC');
  const TWILIO_NUMBER='+12025550145';
  const PUBLIC_ORIGIN='https://dockline.example';
  const server=createServer({TWILIO_AUTH_TOKEN,TWILIO_ACCOUNT_SID,TWILIO_NUMBER,PUBLIC_ORIGIN});
  const sockets=[];
  t.after(async()=>{
    for (const ws of sockets) ws.terminate();
    await new Promise(resolve=>server.close(resolve));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  const sign=(url,params={})=>twilio.getExpectedTwilioSignature(TWILIO_AUTH_TOKEN,url,params);
  const base='http://'+host;
  assert.equal(await (await fetch(base+'/healthz')).text(),'ok');
  assert.equal((await fetch(base+'/readyz')).status,200);
  const homepage=await (await fetch(base+'/')).text();
  assert.match(homepage,/Phone routing configured/);
  assert.ok(!homepage.includes(TWILIO_AUTH_TOKEN));
  assert.ok(!homepage.includes(TWILIO_NUMBER));
  function submit(fields,signed=true) {
    const headers=signed?{'X-Twilio-Signature':sign(PUBLIC_ORIGIN+'/voice',fields)}:{};
    return fetch(base+'/voice',{method:'POST',body:new URLSearchParams(fields),headers});
  }
  const fields={AccountSid:TWILIO_ACCOUNT_SID,CallSid:id('CA'),Direction:'inbound',To:TWILIO_NUMBER};
  assert.equal((await submit(fields,false)).status,403);
  assert.equal((await submit({...fields,Direction:'outbound-api'})).status,403);
  const wsUrl='ws://'+host+'/relay/';
  const unsigned=new WebSocket(wsUrl);
  await assert.rejects(once(unsigned,'open'),/403/);
  async function incoming(params){
    const result=await submit(params);
    assert.equal(result.status,200);
    const xml=await result.text();
    assert.match(xml,/<ConversationRelay url="wss:\/\/dockline\.example\/relay\/"/);
    assert.match(xml,/applicationReconnect="true"/);
    assert.match(xml,/<Hangup\/>/);
    assert.ok(!xml.includes(TWILIO_AUTH_TOKEN));
    const join=xml.match(/name="join" value="([^"]+)"/)[1];
    return {type:'setup',sessionId:id('VX'),accountSid:TWILIO_ACCOUNT_SID,callSid:params.CallSid,
      to:TWILIO_NUMBER,direction:'inbound',connectionType:'initial',customParameters:{join}};
  }
  async function open(){
    const ws=new WebSocket(wsUrl,{headers:{'X-Twilio-Signature':sign('wss://dockline.example/relay/')}});
    sockets.push(ws);
    await once(ws,'open');
    return ws;
  }
  async function step(ws,message,pattern){
    const answer=once(ws,'message');
    ws.send(JSON.stringify(typeof message==='string'?prompt(message):message));
    const [data]=await answer;
    const reply=JSON.parse(data);
    assert.deepEqual(Object.keys(reply).sort(),['interruptible','last','token','type']);
    assert.equal(reply.type,'text');
    assert.match(reply.token,pattern);
  }
  const setup=await incoming(fields);
  const other=await incoming({...fields,CallSid:id('CA')});
  const wrong=await open();
  const closed=once(wrong,'close');
  wrong.send(JSON.stringify({...other,customParameters:setup.customParameters}));
  assert.equal((await closed)[0],1008);
  const a=await open(), b=await open();
  await step(a,setup,/twenty-four/);
  await step(b,other,/twenty-four/);
  await step(a,'Eighteen cartons',/six short/);
  a.send(JSON.stringify({type:'interrupt',durationUntilInterruptMs:260}));
  await step(a,'Actually, nineteen.',/five short/);
  await step(a,'Confirm eighteen check one.',/did not match/);
  await step(b,'Twenty four.',/matches the order/);
  await step(a,'Confirm nineteen, check two.',/nineteen received, five short/);
  await step(b,'Confirm 24 check 1.',/twenty four received/);
  const next=await open();
  await step(next,{...setup,connectionType:'reconnect',reconnectAttempt:1},/already confirmed/);
  await step(next,'What is my count?',/confirmed 19/);
});
