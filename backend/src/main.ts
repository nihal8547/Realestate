import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard, AuthService, Public } from './auth/auth.js';
import { migrate, pool } from './db/db.js';
import { DocumentsController } from './documents/documents.controller.js';
import { ErrorFilter } from './errors.filter.js';
import { InsightsController } from './insights/insights.controller.js';
import { ResourceController } from './resources/resource.controller.js';
import { ResourceService } from './resources/resource.service.js';
import { AutomationController } from './whatsapp/automation.controller.js';
import { WhatsappService } from './whatsapp/whatsapp.service.js';

@Controller('health')
class HealthController {
  @Public() @Get() async health() { await pool.query('SELECT 1'); return { ok: true }; }
}

@Module({
  controllers: [HealthController, AuthController, ResourceController, DocumentsController, InsightsController, AutomationController],
  providers: [AuthService, ResourceService, WhatsappService, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_FILTER, useClass: ErrorFilter }],
})
class AppModule {}

const key = process.env.AUTOMATION_KEY ?? '';
if (key.length < 24) throw new Error('AUTOMATION_KEY must be at least 24 characters. Make one with: openssl rand -hex 32');
await migrate();
const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
app.useBodyParser('json', { limit: '12mb' }); // photos arrive as base64
app.disable('x-powered-by');
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.enableShutdownHooks();
const port = Number(process.env.PORT) || 4000;
await app.listen(port);
console.log(`Backend is running on port ${port}`);
