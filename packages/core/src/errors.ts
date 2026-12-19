/** 领域错误：所有可预期的业务拒绝都走这里，不用裸 Error。 */
export type ErrorCode =
  | 'NODE_NOT_FOUND'
  | 'PROJECT_MISMATCH'
  | 'INVALID_ARGUMENT'
  | 'INVALID_CONFIG'
  | 'INVALID_TRANSITION'
  | 'INVARIANT_VIOLATION'
  | 'CYCLE_DETECTED'
  | 'DEADLOCK_DETECTED'
  | 'DUPLICATE'
  | 'CHANGE_ALREADY_RECORDED'
  | 'VERSION_CONFLICT'
  | 'ACCEPTANCE_NOT_MET'
  | 'WORK_CONTRACT_DEVIATION'
  | 'WORK_LEASED'
  | 'WORK_LEASE_NOT_FOUND'
  | 'WORK_LEASE_NOT_OWNER'
  | 'REVIEW_REJECTED'
  | 'ROOT_CONSTRAINT'
  | 'APPROVAL_REQUIRED'
  | 'COMPLETION_POLICY_UNMET';

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: object = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details as Record<string, unknown>;
  }
}
