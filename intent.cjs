'use strict';

// This text classifier answers questions only. Numeric proposals and all
// confirmations use the separate delivery state machine, never a prediction.
const examples = {
  expected: [
    'what does the order say', 'how many did you expect', 'how many should there be',
    'what was the expected quantity', 'how many were ordered', 'expected total',
    'what was on the manifest', 'what was the original order', 'tell me the planned quantity'
  ],
  difference: [
    'how many are missing', 'what is the gap', 'what is the difference', 'how many short',
    'are we short or over', 'is this enough', 'do we have extras', 'what is the shortage',
    'how many are we missing', 'how far off is my count'
  ],
  status: [
    'what did i say', 'what did you hear', 'what count do you have',
    'read my last number', 'what was my last count', 'what have you recorded',
    'did you get my count', 'is it confirmed', 'what is the current status',
    'what number did i just say', 'how many did i say'
  ],
  help: [
    'i need help', 'what are the commands', 'i am confused', 'how does this work',
    'how do i confirm', 'how do i change it', 'can you help me',
    'what should i do next', 'please explain the instructions', 'walk me through this'
  ]
};
const skip = new Set('a an the i my you we this it can do to me is many how what are have was did of on please tell'.split(' '));
const tokens = text => (text.toLowerCase().match(/[a-z]+/g) || []).filter(w=>!skip.has(w));
const vocabulary = new Set();
const models = Object.entries(examples).map(([label, rows]) => {
  const counts = new Map();
  const words = rows.flatMap(tokens);
  for (const word of words) {
    vocabulary.add(word);
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return {label, counts, total: words.length};
});

// Multinomial naive Bayes, uniform priors, unit smoothing. Abstain on ties
// and on unseen vocabulary instead of guessing a numerical instruction.
function classify(text) {
  const words = tokens(text).filter(word=>vocabulary.has(word));
  if (!words.length) return null;
  const scores = models.map(({label,counts,total}) => {
    const score = words.reduce((sum,w)=>sum+Math.log(((counts.get(w)||0)+1)/(total+vocabulary.size)),0);
    return {label, score};
  }).sort((a,b)=>b.score-a.score);
  return scores[0].score - scores[1].score > 0.38 ? scores[0].label : null;
}

function explain(question, {count, accepted}) {
  const intent = classify(question);
  const n = accepted ?? count;
  const resume = accepted !== null ? ' This demo is complete.' :
    (n === null ? ' How many arrived?' : ' Please say the total again.');
  switch (intent) {
    case 'expected':
      return 'The order lists twenty-four cartons.' + resume;
    case 'difference':
      if (n === null) return 'I need your count before I can compute a shortage. How many arrived?';
      return (n===24 ? 'Your count matches the order.' :
        Math.abs(n-24) + (n<24?' cartons short.':' extra cartons.')) + resume;
    case 'status':
      if (accepted !== null) return 'You confirmed '+accepted+' cartons for this demo.';
      return (n === null ? 'I have no count.' : 'I last heard '+n+' cartons. Nothing is confirmed.') + resume;
    case 'help':
      return accepted !== null ? 'That demo is complete. Call again for another delivery.' :
        'Say how many cartons arrived. Wait for the check number. Then say confirm, your count, check, and that number.';
    default: return null;
  }
}
module.exports = {classify, explain};
