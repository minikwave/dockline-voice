'use strict';

// Synthetic ConversationRelay events only. No Twilio credentials or phone calls.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createDelivery} = require('./call.cjs');

function correctedLine() {
  const delivery = createDelivery();
  const line = delivery.open();
  const prompt = (voicePrompt, last = true) => line.ingest({
    type:'prompt', voicePrompt, lang:'en-US', last,
  });
  const greeting = line.ingest({type:'setup', sessionId:'sample', connectionType:'initial'});
  assert.match(greeting.reply.token, /twenty-four/);
  assert.match(prompt('How many did you expect?').reply.token, /twenty-four/);
  assert.match(prompt('Eighteen cartons.').reply.token, /six short/);
  assert.equal(line.ingest({type:'interrupt', durationUntilInterruptMs:380}).local.pending, false);
  assert.equal(prompt('Actually,', false).reply, null);
  const correction = prompt('Actually, nineteen cartons.');
  assert.equal(correction.local.ticket, 2);
  assert.match(correction.reply.token, /five short/);
  assert.equal(prompt('Confirm eighteen check one.').reason, 'check-required');
  assert.deepEqual(delivery.summary(), {accepted:null, changes:0});
  return {delivery, prompt};
}

test('spoken correction accepts matching speech variants exactly once', () => {
  for (const phrase of [
    'Confirm nineteen check two.',
    'Confirm, nineteen, check two.',
    'Confirm: 19, check 2.',
    'Confirm 19. Check 2.',
    'Confirm 19 check #2.',
    'Confirm 19 check number two.',
    'Confirm, 19 check: two.',
    'Confirm 19, check, 2.',
    'Confirm 19,check #2.',
  ]) {
    const {delivery, prompt} = correctedLine();
    assert.equal(prompt('confirm', false).reply, null);
    assert.equal(prompt('confirm 19', false).reply, null);
    assert.match(prompt(phrase).reply.token, /nineteen received, five short/, phrase);
    assert.match(prompt('What is my count?').reply.token, /confirmed 19/);
    assert.equal(prompt(phrase).reason, 'already-recorded');
    assert.deepEqual(delivery.summary(), {accepted:19, changes:1});
  }
});

test('ambiguous phrases, stale checks, wrong counts, and unfinished words do not settle the delivery', () => {
  for (const phrase of [
    'Confirm 19 check to.',
    'Confirm 19 check too.',
    'Confirm 19 check #1.',
    'Confirm 19 check number three.',
    'Confirm 18 check #2.',
    'Confirm 19 check two or three.',
    'Confirm 19 check 2. Actually, 18.',
    'Confirm 19 check #2.9',
    'Confirm 19 check -2.',
    'Confirm 19 check number.',
    'Confirm 19 check #.',
    'Confirm 19.',
    'Yes.',
  ]) {
    const {delivery, prompt} = correctedLine();
    prompt(phrase);
    assert.deepEqual(delivery.summary(), {accepted:null, changes:0}, phrase);
  }
});
