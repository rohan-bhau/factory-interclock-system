import { describe, expect, it } from 'vitest';
import { JunctionActorManager } from '../../src/engine/junctionActor.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('JunctionActorManager', () => {
  it('serializes concurrent tasks for the same junction strictly in order', async () => {
    const actors = new JunctionActorManager();
    const order: string[] = [];

    await Promise.all([
      actors.enqueue('junction-a', async () => {
        order.push('start-1');
        await delay(30);
        order.push('end-1');
      }),
      actors.enqueue('junction-a', async () => {
        order.push('start-2');
        await delay(10);
        order.push('end-2');
      }),
      actors.enqueue('junction-a', async () => {
        order.push('start-3');
        order.push('end-3');
      }),
    ]);

    expect(order).toEqual([
      'start-1',
      'end-1',
      'start-2',
      'end-2',
      'start-3',
      'end-3',
    ]);
    expect(actors.getQueueDepth('junction-a')).toBe(0);
  });

  it('allows independent junctions to execute concurrently without blocking each other', async () => {
    const actors = new JunctionActorManager();
    const timeline: string[] = [];

    await Promise.all([
      actors.enqueue('junction-a', async () => {
        timeline.push('a-start');
        await delay(40);
        timeline.push('a-end');
      }),
      actors.enqueue('junction-b', async () => {
        timeline.push('b-start');
        await delay(5);
        timeline.push('b-end');
      }),
    ]);

    expect(timeline.indexOf('b-end')).toBeLessThan(timeline.indexOf('a-end'));
  });
});
