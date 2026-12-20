# Dockline

A receiving clerk expects 24 cartons. A driver says 18 and then finds one more. Dockline lets the driver interrupt the read-back and correct the count to 19. A late confirmation for 18 cannot settle the revised count. The result is a five-carton shortage in a fictional delivery, DK042.

Dockline is an English-language inbound voice agent for Twilio Conversation Relay. Its local model answers questions about the order, the difference, the latest count and how to proceed. A separate state machine checks the quantity and the spoken check number. Only a matching final response can confirm the demo tally. The server never updates inventory or makes outbound calls.

## Run a synthetic conversation

Use Node.js 22 or newer. The demo and core tests have no dependencies beyond Node. Neither command needs a telephone number or an account.

```sh
node demo.cjs
node check.cjs
```

The full suite also exercises the HTTP and WebSocket paths with the Twilio SDK. Install the pinned dependencies once, then run the tests locally.

```sh
npm ci --ignore-scripts
npm test
```

The suite covers quantities from 0 through 99, a virtual 30-second timeout, 720 event orderings after a correction, sample question paraphrases and an integration test with two concurrent calls. Dialogue tests check the original deadline across partial transcripts and the spoken response to “repeat” after confirmation. The integration test creates temporary identifiers and a signing key, verifies TwiML generation and signed upgrades on loopback, then checks call isolation and reconnection. These tests exercise synthetic text events. Telephone audio, recognition quality, provider latency and hosted availability need a separate live check.

## Service preview

Run `npm start` after installing dependencies. Open the server root at `http://127.0.0.1:3000/` for a six-turn text example generated at startup by the same local model and tally engine. It is available without a Twilio account. For hosted deployments expose the service behind TLS and use `/healthz` as the platform health check.

GET `/healthz` returns 200 when the HTTP server is running. GET `/readyz` returns 503 while voice configuration is missing or malformed, and 200 when all four voice settings pass local format checks. Readiness cannot verify a Twilio subscription, signature key or working phone call. While unconfigured the server refuses both the voice webhook and every WebSocket upgrade with HTTP 503.

## Try a call

Dial the dedicated demo number supplied separately by the project owner. Use only fictional counts. Wait for each reply except where an interruption is indicated.

| Say | Listen for |
| --- | --- |
| “How many did you expect?” | The assistant expects 24 cartons. |
| “Eighteen cartons.” | Six short. The first check is one. |
| Interrupt the read-back with “Actually, nineteen cartons.” | Five short. Listen for the new check number. |
| “Confirm eighteen check one.” | The stale check is rejected. |
| “Confirm nineteen check two.” | If two is the latest check, 19 is confirmed once. |
| “What is my count?” | The assistant recalls 19. Hang up. |

If a turn was split, a check expired or a correction arrived early, say “repeat” and use the latest number. Wait for the read-back to finish before confirming. Asking a question before confirmation can cancel the check. Say the count again to get a fresh one.

Once you confirm, “repeat” tells you the result. The agent can still answer questions about that delivery. To try a different count, hang up and call again. During setup, use the dedicated demo line only after the owner configures it and verifies the call.

## Voice path

```mermaid
flowchart LR
  A[Caller] <-->|Voice| B[Twilio number]
  B -->|Signed POST /voice| C[Node server]
  C -->|TwiML Connect| D[Conversation Relay]
  B <--> D
  D <-->|Signed WSS upgrade and text events| C
  C --> E[Delivery state machine]
  E -->|Unrecognized question| F[Local intent classifier]
  F -->|Explanation only| C
  E -->|Check or result| C
```

- [server.cjs](server.cjs) validates the incoming webhook and WebSocket upgrade using the Twilio SDK. A temporary value in the TwiML ties the setup message to a signed inbound call. Each call has a separate in-memory delivery. Reconnecting needs the same call and session with a newer attempt number.
- [intent.cjs](intent.cjs) trains a small multinomial naive Bayes classifier at startup on included English examples. It uses word frequencies, smoothed likelihoods and a minimum score margin. Unrecognized or ambiguous input can lead to a clarification request. The model cannot confirm a count. No hosted LLM or separate model credential is required.
- [call.cjs](call.cjs), [relay.cjs](relay.cjs) and [engine.cjs](engine.cjs) parse bounded whole counts, revoke pending checks on interruptions and expire them after 30 seconds. Identical repeated counts do not extend the deadline. Reconnecting discards a pending check while retaining the final confirmed count in the same process.

When the agent hears a possible correction, it blocks confirmation while the transcript is incomplete. A final count that matches the original keeps the original check number and deadline. A different count gets a new check. An interruption or a confirmation attempt during an unresolved correction cancels the old check.

## Connect a dedicated Twilio line

1. Review [Twilio onboarding](https://www.twilio.com/docs/voice/conversationrelay/onboarding) and the [hackathon account guidance](https://twilio.devpost.com/resources). Conversation Relay requires a supported account, the applicable AI/ML terms and a voice-capable number. Check number rental, voice, speech and hosting costs before enabling the line.
2. Deploy one long-running Node instance behind a TLS terminator that supports WebSocket upgrades. Use a dedicated HTTPS origin on the default port. Keep the request body, path, trailing slash and X-Twilio-Signature header intact. Disable logging of request bodies and query data.
3. Configure the environment below in your hosting service. Put the auth token only in its secret store. Run `npm ci --omit=dev --ignore-scripts` followed by `npm start`. A [Dockerfile](Dockerfile) is also included.
4. Verify that GET `/healthz` returns `ok`. On the dedicated phone number set the incoming voice webhook to `https://YOUR-HOST/voice`, method POST. A signed request returns [Conversation Relay TwiML](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay) pointing at `wss://YOUR-HOST/relay/`. Requests without a valid signature receive HTTP 403.
5. Call the number from an authorized test phone and follow the script above. Check both sides of the conversation and actual interruption timing. Keep the service running for the judging period if you submit the project. To retire it, remove or replace that number’s webhook before shutting down the service.

| Variable | Value |
| --- | --- |
| PUBLIC_ORIGIN | Public HTTPS origin, such as `https://dockline.example`, without a path or trailing slash |
| TWILIO_ACCOUNT_SID | Account SID for the incoming number |
| TWILIO_AUTH_TOKEN | Secret auth token for that account, used for [request validation](https://www.twilio.com/docs/usage/security) |
| TWILIO_NUMBER | Dedicated number in E.164 format, including the plus sign |
| HOST | Defaults to loopback. Use `0.0.0.0` in a container behind an HTTPS gateway |
| PORT | Defaults to 3000. A hosting platform may provide its own port |

## Scope and privacy

This is a single-process demo. The app keeps identifiers, tally state and a short event history in memory for up to three minutes per inbound call. It accepts up to 32 in-memory calls. A restart loses them. Speech recognition errors can lead to a misheard quantity or an extra check. Callers should listen for the latest number before confirming. The model handles a small set of English questions.

The server does not record audio, save complete transcripts, log callers or expose a public call log. Twilio and its speech providers process calls according to their service settings. Use synthetic examples and keep personal information out of the demo. Session limits do not cap provider charges. Configure usage monitoring separately.

[MIT license](LICENSE) · Copyright 2026 Blockwave Labs
