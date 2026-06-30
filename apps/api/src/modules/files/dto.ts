import { z } from 'zod';

/* ---------- 请求 Zod ---------- */

export const UploadQuerySchema = z
  .object({
    workspaceId: z.string().min(1).max(64),
    relativePath: z.string().max(512).default(''),
  })
  .strict();

export const ListQuerySchema = z
  .object({
    workspaceId: z.string().min(1).max(64),
    path: z.string().max(512).default(''),
  })
  .strict();

/** 新建目录 · body */
export const MkdirBodySchema = z
  .object({
    workspaceId: z.string().min(1).max(64),
    /** 父目录相对路径(空=workspace 根) */
    parentPath: z.string().max(512).default(''),
    /** 目录名 · 不允许 / \ 和控制字符 */
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[^\\/\x00-\x1f]+$/, 'name 不能含 / \\ 或控制字符'),
  })
  .strict();

/** 重命名 / 移动 · body · fromPath/toPath 均为相对路径 */
export const RenameBodySchema = z
  .object({
    workspaceId: z.string().min(1).max(64),
    fromPath: z.string().min(1).max(512),
    toPath: z.string().min(1).max(512),
  })
  .strict();

export type UploadQuery = z.infer<typeof UploadQuerySchema>;
export type ListQuery = z.infer<typeof ListQuerySchema>;
export type MkdirBody = z.infer<typeof MkdirBodySchema>;
export type RenameBody = z.infer<typeof RenameBodySchema>;

/* ---------- 响应 DTO ----------
 * FileObjectDto / FileEntryDto / UploadResponseDto 类型本身在 @efy/shared,
 * 这里只提供 prisma row → DTO 的 mapper 类型签名(在 files.service 实现)。
 */
