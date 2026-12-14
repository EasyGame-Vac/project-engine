import { z } from 'zod';

export const createExperienceScenarioSchema = z.object({
  versionId: z.string().trim().min(1, '请选择版本').max(64),
  title: z.string().trim().min(1, '场景标题不能为空').max(200),
  description: z.string().max(4000),
  steps: z.array(z.string().trim().min(1).max(200)).max(50),
  goalRef: z.string().trim().max(64),
  goalId: z.string().trim().max(64).nullable().optional(),
  goalIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  systemIds: z.array(z.string().trim().min(1).max(64)).max(50),
});

export const updateExperienceScenarioSchema = createExperienceScenarioSchema.partial();

export type CreateExperienceScenarioInput = z.infer<typeof createExperienceScenarioSchema>;
export type UpdateExperienceScenarioInput = z.infer<typeof updateExperienceScenarioSchema>;
