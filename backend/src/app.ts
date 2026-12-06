import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { InterlockService } from './engine/interlockService.js';
import { errorHandler } from './transport/middleware/errorHandler.js';
import { createApiRouter } from './transport/routes/apiRouter.js';

export interface CreateAppOptions {
  service: InterlockService;
  corsOrigin: string;
}

export function createApp(options: CreateAppOptions): Express {
  const app = express();

  const allowedOrigins = options.corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins,
      methods: ['GET', 'POST', 'OPTIONS'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', createApiRouter(options.service));

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Requested endpoint does not exist',
      },
    });
  });

  app.use(errorHandler);
  return app;
}
