'use strict';
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {parse} = require('node:querystring');
const {WebSocket, WebSocketServer} = require('ws');
const twilio = require('twilio');
const {createDelivery} = require('./call.cjs');

const CALL_TTL = 180_000;
const MAX_CALLS = 32;

function preview(ready) {
  const delivery = createDelivery(), line = delivery.open();
  const greeting = line.ingest({type:'setup',sessionId:'preview'}).reply.token;
  const pairs = [
    'Eighteen cartons.', 'Actually, nineteen cartons.', 'How many are we missing?',
    'Nineteen.', 'Confirm eighteen check one.', 'Confirm nineteen, check three.'
  ].map((text,i)=>{
    const result=line.ingest({type:'prompt',voicePrompt:text,last:true,lang:'en-US'});
    return '<details '+(i===0?'open':'')+'><summary><b>0'+(i+1)+'</b>'+text+'</summary><p>'+result.reply.token+'</p></details>';
  }).join('');
  line.close();
  const {accepted}=delivery.summary();
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dockline · Delivery count demo</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f2;color:#163c38;font:17px/1.5 system-ui,sans-serif}
main{margin:auto;max-width:790px;padding:28px 18px 56px}header,section{padding:clamp(18px,4vw,34px);border-radius:22px}
header{background:#103f3b;color:white}small,b,aside{font:700 13px/1.5 ui-monospace,monospace;letter-spacing:.06em}
small{color:#b8e9d4}h1{font-size:clamp(36px,7vw,54px);line-height:1.12;margin:14px 0}
h2{font-size:24px;margin:0}p{margin:10px 0 16px}header p{color:#d7ebe1}
aside{display:inline-block;background:#ffecb2;color:#654110;border-radius:8px;padding:7px 12px;letter-spacing:0}
section{margin:16px 0;background:white;border:1px solid #dde5dc}summary{cursor:pointer;font-weight:650;padding:14px 0}
details{border-top:1px solid #dde5dc}details p{margin:0 0 16px;padding:12px 18px;background:#eef6f2;border-radius:12px}
b{color:#317368;margin:0 14px 0 7px}footer{padding:0 6px;color:#3d5c54;font-size:15px}
</style><main><header><small>DOCKLINE &nbsp; / &nbsp; DK042 &nbsp; · &nbsp; SIMULATION</small>
<h1>One more carton.</h1><p>A driver finds another box halfway through a count. Can an old confirmation still settle the order?</p>
<aside>${ready?'Phone routing configured · Live call unverified':'Phone disconnected · Text demo only'}</aside></header>
<section><h2>Try the correction</h2><p>Open each driver line to see Dockline’s answer. Compare the check numbers before and after the correction.</p>
<p><strong>Dockline</strong> &nbsp; ${greeting}</p>${pairs}</section>
<section><h2>${accepted} received · ${24-accepted} short</h2>
<p>The original check for 18 was canceled. The shortage question cleared the second check. Only the third check matched the revised count.</p>
<p>To try the same exchange on a configured demo line, repeat the count and the latest check number you hear. Use fictional quantities only.</p></section>
<footer>This example runs through Dockline’s local intent model and count checks at startup. It uses synthetic text. No audio is recorded and no inventory is changed.</footer></main></html>`;
}

function createServer({PUBLIC_ORIGIN, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER}={}) {
  let origin;
  try { origin = new URL(PUBLIC_ORIGIN); }
  catch { /* Invalid configuration must never surface in a public error. */ }
  const ready = Boolean(origin && origin.protocol==='https:' && origin.origin===PUBLIC_ORIGIN &&
    !origin.port && /^AC[a-f0-9]{32}$/i.test(TWILIO_ACCOUNT_SID || '') &&
    typeof TWILIO_AUTH_TOKEN==='string' && /^\S{16,256}$/.test(TWILIO_AUTH_TOKEN) &&
    /^\+[1-9][0-9]{7,14}$/.test(TWILIO_NUMBER || ''));
  const page=preview(ready);
  const relay = ready ? 'wss://' + origin.host + '/relay/' : null;
  const calls = new Map();
  const wss = new WebSocketServer({noServer:true, maxPayload:65536, perMessageDeflate:false});
  const valid = (request, url, fields) => {
    const signature = request.headers['x-twilio-signature'];
    if (typeof signature !== 'string' || !signature) return false;
    try { return twilio.validateRequest(TWILIO_AUTH_TOKEN,signature,url,fields); }
    catch { return false; }
  };

  const server = http.createServer(async (req,res) => {
    function respond(status, data='', mime='text/plain') {
      res.writeHead(status,{'content-type':mime+'; charset=utf-8','cache-control':'no-store',
        'x-content-type-options':'nosniff',
        'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"});
      res.end(data);
    }
    if (req.method==='GET' && req.url==='/healthz') return respond(200,'ok');
    if (req.method==='GET' && req.url==='/readyz') return respond(ready?200:503,ready?'ready':'unavailable');
    if (req.method==='GET' && req.url==='/') return respond(200,page,'text/html');
    if (!ready && (req.url==='/voice' || req.url==='/relay/')) return respond(503,'unavailable');
    if (req.method!=='POST' || req.url!=='/voice') return respond(404);
    if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||'')) return respond(415);
    const chunks=[];
    let bytes=0;
    try {
      for await (const chunk of req) {
        if ((bytes+=chunk.length)>65536) return respond(413);
        chunks.push(chunk);
      }
    } catch { return respond(400); }
    const fields=parse(Buffer.concat(chunks).toString('utf8'),'&','=',{maxKeys:0});
    const id=fields.CallSid;
    if (!valid(req,origin.origin+'/voice',fields) || fields.Direction!=='inbound' ||
        fields.To!==TWILIO_NUMBER || fields.AccountSid!==TWILIO_ACCOUNT_SID ||
        typeof id!=='string' || !/^CA[0-9a-f]{32}$/i.test(id)) return respond(403);

    let call=calls.get(id);
    if (!call) {
      if (calls.size>=MAX_CALLS) return respond(503);
      call={delivery:createDelivery(),join:randomUUID(),session:null,active:null,attempt:0};
      calls.set(id,call);
      call.timeout=setTimeout(()=>{
        calls.delete(id);
        if (call.active?.readyState===WebSocket.OPEN) {
          call.active.send(JSON.stringify({type:'end'}));
          call.active.close(1000);
        }
      },CALL_TTL);
      call.timeout.unref();
    }
    const doc=new twilio.twiml.VoiceResponse();
    const room=doc.connect().conversationRelay({
      url:relay, language:'en-US', speechTimeout:'800', interruptible:'speech',
      reportInputDuringAgentSpeech:'speech', partialPrompts:true,
      applicationReconnect:true, echoPromptFiltering:true,
      hints:'cartons,confirm,check,short,received'
    });
    room.parameter({name:'join',value:call.join});
    doc.hangup();
    respond(200,doc.toString(),'text/xml');
  });
  server.headersTimeout=10000;
  server.requestTimeout=15000;
  server.on('upgrade',(req,socket,head)=>{
    if (!ready) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    // Validate the externally visible URL. Some edge stacks sign the HTTPS
    // upgrade request. Both URLs are fixed by configuration.
    if (req.method!=='GET' || req.url!=='/relay/' || wss.clients.size>=MAX_CALLS*2 ||
        !(valid(req,relay,{}) || valid(req,origin.origin+'/relay/',{}))) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req,socket,head,serve);
  });

  function serve(ws) {
    let line, call, timer, n=0;
    const deadline=setTimeout(()=>ws.close(1008),5000);
    function stop() {
      clearTimeout(deadline);
      clearInterval(timer);
      line?.close();
      if (call?.active===ws) call.active=null;
    }
    function publish(result) {
      if (ws.readyState!==WebSocket.OPEN) return;
      if (result.reply) ws.send(JSON.stringify(result.reply));
      if (result.reason==='closed') ws.close(1000);
    }
    ws.on('close',stop);
    ws.on('error',()=>{stop();ws.terminate();});
    ws.on('message',(raw,binary)=>{
      if (ws.readyState!==WebSocket.OPEN) return;
      if (binary || ++n>2400) return ws.close(1008);
      if (line) return publish(line.ingest(raw));
      let setup;
      try { setup=JSON.parse(raw.toString('utf8')); }
      catch { return ws.close(1007); }
      const entry=calls.get(setup?.callSid);
      if (!entry || setup.type!=='setup' || setup.accountSid!==TWILIO_ACCOUNT_SID ||
          setup.to!==TWILIO_NUMBER || setup.direction!=='inbound' ||
          typeof setup.sessionId!=='string' || !setup.sessionId || setup.sessionId.length>100 ||
          setup.customParameters?.join!==entry.join) return ws.close(1008);
      if (entry.session!==null) {
        if (setup.connectionType!=='reconnect' || setup.sessionId!==entry.session ||
            !Number.isInteger(setup.reconnectAttempt) || setup.reconnectAttempt<=entry.attempt) return ws.close(1008);
        entry.attempt=setup.reconnectAttempt;
      } else if (setup.connectionType && setup.connectionType!=='initial') return ws.close(1008);

      clearTimeout(deadline);
      call=entry;
      call.session=setup.sessionId;
      const prev=call.active;
      call.active=ws;
      line=call.delivery.open();
      publish(line.ingest(setup));
      prev?.close(1000);
      timer=setInterval(()=>publish(line.poll()),250);
    });
  }
  server.once('close',()=>{
    for (const entry of calls.values()) clearTimeout(entry.timeout);
    calls.clear();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
  return server;
}

if (require.main===module) {
  const server=createServer(process.env);
  const port=Number(process.env.PORT || 3000);
  server.listen(port,process.env.HOST || '127.0.0.1',()=>console.log('Dockline listening on port '+port));
}
module.exports={createServer};
