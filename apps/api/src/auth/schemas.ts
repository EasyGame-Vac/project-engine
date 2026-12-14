import { z } from 'zod';
import { ROLES } from './types.js';

export const loginSchema = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(200),
  })
  .strict();

export const createUserSchema = z
  .object({
    username: z.string().min(3).max(32),
    password: z.string().min(10).max(200),
    displayName: z.string().min(1).max(100).optional(),
    role: z.enum(ROLES).optional(),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
