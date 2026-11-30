import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { ContentsService } from './contents.service.js';
import { CategoriesService } from '../categories/categories.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Role } from '../common/role.enum.js';
import { AuthUser } from '../common/guards/roles.guard.js';

const admin: AuthUser = { userId: 'u1', username: 'admin', role: Role.Admin };

function createService() {
  const qb = {
    leftJoinAndSelect: vi.fn(() => qb),
    andWhere: vi.fn(() => qb),
    orderBy: vi.fn(() => qb),
    skip: vi.fn(() => qb),
    take: vi.fn(() => qb),
    getManyAndCount: vi.fn(async () => [[], 0]),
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

describe('ContentsService.findAll — filtros especiales', () => {
  it('filtra los documentos sin categoría sin comparar contra un uuid', async () => {
    const { service, qb } = createService();

    await service.findAll({ category: 'none' }, admin);

    expect(qb.andWhere).toHaveBeenCalledWith('content.categoryId IS NULL');
  });

  it('filtra los documentos sin área sin comparar contra un uuid', async () => {
    const { service, qb } = createService();

    await service.findAll({ area: 'none' }, admin);

    expect(qb.andWhere).toHaveBeenCalledWith('content.areaId IS NULL');
  });

  it('usa igualdad cuando el filtro es un id', async () => {
    const { service, qb } = createService();

    await service.findAll({ category: 'cat-1' }, admin);

    expect(qb.andWhere).toHaveBeenCalledWith('content.categoryId = :category', {
      category: 'cat-1',
    });
  });
});
