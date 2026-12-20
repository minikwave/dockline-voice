"use strict";
function dockline(){
  const expected=24;
  const low="zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
  const tens="zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
  const words=n=>n<20?low[n]:tens[Math.floor(n/10)]+(n%10?" "+low[n%10]:"");
  const lookup=new Map(Array.from({length:100},(_,n)=>[words(n),n]));
  const norm=v=>v.trim().toLowerCase().replace(/[.!?]+$/,"").replace(/\s+/g," ").trim();
  function parse(v){
    const raw=v.replace(/^(?:actually|sorry|correction)[,:]?\s+/,"")
      .replace(/^(?:make that|we received|i received|we got|i counted|we counted|change (?:it|that) to|received|it is|it's)\s+/,"")
      .replace(/\s+(?:cartons?|boxes|box)$/,"");
    if(/^(?:0|[1-9]\d?)$/.test(raw))return Number(raw);
    return lookup.get(raw.replace(/([a-z])-([a-z])/g,"$1 $2"));
  }
  let count=null,status="Waiting for count",revision=0,pending=null;
  const audit=[];
  const snapshot=()=>({count,status,revision,audit:[...audit]});
  const say=token=>({type:"text",token,last:true,interruptible:true});
  function readback(){
    pending=revision;
    status="Awaiting a fresh yes";
    audit.push("Read-back "+revision+" · "+count+" received");
    const d=count-expected;
    const gap=d===0?"This matches the order.":"That is "+words(Math.abs(d))+" "+(d<0?"short":"extra")+".";
    return say("For delivery D K zero four two, I heard "+words(count)+(count===1?" carton":" cartons")+" received out of twenty-four expected. "+gap+" To confirm, say confirm followed by the number received.");
  }
  function handle(msg){
    if(msg.type==="interrupt"){
      if(pending!==null){pending=null;status="Interrupted · read back again";audit.push("Pending confirmation canceled");}
      return null;
    }
    if(msg.type!=="prompt"||msg.last!==true||typeof msg.voicePrompt!=="string")return null;
    const v=norm(msg.voicePrompt);
    if(/^(?:yes|correct|that is correct|that's correct|confirm)$/.test(v)){
      if(pending===null)return say(count===null?"Please state the received count first.":"There is no active read-back. Say read it back to check the current count.");
      status="Confirmed locally";pending=null;audit.push("Confirmed revision "+revision+" · "+count+" received");
      const gap=count===expected?"matching the order":words(Math.abs(count-expected))+(count<expected?" short":" extra");
      return say("Confirmed for this demo, "+words(count)+" received, "+gap+". No inventory was changed. You can hang up now.");
    }
    if(/^(?:read it back|read back|repeat)$/.test(v))return count===null?say("Please give me the received count first."):readback();
    pending=null;
    if(/^(?:no|incorrect|wrong)$/.test(v)){
      status="Correction needed";count=null;audit.push("Rejected · ready for replacement");
      return say("What is the corrected total number of cartons received?");
    }
    const n=parse(v);
    if(n===undefined){
      status="Unclear · confirmation blocked";audit.push("Unclear wording · no count applied");
      return say("I could not verify a single count. Please say the total received, for example, nineteen cartons.");
    }
    count=n;revision++;
    return readback();
  }
  return {handle,snapshot};
}
module.exports = { dockline };
