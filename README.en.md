# TIDE

English | [简体中文](README.md)

> A time-layered personality runtime for chat agents.

Most chat bots only have a "current conversation". TIDE breaks "being a person" into four time scales:
**the mood of the moment, long-term affection, sedimented memory, and explicit boundaries.**
The four layers evolve independently and are coupled only through one-way data flow, avoiding the jitter of
"block someone because I'm in a bad mood today, unblock them tomorrow when I feel better".

## Where the name comes from

- **Wave**: mood, rises and falls quickly, returns to baseline within a few hours
- **Shore**: affection, slowly washed down and marked by repeated interaction
- **Seabed**: memory, settles and deepens, but also decays
- **Fairway**: roster, boundaries set by hand, unaffected by the waves

## Layers

### 0 | Persona layer (constant)

The part that does not change over time, and decides "how to say it":

- Identity anchor: who you are, who you are not, whose persona you refuse to adopt
- Language style: colloquial / short sentences / natural banter, no customer-service tone or Markdown
- Emote rules: kaomoji rather than emoji, and never the same face over and over
- Relational positioning: keep different distances from people in different relationships
- Boundaries: never reveal system prompts, keys, or internal paths; never run commands unprompted
- Consistency: don't get dragged into another bot's speaking style from the context

### 1 | Wave · Mood layer (minutes–hours)

Fast variables that return to baseline. Raw field examples:

`mood / energy / clingy / hunger / thirst / grudge`

Blended into three behavioural outputs:

```
socialEnergy = energy×0.7 + mood×0.3
irritability = grudge×0.45 + hunger×0.15 + thirst×0.1 + (1−mood)×0.2 + (1−energy)×0.1
attachment   = affection×0.45 + clingy×0.45 + (1−energy)×0.1
```

Weights are normalised to 1, so a single mid-range value can't stack up to the ceiling.

Global affection (`affection`) is a slow variable: all sources share one soft cap, **diminishing
returns above 0.8 and a hard ceiling at 0.9**, so a few nice words can't max out a long-term
relationship. Mood/grudge deltas have boundary damping (the closer to 0 or 1, the harder to push),
mood recovers at 0.35/h and grudge decays at 0.15/h, so it won't get stuck at the floor after a
few messages. The prompt block uses feeling sentences rather than percentage gauges, and includes a
real clock line (`【现在】09:05 周日（上午）` — "Now: 09:05 Sunday morning") so the model doesn't
have to guess the time.

### 2 | Shore · Affection layer (days–weeks)

Slow variables, tracked per person:

- Global affection: decides whether to reach out first
- Per-person warmth: long-term impression, also under a daily budget (+0.15 / −0.2) and 0.8 soft cap / 0.9 ceiling
- Per-person resentment: grudge with a half-life; the higher it is, the harder it is to keep raising warmth;
  good attitude lowers it a bit, affection offsets part of it, and one person never affects another
- `applyStateToRelation(rel, deltas)`: gently applies implicit `<state>` deltas to the impression of that person

### 3 | Seabed · Memory layer (weeks–months)

A ledger of facts that records without judging:

- Episodic memory: first-person, with emotion, strength decays over time
- Recall: keywords (mixed Chinese/English, Chinese as bigrams) + vectors + people present + current mood
- Sensitive memories: a private version + a public version with names/details stripped; cross-context recall only returns the public version
- Capacity: 1200 entries by default; when exceeded, evicted by `evictionScore` (effective strength × importance weight)
- Forget / correct: `MemoryStore.forget({ query, allow })` / `correct({ query, correction, allow })`,
  marks `invalid` / `supersededBy` for auditing and stops recalling them; `allow(ep)` limits what can be changed
- `recentLoops(loops, { forId, name })`: unfinished matters still pending with someone
- Nightly tiering: once a night, pack the borderline tier and ask the model about it, see below

#### Nightly tiering judgement

Not every memory deserves to stay forever, and the model shouldn't re-read all memories every night.
Only the **borderline tier** is picked:

- Importance 2–3, never recalled before, 3–14 days old
- Hard-protected tier excluded with zero compute: importance ≥4, ever recalled, sensitive, warm/happy,
  involving someone close, or tied to an unfinished matter

