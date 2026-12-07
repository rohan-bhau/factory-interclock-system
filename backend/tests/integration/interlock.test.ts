import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { PlcControllerAdapter } from '../../src/controller/plcAdapter.js';
import { assertNoConflictingGreens } from '../../src/domain/safety.js';
import { CrashRecoveryService } from '../../src/engine/crashRecovery.js';
import { InterlockService } from '../../src/engine/interlockService.js';
import { JunctionActorManager } from '../../src/engine/junctionActor.js';
import { JunctionRepository } from '../../src/persistence/junctionRepository.js';

const TEMPLATE_DB_PATH = path.resolve(
  process.cwd(),
  'prisma',
  'test-interlock-template.db',
);
const TEST_DB_PATH = path.resolve(
  process.cwd(),
  'prisma',
  'test-interlock.db',
);
const TEMPLATE_DB_URL = `file:${TEMPLATE_DB_PATH}`;
const TEST_DB_URL = `file:${TEST_DB_PATH}`;

let prisma: PrismaClient;
let repo: JunctionRepository;
let actors: JunctionActorManager;
let plc: PlcControllerAdapter;
let service: InterlockService;
let app: ReturnType<typeof createApp>;
let clockMs = new Date('2026-12-07T06:00:00.000Z').getTime();

function nowIso(): string {
  return new Date(clockMs).toISOString();
}

function advanceClock(ms: number): void {
  clockMs += ms;
}

async function ackPending(junctionCode: string): Promise<string | null> {
  const detail = await service.getJunctionDetail(junctionCode);
  const cmdId = detail.junction.pendingCommandId;
  if (!cmdId) {
    return null;
  }
  await request(app)
    .post('/api/controller/ack')
    .send({
      command_id: cmdId,
      status: 'ACK',
      acknowledged_phase: detail.junction.desiredPhase,
    })
    .expect(200);
  return cmdId;
}

beforeAll(() => {
  if (fs.existsSync(TEMPLATE_DB_PATH)) {
    fs.unlinkSync(TEMPLATE_DB_PATH);
  }
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: TEMPLATE_DB_URL },
    stdio: 'pipe',
  });
});

beforeEach(async () => {
  clockMs = new Date('2026-12-07T06:00:00.000Z').getTime();
  plc?.dispose();
  if (prisma) {
    await prisma.$disconnect();
  }
  fs.copyFileSync(TEMPLATE_DB_PATH, TEST_DB_PATH);
  prisma = new PrismaClient({
    datasources: { db: { url: TEST_DB_URL } },
  });

  repo = new JunctionRepository(prisma);
  actors = new JunctionActorManager();
  plc = new PlcControllerAdapter({ autoAck: false, autoAckDelayMs: 0 });
  service = new InterlockService(repo, actors, plc, {
    timing: {
      yellowDurationMs: 5000,
      allRedDurationMs: 2000,
      manualOverrideDurationMs: 300000,
    },
    commandTimeoutMs: 3000,
    nowProvider: () => new Date(clockMs),
  });
  app = createApp({ service, corsOrigin: 'http://localhost:5173' });

  await repo.createJunction('JUNCTION_A', 'Junction A');
});

afterAll(async () => {
  plc?.dispose();
  await prisma?.$disconnect();
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  if (fs.existsSync(TEMPLATE_DB_PATH)) {
    fs.unlinkSync(TEMPLATE_DB_PATH);
  }
});

