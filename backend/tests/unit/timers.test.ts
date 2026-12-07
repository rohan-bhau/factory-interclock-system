import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PlcControllerAdapter,
  type PlcResponseCallbackPayload,
} from '../../src/controller/plcAdapter.js';
import { phaseToSignals } from '../../src/domain/safety.js';
import type { InterlockService } from '../../src/engine/interlockService.js';
import { InterlockTimerLoop } from '../../src/engine/timerLoop.js';

describe('InterlockTimerLoop with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('invokes tickAllJunctions on schedule and skips overlapping ticks', async () => {
    let resolveFirstTick!: () => void;
    let callCount = 0;

    const mockService = {
      tickAllJunctions: vi.fn(() => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<void>((resolve) => {
            resolveFirstTick = resolve;
          });
        }
        return Promise.resolve();
      }),
    } as unknown as InterlockService;

    const loop = new InterlockTimerLoop(mockService, 200);
    loop.start();

    // First interval fires and stays in flight.
    await vi.advanceTimersByTimeAsync(200);
    expect(mockService.tickAllJunctions).toHaveBeenCalledTimes(1);

    // Next two intervals fire while first is still running -> must be skipped by re-entrancy guard.
    await vi.advanceTimersByTimeAsync(400);
    expect(mockService.tickAllJunctions).toHaveBeenCalledTimes(1);

    // Complete first tick -> subsequent interval executes normally.
    resolveFirstTick();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(mockService.tickAllJunctions).toHaveBeenCalledTimes(2);

    loop.stop();
    await vi.advanceTimersByTimeAsync(600);
    expect(mockService.tickAllJunctions).toHaveBeenCalledTimes(2);
  });
});

describe('PlcControllerAdapter simulation modes with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits AUTO_ACK, DELAYED_ACK, FORCE_NACK, and FORCE_OFFLINE callbacks asynchronously', async () => {
    const received: PlcResponseCallbackPayload[] = [];
    const plc = new PlcControllerAdapter({ autoAck: true, autoAckDelayMs: 150 });
    plc.setResponseHandler(async (payload) => {
      received.push(payload);
    });

    // AUTO_ACK
    plc.dispatchCommand({
      commandId: 'cmd-auto',
      junctionId: 'j-1',
      targetPhase: 'NS_GREEN',
      desiredSignals: phaseToSignals('NS_GREEN'),
    });
    await vi.advanceTimersByTimeAsync(149);
    expect(received).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(received[0]).toMatchObject({
      commandId: 'cmd-auto',
      status: 'ACK',
      acknowledgedPhase: 'NS_GREEN',
    });

    // DELAYED_ACK (enforces >= 500ms delay)
    plc.setJunctionMode('j-1', 'DELAYED_ACK', 750);
    plc.dispatchCommand({
      commandId: 'cmd-delayed',
      junctionId: 'j-1',
      targetPhase: 'NS_YELLOW',
      desiredSignals: phaseToSignals('NS_YELLOW'),
    });
    await vi.advanceTimersByTimeAsync(749);
    expect(received).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(received[1]).toMatchObject({
      commandId: 'cmd-delayed',
      status: 'DELAYED_ACK',
      acknowledgedPhase: 'NS_YELLOW',
    });

    // FORCE_NACK
    plc.setJunctionMode('j-1', 'FORCE_NACK', 100);
    plc.dispatchCommand({
      commandId: 'cmd-nack',
      junctionId: 'j-1',
      targetPhase: 'ALL_RED',
      desiredSignals: phaseToSignals('ALL_RED'),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(received[2]).toMatchObject({
      commandId: 'cmd-nack',
      status: 'NACK',
    });

    // FORCE_OFFLINE
    plc.setJunctionMode('j-1', 'FORCE_OFFLINE', 100);
    plc.dispatchCommand({
      commandId: 'cmd-offline',
      junctionId: 'j-1',
      targetPhase: 'ALL_RED',
      desiredSignals: phaseToSignals('ALL_RED'),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(received[3]).toMatchObject({
      commandId: 'cmd-offline',
      status: 'OFFLINE',
    });

    // MANUAL mode dispatches no automatic callback
    plc.setJunctionMode('j-1', 'MANUAL');
    plc.dispatchCommand({
      commandId: 'cmd-manual',
      junctionId: 'j-1',
      targetPhase: 'EW_GREEN',
      desiredSignals: phaseToSignals('EW_GREEN'),
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(received).toHaveLength(4);

    plc.dispose();
  });
});
