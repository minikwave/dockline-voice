'use strict';
const {createDelivery}=require('./call.cjs');
const order=createDelivery();
const call=order.open();
const lines=['Eighteen cartons.','Actually, nineteen cartons.','How many are we missing?',
             'Nineteen.','Confirm eighteen check one.', 'Confirm nineteen, check three.'];
console.log('Synthetic local conversation · DK042');
console.log('Dockline  '+call.ingest({type:'setup',sessionId:'example'}).reply.token);
for (const voicePrompt of lines) {
  console.log('Caller    '+voicePrompt);
  const {reply}=call.ingest({type:'prompt',lang:'en-US',last:true,voicePrompt});
  if (reply) console.log('Dockline  '+reply.token);
}
console.log('In-memory decisions',order.summary());
call.close();
