import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { loadConfig } from './config/env.js';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config),
    new FastifyAdapter({
      bodyLimit: 8 * 1024 * 1024,
      logger: { level: config.logLevel },
      // 由网关转发时取真实客户端地址
      trustProxy: true,
    }),
    { bufferLogs: true },
  );

  app.enableCors({
    origin: config.corsOrigins === true ? true : config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  app.enableShutdownHooks();

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('project-engine API')
      .setDescription('研发中台：命令式写入 + 派生读模型')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build(),
  );
  app.getHttpAdapter().getInstance().get('/openapi.json', async () => document);

  await app.listen({ host: config.host, port: config.port });
  logger.log(`API listening on http://${config.host}:${config.port}（store=mysql）`);
}

void bootstrap();
