import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { Ball } from './models/Ball.js';
import { ChatMessage } from './models/ChatMessage.js';
import { Commentary } from './models/Commentary.js';
import { Match } from './models/Match.js';
import { Prediction } from './models/Prediction.js';
import { PushSubscription } from './models/PushSubscription.js';
import { User } from './models/User.js';
import { WicketNotification } from './models/WicketNotification.js';
import { ensureDemoMatch } from './services/matchService.js';
import { reconcilePendingPredictions } from './services/predictionService.js';
import { matchSimulator } from './simulator/matchSimulator.js';
import { liveHub } from './websocket/liveHub.js';

export async function startServer(): Promise<http.Server | undefined> {
  if (!env.JWT_SECRET) {
    console.error('JWT_SECRET is not configured. Set a strong secret in your root .env file.');
    process.exit(1);
    return undefined;
  }

  try {
    await connectDatabase();
    await User.init();
    await Match.init();
    await Ball.init();
    await Prediction.init();
    await Commentary.init();
    await ChatMessage.init();
    await PushSubscription.init();
    await WicketNotification.init();
    await ensureDemoMatch();
    await reconcilePendingPredictions();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Server initialization failed');
    process.exit(1);
    return undefined;
  }

  const server = http.createServer(app);
  liveHub.attach(server);

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(`HTTP server failed to start on port ${env.PORT}:`, error.message);
    process.exit(1);
  });

  try {
    await matchSimulator.start('demo');
  } catch (error) {
    console.error(
      'Failed to start demo simulator:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    await liveHub.close();
    await disconnectDatabase();
    process.exit(1);
    return undefined;
  }

  let reconcileInFlight = false;
  const reconcileTimer = setInterval(() => {
    if (reconcileInFlight) {
      return;
    }
    reconcileInFlight = true;
    void reconcilePendingPredictions()
      .catch((error) => {
        console.error(
          'Prediction reconciliation failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      })
      .finally(() => {
        reconcileInFlight = false;
      });
  }, 10_000);

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (signal: string) => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      clearInterval(reconcileTimer);
      await matchSimulator.stopAll();
      await liveHub.close();
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      });
      await disconnectDatabase();
    })();
    return shutdownPromise;
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  server.listen(env.PORT, () => {
    console.log(`Server listening on http://localhost:${env.PORT}`);
  });

  return server;
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  void startServer();
}
