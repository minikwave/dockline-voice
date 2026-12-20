'use strict';
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {parse} = require('node:querystring');
const {WebSocket, WebSocketServer} = require('ws');
const twilio = require('twilio');
const {createDelivery} = require('./call.cjs');

const CALL_TTL = 180_000;
const MAX_CALLS = 32;

function createServer({PUBLIC_ORIGIN, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER}) {
  const origin = new URL(PUBLIC_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== PUBLIC_ORIGIN || origin.port ||
      !/^AC[a-f0-9]{32}$/i.test(TWILIO_ACCOUNT_SID || '') || !TWILIO_AUTH_TOKEN ||
      !/^\+[1-9][0-9]{7,14}$/.test(TWILIO_NUMBER || '')) {
    throw new Error('Check the public HTTPS origin, Twilio account, credential and demo number.');
  }
  const relay = 'wss://' + origin.host + '/relay/';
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
      res.writeHead(status,{'content-type':mime+'; charset=utf-8','cache-control':'no-store'});
      res.end(data);
    }
    if (req.method==='GET' && req.url==='/healthz') return respond(200,'ok');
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
