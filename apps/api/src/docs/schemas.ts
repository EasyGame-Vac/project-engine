import { z } from 'zod';

/** local 只记录本地 md 路径（正文不入库）；remote 的正文存数据库。 */
export const createDevDocSchema = z
  .object({
    title: z.string().trim().min(1, '标题不能为空').max(200),
    kind: z.enum(['local', 'remote']),
    content: z.string().max(200000).optional(),
    url: z.string().trim().max(1000).optional(),
  })
  .refine(
    (value) =>
      value.kind === 'remote'
        ? (value.content ?? '').trim().length > 0
        : (value.url ?? '').trim().length > 0,
    { message: '远端文档必须填写正文，本地文档只需填写本地路径', path: ['kind'] },
  );

export const updateDevDocSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200).optional(),
  kind: z.enum(['local', 'remote']).optional(),
  content: z.string().max(200000).optional(),
  url: z.string().trim().max(1000).optional(),
});

export const scanDocsSchema = z.object({
  folder: z.string().trim().min(1, '请填写文件夹').max(1000),
});

export type CreateDevDocInput = z.infer<typeof createDevDocSchema>;
export type UpdateDevDocInput = z.infer<typeof updateDevDocSchema>;
export type ScanDocsInput = z.infer<typeof scanDocsSchema>;
