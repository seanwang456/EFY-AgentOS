import { Injectable } from '@nestjs/common';
import type { Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import type { CurrentUser } from '../auth/types';

export interface AuditLogQueryInput {
  action?: string;
  from?: string;
  to?: string;
  userId?: string;
  targetType?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditLogItemDto {
  id: string;
  tenantId: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
  metadata: Prisma.JsonValue | null;
  createdAt: string;
}

export interface AuditLogPageDto {
  items: AuditLogItemDto[];
  total: number;
  page: number;
  pageSize: number;
  retentionDays: number;
}

const MAX_PAGE_SIZE = 500;
const DEFAULT_PAGE_SIZE = 50;

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async query(user: CurrentUser, input: AuditLogQueryInput): Promise<AuditLogPageDto> {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, input.pageSize ?? DEFAULT_PAGE_SIZE));

    const where: Prisma.AuditLogWhereInput = {
      tenantId: user.tenantId,
    };
    if (input.action) where.action = { contains: input.action };
    if (input.userId) where.userId = input.userId;
    if (input.targetType) where.targetType = input.targetType;
    if (input.from || input.to) {
      where.createdAt = {};
      if (input.from) (where.createdAt as Prisma.DateTimeFilter).gte = new Date(input.from);
      if (input.to) (where.createdAt as Prisma.DateTimeFilter).lte = new Date(input.to);
    }

    const [items, total, tenant] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.auditLog.count({ where }),
      this.prisma.tenant.findUnique({
        where: { id: user.tenantId },
        select: { auditRetentionDays: true },
      }),
    ]);

    return {
      items: items.map((row) => ({
        id: row.id,
        tenantId: row.tenantId,
        userId: row.userId,
        userName: row.user?.name ?? null,
        userEmail: row.user?.email ?? null,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        before: row.before,
        after: row.after,
        metadata: row.metadata,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
      page,
      pageSize,
      retentionDays: tenant?.auditRetentionDays ?? 90,
    };
  }

  async updateRetention(user: CurrentUser, days: number): Promise<{ auditRetentionDays: number }> {
    const beforeTenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { auditRetentionDays: true },
    });
    const updated = await this.prisma.tenant.update({
      where: { id: user.tenantId },
      data: { auditRetentionDays: days },
      select: { auditRetentionDays: true },
    });
    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'tenant.audit_retention_changed',
        targetType: 'Tenant',
        targetId: user.tenantId,
        before: { auditRetentionDays: beforeTenant?.auditRetentionDays ?? null },
        after: { auditRetentionDays: updated.auditRetentionDays },
      },
    });
    return updated;
  }
}
