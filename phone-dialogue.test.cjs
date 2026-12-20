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

function timedLine() {
  let now = 0;
  const delivery = createDelivery(() => now);
  const line = delivery.open();
  line.ingest({type:'setup', sessionId:'timed'});
  const say = (voicePrompt, last = true, turnState) => line.ingest({
    type:'prompt', voicePrompt, lang:'en-US', last, turnState,
  });
  assert.equal(say('19').local.ticket, 1);
  return {line, delivery, say, at: ms => { now = ms; }};
}

test('an interim transcript followed by the same count keeps the original deadline', () => {
  for (const partial of ['nineteen', '19', 'nineteen cartons', 'nine']) {
    const {line, say, at} = timedLine();
    at(29000);
    const interim = say(partial, false);
    assert.equal(interim.local.pending, false);
    assert.equal(interim.local.ticket, null);
    assert.equal(interim.reply, null);
    const final = say('Nineteen cartons.');
    assert.equal(final.reason, 'duplicate-count');
    assert.equal(final.local.ticket, 1);
    assert.equal(final.local.revision, 1);
    at(29999);
    assert.equal(line.poll().reason, 'idle');
    at(30000);
    assert.equal(line.poll().reason, 'expired');
    assert.equal(say('Confirm 19 check one.').local.accepted, null);
    assert.equal(say('Confirm 19 check two.').local.accepted, null);
    assert.equal(say('Repeat.').local.ticket, 2);
    assert.equal(say('Confirm 19 check two.').local.accepted, 19);
  }
});

test('a duplicate closes its turn so the original check works until the deadline', () => {
  const {say, at} = timedLine();
  at(28000);
  say('nineteen', false, 'start');
  say('19 cartons', false, 'interim');
  assert.equal(say('19 cartons', true, 'end').local.ticket, 1);
  at(29999);
  say('confirm', false, 'start');
  assert.equal(say('Confirm 19 check one', true, 'end').local.accepted, 19);
});

test('unresolved speech, interruptions and expiry all block the old check', () => {
  for (const event of ['confirm', 'interrupt', 'expire', 'question', 'yes']) {
    const {line, delivery, say, at} = timedLine();
    assert.equal(say('actually', false).local.pending, false);
    if (event === 'interrupt') line.ingest({type:'interrupt'});
    if (event === 'expire') {
      at(30000);
      assert.equal(line.poll().reason, 'expired');
    }
    if (event === 'question') say('How many are missing?');
    if (event === 'yes') assert.match(say('Yes.').reply.token, /repeat the count/);
    assert.equal(say('Confirm 19 check one').local.pending, false, event);
    assert.equal(say('Confirm 19 check one').local.accepted, null, event);
    assert.deepEqual(delivery.summary(), {accepted:null, changes:0});
  }
});

test('a different final count starts a fresh check and rejects the old one', () => {
  const {say, at} = timedLine();
  at(29000);
  say('nineteen', false);
  assert.equal(say('Actually twenty').local.ticket, 2);
  at(31000);
  assert.equal(say('Confirm 19 check one').local.accepted, null);
  assert.equal(say('Confirm 20 check two').local.accepted, 20);
});

test('after confirmation, repeat and corrections get guidance without changing the tally', () => {
  const {delivery, say, line} = timedLine();
  assert.equal(say('Confirm 19 check one').local.accepted, 19);
  for (const text of ['Repeat.', 'Actually, twenty cartons.', 'No.']) {
    const response = say(text);
    assert.equal(response.reason, 'already-recorded');
    assert.match(response.reply?.token ?? '', /confirmed 19 cartons.*call again/i);
    assert.equal(response.local.ticket, null);
  }
  assert.match(say('Read it back.').reply.token, /confirmed 19 cartons/);
  assert.match(say('How many are missing?').reply.token, /5 cartons short/);
  assert.equal(say('repeat', false).reply, null);
  assert.equal(say('   ').reply, null);
  assert.equal(say('Confirm 19 check one').reply, null);
  assert.equal(line.ingest({type:'interrupt'}).reply, null);
  assert.deepEqual(delivery.summary(), {accepted:19, changes:1});
});

test('the fallback still reports the original result after reconnect', () => {
  const {delivery, say} = timedLine();
  say('One carton.');
  assert.equal(say('Confirm one check two.').local.accepted, 1);
  const next = delivery.open();
  next.ingest({type:'setup', sessionId:'timed', connectionType:'reconnect'});
  const reply = next.ingest({type:'prompt', voicePrompt:'Repeat', last:true}).reply;
  assert.match(reply.token, /confirmed 1 carton\. Call again/);
  assert.deepEqual(delivery.summary(), {accepted:1, changes:1});
});
