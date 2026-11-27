import test from 'node:test';
import assert from 'node:assert/strict';
import { createSerialQueue } from '../src/services/serialQueue.js';

test('concurrent read-modify-write operations preserve all guilds and unique ticket numbers', async () => {
  const queue = createSerialQueue();
  let persisted = JSON.stringify({ guilds: { a: { next: 1, tickets: [] }, b: { next: 1, tickets: [] } } });
  await Promise.all(Array.from({ length: 100 }, (_, i) => queue.run(async () => {
    const state = JSON.parse(persisted);
    const guild = state.guilds[i % 2 ? 'a' : 'b'];
    const number = guild.next++;
    await new Promise(resolve => setImmediate(resolve));
    guild.tickets.push(number);
    persisted = JSON.stringify(state);
  })));
  for (const guild of Object.values(JSON.parse(persisted).guilds)) {
    assert.equal(guild.next, 51);
    assert.equal(new Set(guild.tickets).size, 50);
  }
  assert.equal(queue.busy, false);
});

test('failed operation releases the queue and later jobs still execute', async () => {
  const queue = createSerialQueue();
  const failed = queue.run(async () => { throw new Error('Discord unavailable'); });
  assert.equal(queue.busy, true);
  const next = queue.run(() => 'completed');
  await assert.rejects(failed, /Discord unavailable/);
  assert.equal(await next, 'completed');
  assert.equal(queue.busy, false);
});
