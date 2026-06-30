import { SetMetadata } from '@nestjs/common';

/**
 * `@Public()` 标记的 controller 方法走鉴权白名单。CurrentUserMiddleware 会按
 * 路径前缀比对(简单直接),decorator 本身仅用于代码自描述,**不**用 Reflector 在
 * middleware 里读取(middleware 拿不到 handler 元数据)。真正的白名单在
 * middleware 内的 PUBLIC_PATHS 列表中维护。
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
