import { z } from 'zod';

export const createVersionQaSchema = z.object({
  versionId: z.string().trim().min(1, '请选择版本').max(64),
  question: z.string().trim().min(1, '问题不能为空').max(500),
  answer: z.string().max(8000).default(''),
  relatedRef: z.string().trim().max(200).default(''),
  confirmed: z.boolean().default(false),
});

export const updateVersionQaSchema = createVersionQaSchema.partial();

export type CreateVersionQaInput = z.infer<typeof createVersionQaSchema>;
export type UpdateVersionQaInput = z.infer<typeof updateVersionQaSchema>;