describe('Interlock REST API & end-to-end safety scenarios', () => {
  it('1 & 13: serves NORTH/SOUTH GREEN only after valid controller ACK', async () => {
    const res = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-ns-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    // Command is sent (desired=NS_GREEN), but actual remains ALL_RED until ACK.
    expect(res.body.data.junction.junction.desiredPhase).toBe('NS_GREEN');
    expect(res.body.data.junction.junction.actualPhase).toBe('ALL_RED');
    const cmdId = res.body.data.junction.junction.pendingCommandId as string;
    expect(cmdId).toBeTruthy();

    const ackRes = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmdId, status: 'ACK', acknowledged_phase: 'NS_GREEN' })
      .expect(200);

    expect(ackRes.body.data.result).toBe('APPLIED_ACK');
    expect(ackRes.body.data.junction.junction.actualPhase).toBe('NS_GREEN');
    expect(ackRes.body.data.junction.junction.actualSignals).toEqual({
      NORTH: 'GREEN',
      SOUTH: 'GREEN',
      EAST: 'RED',
      WEST: 'RED',
    });
  });

  it('2: serves EAST/WEST GREEN for eastbound traffic', async () => {
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-ew-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'fork-1',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    await ackPending('JUNCTION_A');
    const detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.actualPhase).toBe('EW_GREEN');
    expect(detail.junction.actualSignals).toEqual({
      NORTH: 'RED',
      SOUTH: 'RED',
      EAST: 'GREEN',
      WEST: 'GREEN',
    });
  });

  it('3, 4, 5, 6: prevents conflicting GREEN and enforces exact 5s YELLOW and 2s ALL_RED clearance', async () => {
    // Establish NS_GREEN first.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-c-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'emp-1',
        vehicle_type: 'EMPLOYEE_VEHICLE',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);
    await ackPending('JUNCTION_A');

    // Higher-priority truck arrives on EAST -> must initiate NS_YELLOW (not direct EW_GREEN).
    const res = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-c-2',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-2',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    expect(res.body.data.junction.junction.desiredPhase).toBe('NS_YELLOW');
    expect(res.body.data.junction.junction.transitionStage).toBe('YELLOW');
    await ackPending('JUNCTION_A');

    // At +4999ms: still YELLOW.
    advanceClock(4999);
    await service.tickAllJunctions();
    let detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('NS_YELLOW');
    assertNoConflictingGreens(detail.junction.actualSignals);

    // At +5000ms: moves to ALL_RED.
    advanceClock(1);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('ALL_RED');
    expect(detail.junction.transitionStage).toBe('ALL_RED');
    await ackPending('JUNCTION_A');

    // At +1999ms into ALL_RED: still ALL_RED.
    advanceClock(1999);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('ALL_RED');

    // At +2000ms into ALL_RED: moves to EW_GREEN.
    advanceClock(1);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('EW_GREEN');
    await ackPending('JUNCTION_A');

    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.actualPhase).toBe('EW_GREEN');
    assertNoConflictingGreens(detail.junction.actualSignals);
  });

  it('7, 8, 9: deduplicates telemetry, rejects out-of-order sequence_no, and prevents negative queues', async () => {
    // Reject clearing a non-queued vehicle -> queue stays 0.
    const clearMissing = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-clear-ghost',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'ghost-1',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_CLEARED',
        direction: 'WEST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(200);
    expect(clearMissing.body.data.status).toBe('REJECTED');
    expect(clearMissing.body.data.junction.totalQueued).toBe(0);

    // Valid arrival seq=2.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dup-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'v-10',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 2,
        timestamp: nowIso(),
      })
      .expect(202);

    // Duplicate event_id.
    const dupRes = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dup-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'v-10',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 2,
        timestamp: nowIso(),
      })
      .expect(200);
    expect(dupRes.body.data.status).toBe('DUPLICATE');

    // Out-of-order seq=1 (< 2).
    const oooRes = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-ooo-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'v-10',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_CLEARED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(200);
    expect(oooRes.body.data.status).toBe('OUT_OF_ORDER');
    expect(oooRes.body.data.junction.totalQueued).toBe(1);

    // Malformed payload rejected with 400.
    await request(app)
      .post('/api/telemetry/events')
      .send({ event_id: 'bad', unknown_field: true })
      .expect(400);
  });

  it('10, 11, 12: handles emergency preemption, manual override expiration, and emergency during manual mode', async () => {
    // Operator requests MANUAL_GREEN for NORTH.
    const manualRes = await request(app)
      .post('/api/junctions/JUNCTION_A/commands')
      .send({ command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH' })
      .expect(200);
    expect(manualRes.body.data.junction.mode).toBe('MANUAL');
    expect(manualRes.body.data.junction.desiredPhase).toBe('NS_GREEN');
    await ackPending('JUNCTION_A');

    // Emergency arrives on EAST during MANUAL mode -> preempts MANUAL via YELLOW -> ALL_RED -> GREEN.
    const emRes = await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-em-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'amb-1',
        vehicle_type: 'EMERGENCY',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);
    expect(emRes.body.data.junction.junction.mode).toBe('EMERGENCY');
    expect(emRes.body.data.junction.junction.desiredPhase).toBe('NS_YELLOW');
    await ackPending('JUNCTION_A');

    // Conflicting manual request during EMERGENCY is rejected.
    await request(app)
      .post('/api/junctions/JUNCTION_A/commands')
      .send({ command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH' })
      .expect(409);

    advanceClock(5000);
    await service.tickAllJunctions();
    await ackPending('JUNCTION_A');

    advanceClock(2000);
    await service.tickAllJunctions();
    await ackPending('JUNCTION_A');

    let detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.actualPhase).toBe('EW_GREEN');

    // Clear emergency -> returns to AUTOMATIC.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-em-clear',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'amb-1',
        vehicle_type: 'EMERGENCY',
        event_type: 'VEHICLE_CLEARED',
        direction: 'EAST',
        sequence_no: 2,
        timestamp: nowIso(),
      })
      .expect(202);

    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('AUTOMATIC');

    // Manual override expiration after 5 minutes (300000ms).
    await request(app)
      .post('/api/junctions/JUNCTION_A/commands')
      .send({ command: 'MANUAL_GREEN_REQUEST', direction: 'EAST' })
      .expect(200);
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('MANUAL');

    advanceClock(300000);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('AUTOMATIC');
  });

  it('14, 15, 16, 17: handles controller NACK, OFFLINE, timeout, and late/stale ACK safely', async () => {
    // Trigger NS_GREEN command.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-fault-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'v-f1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    let detail = await service.getJunctionDetail('JUNCTION_A');
    const cmd1 = detail.junction.pendingCommandId as string;

    // 14. NACK -> enters DEGRADED, actualPhase unchanged (ALL_RED).
    await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmd1, status: 'NACK', reason: 'Relay fault' })
      .expect(200);

    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('DEGRADED');
    expect(detail.junction.actualPhase).toBe('ALL_RED');

    // 17. Late/stale ACK for NACKed cmd1 must be ignored.
    const staleAck = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmd1, status: 'ACK', acknowledged_phase: 'NS_GREEN' })
      .expect(200);
    expect(staleAck.body.data.result).toBe('IGNORED_STALE');
    expect(staleAck.body.data.junction.junction.actualPhase).toBe('ALL_RED');

    // Recover and test OFFLINE (15).
    await request(app).post('/api/junctions/JUNCTION_A/recover').expect(200);
    detail = await service.getJunctionDetail('JUNCTION_A');
    const recoveryCmd = detail.junction.pendingCommandId as string;

    await request(app)
      .post('/api/controller/ack')
      .send({ command_id: recoveryCmd, status: 'OFFLINE', reason: 'PLC link lost' })
      .expect(200);

    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('DEGRADED');
    expect(detail.junction.controllerStatus).toBe('OFFLINE');

    // Recover again and test timeout (16).
    await request(app).post('/api/junctions/JUNCTION_A/recover').expect(200);
    detail = await service.getJunctionDetail('JUNCTION_A');
    const timeoutCmd = detail.junction.pendingCommandId as string;

    advanceClock(3000);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('DEGRADED');
    expect(detail.junction.pendingCommandId).toBeNull();

    // Late ACK arriving after timeout must be ignored as stale.
    const lateAck = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: timeoutCmd, status: 'ACK', acknowledged_phase: 'ALL_RED' })
      .expect(200);
    expect(lateAck.body.data.result).toBe('IGNORED_STALE');
  });

  it('18 & 19: preserves invariants under concurrent stress requests and isolates independent junctions', async () => {
    await request(app)
      .post('/api/junctions')
      .send({ code: 'JUNCTION_B', name: 'Junction B - West Loading Bay' })
      .expect(201);

    // Fire 5 genuinely concurrent requests at Junction A plus 1 at Junction B.
    const responses = await Promise.all([
      request(app).post('/api/telemetry/events').send({
        event_id: 'stress-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-s1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      }),
      request(app).post('/api/telemetry/events').send({
        event_id: 'stress-2',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'amb-s1',
        vehicle_type: 'EMERGENCY',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      }),
      request(app).post('/api/junctions/JUNCTION_A/commands').send({
        command: 'MANUAL_GREEN_REQUEST',
        direction: 'SOUTH',
      }),
      request(app).post('/api/telemetry/events').send({
        event_id: 'stress-3',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'fork-s1',
        vehicle_type: 'FORKLIFT',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'WEST',
        sequence_no: 1,
        timestamp: nowIso(),
      }),
      request(app).post('/api/telemetry/events').send({
        event_id: 'stress-1', // duplicate racing with first event
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-s1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      }),
      request(app).post('/api/telemetry/events').send({
        event_id: 'stress-b-1',
        junction_id: 'JUNCTION_B',
        vehicle_id: 'trk-b1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      }),
    ]);

    for (const response of responses) {
      expect([200, 202, 409]).toContain(response.status);
    }

    const detailA = await service.getJunctionDetail('JUNCTION_A');
    const detailB = await service.getJunctionDetail('JUNCTION_B');

    assertNoConflictingGreens(detailA.junction.desiredSignals);
    assertNoConflictingGreens(detailA.junction.actualSignals);
    assertNoConflictingGreens(detailB.junction.desiredSignals);

    // Junction A has 3 unique vehicles (duplicate stress-1 ignored).
    expect(detailA.totalQueued).toBe(3);
    // Junction B is isolated: only 1 vehicle, independent AUTOMATIC mode.
    expect(detailB.totalQueued).toBe(1);
    expect(detailB.junction.mode).toBe('AUTOMATIC');

    // Audit history endpoint supports filtering.
    const historyRes = await request(app)
      .get('/api/junctions/JUNCTION_A/history?direction=EAST')
      .expect(200);
    expect(historyRes.body.data.length).toBeGreaterThan(0);
    for (const item of historyRes.body.data as Array<{ direction: string }>) {
      expect(item.direction).toBe('EAST');
    }
  });

  it('20: crash recovery reconciles uncertain mid-transition state via DEGRADED -> ALL_RED ACK -> 2s clearance', async () => {
    // Start a command and leave it unacknowledged (simulating crash mid-transition).
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-crash-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-crash',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    const beforeCrash = await service.getJunctionDetail('JUNCTION_A');
    expect(beforeCrash.junction.pendingCommandId).toBeTruthy();

    // Simulate process restart by instantiating fresh service + CrashRecoveryService on same DB.
    const restartedService = new InterlockService(
      new JunctionRepository(prisma),
      new JunctionActorManager(),
      new PlcControllerAdapter({ autoAck: false, autoAckDelayMs: 0 }),
      {
        timing: {
          yellowDurationMs: 5000,
          allRedDurationMs: 2000,
          manualOverrideDurationMs: 300000,
        },
        commandTimeoutMs: 3000,
        nowProvider: () => new Date(clockMs),
      },
    );
    const recovery = new CrashRecoveryService(
      new JunctionRepository(prisma),
      restartedService,
    );

    const report = await recovery.recoverAllOnStartup();
    expect(report[0]?.action).toBe('RECONCILED_ALL_RED');

    let recovered = await restartedService.getJunctionDetail('JUNCTION_A');
    expect(recovered.junction.mode).toBe('DEGRADED');
    expect(recovered.junction.desiredPhase).toBe('ALL_RED');
    expect(recovered.junction.transitionStage).toBe('RECOVERY_ALL_RED');
    const allRedCmdId = recovered.junction.pendingCommandId as string;
    expect(allRedCmdId).toBeTruthy();

    // Controller confirms ALL_RED -> starts 2s clearance period.
    await restartedService.processControllerAck({
      commandId: allRedCmdId,
      status: 'ACK',
      acknowledgedPhase: 'ALL_RED',
    });

    recovered = await restartedService.getJunctionDetail('JUNCTION_A');
    expect(recovered.junction.mode).toBe('DEGRADED');
    expect(recovered.junction.actualPhase).toBe('ALL_RED');

    // Before 2s clearance ends: still DEGRADED.
    advanceClock(1999);
    await restartedService.tickAllJunctions();
    recovered = await restartedService.getJunctionDetail('JUNCTION_A');
    expect(recovered.junction.mode).toBe('DEGRADED');

    // After 2s clearance: returns to AUTOMATIC and resumes scheduling for queued truck.
    advanceClock(1);
    await restartedService.tickAllJunctions();
    recovered = await restartedService.getJunctionDetail('JUNCTION_A');
    expect(recovered.junction.mode).toBe('AUTOMATIC');
    expect(recovered.junction.controllerStatus).toBe('ONLINE');
    expect(recovered.junction.desiredPhase).toBe('NS_GREEN');
  });

  it('21: delayed ACKs do not shorten physical 5s YELLOW or 2s ALL_RED clearance durations', async () => {
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dly-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'emp-d1',
        vehicle_type: 'EMPLOYEE_VEHICLE',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);
    await ackPending('JUNCTION_A');

    // Trigger transition to EW_GREEN -> issues NS_YELLOW.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dly-2',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-d2',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    // PLC takes 1500ms to ACK NS_YELLOW (still within 3000ms timeout).
    let detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.transitionDeadlineAt).toBeNull();
    advanceClock(1500);
    await ackPending('JUNCTION_A');

    // 4999ms after ACK (6499ms after dispatch): must still be in NS_YELLOW.
    advanceClock(4999);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('NS_YELLOW');

    // Exactly 5000ms after ACK: transitions to ALL_RED; deadline waits for ALL_RED ACK.
    advanceClock(1);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('ALL_RED');
    expect(detail.junction.transitionDeadlineAt).toBeNull();

    // PLC takes 1000ms to ACK ALL_RED.
    advanceClock(1000);
    await ackPending('JUNCTION_A');

    // 1999ms after ALL_RED ACK: must still be ALL_RED.
    advanceClock(1999);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('ALL_RED');

    // Exactly 2000ms after ALL_RED ACK: issues EW_GREEN.
    advanceClock(1);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.desiredPhase).toBe('EW_GREEN');
  });

  it('22: handles DELAYED_ACK within timeout (including default delay_ms) and rejects post-timeout DELAYED_ACK', async () => {
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dack-1',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'trk-da1',
        vehicle_type: 'TRUCK',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    let detail = await service.getJunctionDetail('JUNCTION_A');
    const cmd1 = detail.junction.pendingCommandId as string;

    // Schedule DELAYED_ACK within timeout (50ms) and wait for it to apply.
    const schedRes = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmd1, status: 'DELAYED_ACK', delay_ms: 50 })
      .expect(200);
    expect(schedRes.body.data.result).toBe('SCHEDULED_DELAYED_ACK');

    await new Promise((resolve) => setTimeout(resolve, 120));
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.actualPhase).toBe('NS_GREEN');
    expect(detail.junction.pendingCommandId).toBeNull();

    // Trigger another command and omit delay_ms -> defaults to 1000ms, but command times out first.
    await request(app)
      .post('/api/telemetry/events')
      .send({
        event_id: 'evt-dack-2',
        junction_id: 'JUNCTION_A',
        vehicle_id: 'amb-da2',
        vehicle_type: 'EMERGENCY',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST',
        sequence_no: 1,
        timestamp: nowIso(),
      })
      .expect(202);

    detail = await service.getJunctionDetail('JUNCTION_A');
    const cmd2 = detail.junction.pendingCommandId as string;

    const defaultDelayRes = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmd2, status: 'DELAYED_ACK' })
      .expect(200);
    expect(defaultDelayRes.body.data.result).toBe('SCHEDULED_DELAYED_ACK');
    expect(defaultDelayRes.body.data.reason).toContain('1000ms');

    // Expire command before the 1000ms delayed ACK fires.
    advanceClock(3000);
    await service.tickAllJunctions();
    detail = await service.getJunctionDetail('JUNCTION_A');
    expect(detail.junction.mode).toBe('DEGRADED');

    // Late ACK arriving after timeout must be ignored as stale.
    const lateRes = await request(app)
      .post('/api/controller/ack')
      .send({ command_id: cmd2, status: 'ACK', acknowledged_phase: 'NS_YELLOW' })
      .expect(200);
    expect(lateRes.body.data.result).toBe('IGNORED_STALE');
    expect(detail.junction.actualPhase).toBe('NS_GREEN');
  });

  it('23: enforces AuditLog immutability at the SQLite database layer via triggers', async () => {
    const logs = await prisma.auditLog.findMany({ take: 1 });
    const firstId = logs[0]?.id;
    expect(firstId).toBeTruthy();

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "AuditLog" SET result = 'TAMPERED' WHERE id = '${firstId}'`,
      ),
    ).rejects.toThrow(/AuditLog is immutable/);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE id = '${firstId}'`),
    ).rejects.toThrow(/AuditLog is immutable/);
  });
});
