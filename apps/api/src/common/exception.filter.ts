import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { DomainError } from '@project-engine/core';
import { StoreError } from '../projects/repository.js';

const STATUS_BY_DOMAIN_ERROR: Record<string, number> = {
  NODE_NOT_FOUND: 404,
  PROJECT_MISMATCH: 400,
  INVALID_ARGUMENT: 400,
  INVALID_CONFIG: 400,
  INVALID_TRANSITION: 400,
  INVARIANT_VIOLATION: 400,
  CYCLE_DETECTED: 400,
  DEADLOCK_DETECTED: 400,
  DUPLICATE: 409,
  VERSION_CONFLICT: 409,
  ACCEPTANCE_NOT_MET: 400,
  ROOT_CONSTRAINT: 400,
};

interface ReplyLike {
  status(code: number): { send(payload: unknown): void };
}

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('API');

  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<ReplyLike>();
    const { status, body } = this.toResponse(exception);
    if (status >= 500) this.logger.error(exception);
    reply.status(status).send(body);
  }

  private toResponse(exception: unknown): { status: number; body: ErrorBody } {
    if (exception instanceof DomainError) {
      return {
        status: STATUS_BY_DOMAIN_ERROR[exception.code] ?? 400,
        body: {
          error: {
            code: exception.code,
            message: exception.message,
            details: exception.details,
          },
        },
      };
    }

    if (exception instanceof StoreError) {
      return {
        status: exception.code === 'NOT_FOUND' ? 404 : 409,
        body: { error: { code: exception.code, message: exception.message } },
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      if (typeof response === 'string') {
        return { status, body: { error: { code: httpCode(status), message: response } } };
      }
      if (isRecord(response) && typeof response['code'] === 'string') {
        return {
          status,
          body: {
            error: {
              code: response['code'],
              message: typeof response['message'] === 'string' ? response['message'] : exception.message,
              details: isRecord(response['details']) ? response['details'] : undefined,
            },
          },
        };
      }
      const message =
        isRecord(response) && Array.isArray(response['message'])
          ? response['message'].join('; ')
          : exception.message;
      return { status, body: { error: { code: httpCode(status), message } } };
    }

    return {
      status: 500,
      body: { error: { code: 'INTERNAL', message: '服务器内部错误' } },
    };
  }
}

function httpCode(status: number): string {
  if (status === 400) return 'INVALID_ARGUMENT';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  return status >= 500 ? 'INTERNAL' : 'HTTP_ERROR';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
