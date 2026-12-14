import { z } from 'zod';

export const dataStructureCategorySchema = z.enum([
  'config',
  'save',
  'runtime',
  'protocol',
  'other',
]);

const fieldSchema = z.object({
  name: z.string().trim().min(1, '字段名不能为空').max(200),
  type: z.string().trim().min(1, '字段类型不能为空').max(200),
  note: z.string().max(1000),
});

export const createDataStructureSchema = z.object({
  category: dataStructureCategorySchema,
  name: z.string().trim().min(1, '结构名称不能为空').max(200),
  location: z.string().trim().max(500),
  description: z.string().max(4000),
  fields: z.array(fieldSchema).max(300),
});

export const updateDataStructureSchema = createDataStructureSchema.partial();

export type CreateDataStructureInput = z.infer<typeof createDataStructureSchema>;
export type UpdateDataStructureInput = z.infer<typeof updateDataStructureSchema>;
