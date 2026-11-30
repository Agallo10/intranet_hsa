import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { ContentsService } from './contents.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Role } from '../common/role.enum.js';
import { AuthUser } from '../common/guards/roles.guard.js';

const admin: AuthUser = { userId: 'u1', username: 'admin', role: Role.Admin };
const lector: AuthUser = { userId: 'u2', username: 'lector', role: Role.Lector };

function createService(rows: unknown[]) {
  const qb = {
    leftJoin: vi.fn(() => qb),
    select: vi.fn(() => qb),
    addSelect: vi.fn(() => qb),
    groupBy: vi.fn(() => qb),
    addGroupBy: vi.fn(() => qb),
    andWhere: vi.fn(() => qb),
    getRawMany: vi.fn(async () => rows),
  };
  const repository = { createQueryBuilder: vi.fn(() => qb) };
  const config = {
    get: (key: string) => (key === 'UPLOAD_DIR' ? '/tmp' : undefined),
  } as unknown as ConfigService;

  const service = new ContentsService(
    repository as never,
    config,
    {} as CategoriesService,
    {} as never,
    {} as never,
    {} as AuditService,
  );
  return { service, qb };
}

describe('ContentsService.getGroupedCounts', () => {
  it('devuelve los totales por área con números', async () => {
    const { service } = createService([
      { id: 'area-1', name: 'Calidad', total: '7' },
      { id: null, name: null, total: '2' },
    ]);

    await expect(
      service.getGroupedCounts({ groupBy: 'area' }, admin),
    ).resolves.toEqual([
      { id: 'area-1', name: 'Calidad', total: 7 },
      { id: null, name: null, total: 2 },
    ]);
  });

  it('aplica búsqueda, categoría y área como filtros', async () => {
    const { service, qb } = createService([]);

    await service.getGroupedCounts(
      { groupBy: 'category', q: 'manual', area: 'area-1' },
      admin,
    );

    expect(qb.andWhere).toHaveBeenCalledWith(
      '(content.title ILIKE :q OR content.description ILIKE :q)',
      { q: '%manual%' },
    );
    expect(qb.andWhere).toHaveBeenCalledWith('content.areaId = :area', {
      area: 'area-1',
    });
  });

  it('restringe a publicados para lectores', async () => {
    const { service, qb } = createService([]);

    await service.getGroupedCounts({ groupBy: 'area' }, lector);

    expect(qb.andWhere).toHaveBeenCalledWith('content.isPublished = :published', {
      published: true,
    });
  });
});