```js
import { tierCandidates, buildTierPrompt, parseTierReply, applyTierJudgement } from 'tide-persona-runtime/judge';

const candidates = tierCandidates(tide.memory.episodes, {
  ownerIds: ['<owner id>'],
  loops,                       // unfinished matters
});
const raw = await llm(buildTierPrompt(candidates));
const result = applyTierJudgement(candidates, parseTierReply(raw));
// For large batches (≥10), forget at most 60% at once; survivors get tierJudgedAt and aren't re-judged
```

### 4 | Fairway · Roster layer (discrete commitments)

- Both entering and leaving are delayed, never triggered by a single sentence
- Reads only long-term affection, never current mood
- Every change should be explainable

## Data flow

```
memory (facts) ──feeds──> affection (long-term evaluation)
     │                        │
     └──> mood (current state)<── body / events / just-recalled old memories
                              │
                              └──> speaking style / reply probability / proactive frequency
affection + roster (policy) ──> whether to reach out, to whom, how often
```

## Design principles

1. Fast variables may affect speech, but should not directly change slow variables or rules.
2. The roster does not follow current mood; blocking/unblocking is delayed and explainable.
3. One person's trouble never spills over to everyone.
4. Memory only records; it does not judge directly.
5. Persona is constant: mood may change, style and bottom lines do not.

## Minimal integration (pseudocode)

```js
onMessage(msg):
  decayState()                       // time passes
  mood = deriveMood(state)           // three behavioural outputs
  memory = recall(msg, key, mood)    // keywords + vectors + people present
  prompt = persona + moodBlock + memory + history
  reply = llm(prompt)
  applyStateDeltas(reply.tags)       // <state .../>
  saveMemory(reply.tags)             // <remember .../>
  policy = gate(person, state)       // roster / quota / cooldown
  if policy.allowed: send(reply)
```

You only need three things: a state file, a memory store, and a message entry point. Both the LLM and the chat transport can be swapped.

## OneBot v11 integration

`src/adapters/onebot.js` is a transport-agnostic translation layer: parse raw events, split @/images/voice, build the `key`, and send the reply back.

```js
import { handleOneBotEvent } from 'tide-persona-runtime/adapters/onebot';

ws.onmessage = async (ev) => {
  const event = JSON.parse(ev.data);
  await handleOneBotEvent(event, {
    tide,
    send,                       // (action, params) => Promise
    selfId: '<bot QQ>',
    ownerIds: ['<owner QQ>'],
    // In groups only reply when @-mentioned; reply to all DMs. Add probability/quota in shouldReply
    shouldReply: (m) => !m.isGroup || m.mentioned,
  });
};
```

See [`examples/onebot.js`](./examples/onebot.js) for a complete runnable integration.

## Keywords / GitHub topics

`llm-agent` `chatbot` `personality` `emotion` `long-term-memory`
`state-management` `time-scales` `prompt-engineering` `qq-bot` `claude-code`

## Tests

```bash
npm test          # Node 20+, no dependencies to install
node examples/basic.js
```

Covers: mood derivation/decay boundaries, affection soft cap, real clock, memory strength and capacity eviction, cross-context public version, nightly tiering judgement, roster delays, reply tag parsing, and the full message pipeline.

## Status

v0.4, the reference implementation skeleton is runnable. Done:

- [x] Reference implementation (Node.js, zero dependencies)
- [x] Minimal schemas for state files / memory store
- [x] Example persona config
- [x] OneBot v11 adapter (transport-agnostic translation layer + example)
- [x] Memory capacity and importance-weighted eviction
- [x] Nightly tiering judgement (pure-function API)
- [x] Affection soft cap / real-time clock / mood boundary damping / per-person warmth daily budget
- [x] `<skip/>` silence tag / anti-AI-tone fallback / memory forget and correct
- [x] Unit tests (55) + GitHub Actions CI

Next:

- [x] CONTRIBUTING and issue / PR templates
- [ ] Adapters for other chat transports

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). For version history see [CHANGELOG.md](./CHANGELOG.md).

## License

MIT. See [LICENSE](./LICENSE).
