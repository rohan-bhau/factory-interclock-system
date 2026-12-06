import { Router, type NextFunction, type Request, type Response } from 'express';
import type { InterlockService } from '../../engine/interlockService.js';
import {
  controllerAckSchema,
  createJunctionSchema,
  historyQuerySchema,
  operatorCommandSchema,
  plcSimulationModeSchema,
  telemetryEventSchema,
} from '../validators/schemas.js';

function asyncHandler(
  handler: (req: Request, res: Response) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void handler(req, res).catch(next);
  };
}

export function createApiRouter(service: InterlockService): Router {
  const router = Router();

  router.get(
    '/health',
    asyncHandler(async (_req, res) => {
      const junctions = await service.listJunctions();
      res.status(200).json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        junctionCount: junctions.length,
      });
    }),
  );

  router.get(
    '/junctions',
    asyncHandler(async (_req, res) => {
      const junctions = await service.listJunctions();
      res.status(200).json({ data: junctions });
    }),
  );

  router.post(
    '/junctions',
    asyncHandler(async (req, res) => {
      const body = createJunctionSchema.parse(req.body);
      const created = await service.createJunction(body.code, body.name);
      res.status(201).json({ data: created });
    }),
  );

  router.get(
    '/junctions/:id',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? '');
      const detail = await service.getJunctionDetail(id);
      res.status(200).json({ data: detail });
    }),
  );

  router.get(
    '/junctions/:id/history',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? '');
      const query = historyQuerySchema.parse(req.query);
      const history = await service.getAuditHistory(id, {
        eventType: query.event_type,
        direction: query.direction,
        mode: query.mode,
        limit: query.limit,
      });
      res.status(200).json({ data: history });
    }),
  );

  router.post(
    '/junctions/:id/commands',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? '');
      const body = operatorCommandSchema.parse(req.body);
      const detail = await service.handleOperatorCommand(id, {
        command: body.command,
        direction: body.direction,
        operatorId: body.operator_id,
      });
      res.status(200).json({ data: detail });
    }),
  );

  router.post(
    '/junctions/:id/recover',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? '');
      const detail = await service.initiateSafeRecovery(
        id,
        'Operator initiated safe ALL_RED controller recovery',
      );
      res.status(200).json({ data: detail });
    }),
  );

  router.post(
    '/junctions/:id/controller-mode',
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? '');
      const body = plcSimulationModeSchema.parse(req.body);
      const detail = await service.setPlcSimulationMode(
        id,
        body.mode,
        body.delay_ms,
      );
      res.status(200).json({ data: detail });
    }),
  );

  router.post(
    '/telemetry/events',
    asyncHandler(async (req, res) => {
      const body = telemetryEventSchema.parse(req.body);
      const result = await service.ingestTelemetry({
        eventId: body.event_id,
        junctionId: body.junction_id,
        vehicleId: body.vehicle_id,
        vehicleType: body.vehicle_type,
        eventType: body.event_type,
        direction: body.direction,
        sequenceNo: body.sequence_no,
        timestamp: body.timestamp,
      });

      const statusCode = result.outcome.status === 'ACCEPTED' ? 202 : 200;
      res.status(statusCode).json({
        data: {
          status: result.outcome.status,
          reason: result.outcome.reason ?? null,
          junction: result.detail,
        },
      });
    }),
  );

  router.post(
    '/controller/ack',
    asyncHandler(async (req, res) => {
      const body = controllerAckSchema.parse(req.body);
      const result = await service.processControllerAck({
        commandId: body.command_id,
        status: body.status,
        acknowledgedPhase: body.acknowledged_phase,
        delayMs: body.delay_ms,
        reason: body.reason,
      });
      res.status(200).json({
        data: {
          result: result.result,
          reason: result.reason ?? null,
          junction: result.detail,
        },
      });
    }),
  );

  return router;
}
