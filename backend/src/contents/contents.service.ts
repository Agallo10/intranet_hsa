import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { readFile, unlink } from 'node:fs/promises';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { Content } from './content.entity.js';
import { CreateContentInput, UpdateContentDto } from './dto/content.dto.js';
import {
  validateContentFile,
  validateFileSignature,
} from './content-validation.js';
import {
  DocumentHeaderFields,
  parseDocumentHeader,
} from './header-extraction.js';
import { extractPdfText } from './pdf-text.js';
import { extractDocxText } from './docx-text.js';
import { resolveUploadDir, resolveUploadPath } from '../common/storage.js';
import { Role } from '../common/role.enum.js';
import { AuthUser } from '../common/guards/roles.guard.js';
import { CategoriesService } from '../categories/categories.service.js';
import { Curso } from '../courses/curso.entity.js';
import { Category } from '../categories/category.entity.js';
import { Area } from '../areas/area.entity.js';
import { ContentType } from '../common/content-type.enum.js';
import { AuditService } from '../audit/audit.service.js';

export interface ListContentsQuery {
  q?: string;
  category?: string;
  area?: string;
  type?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
  scope?: 'mine';
}

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface ContentHeaderExtraction extends DocumentHeaderFields {
  supported: boolean;
  message: string | null;
}

export const toContentDto = (content: Content) => ({
  id: content.id,
  title: content.title,
  description: content.description,
  code: content.code,
  version: content.version,
  elaborationDate: content.elaborationDate,
  updateDate: content.updateDate,
  type: content.type,
  originalName: content.originalName,
  mimeType: content.mimeType,
  sizeBytes: content.sizeBytes,
  embedUrl: content.embedUrl,
  isPublished: content.isPublished,
  cursoId: content.cursoId,
  position: content.position,
  createdAt: content.createdAt,
  updatedAt: content.updatedAt,
  category: content.category
    ? {
        id: content.category.id,
        name: content.category.name,
        slug: content.category.slug,
      }
    : null,
  area: content.area
    ? {
        id: content.area.id,
        name: content.area.name,
        slug: content.area.slug,
      }
    : null,
  uploadedBy: content.uploadedBy
    ? { id: content.uploadedBy.id, fullName: content.uploadedBy.fullName }
    : null,
});

@Injectable()
export class ContentsService {
  private readonly uploadDir: string;
  private readonly config: ConfigService;

  constructor(
    @InjectRepository(Content)
    private readonly contentsRepository: Repository<Content>,
    config: ConfigService,
    private readonly categoriesService: CategoriesService,
    @InjectRepository(Curso)
    private readonly cursosRepository: Repository<Curso>,
    @InjectRepository(Area)
    private readonly areasRepository: Repository<Area>,
    private readonly auditService: AuditService,
  ) {
    this.config = config;
    this.uploadDir = resolveUploadDir(config.get<string>('UPLOAD_DIR'));
  }

  maxFileSizeBytes(): number {
    return Number(this.config.get('MAX_FILE_SIZE_MB') ?? 2048) * 1024 * 1024;
  }

  async create(
    input: CreateContentInput,
    file: Express.Multer.File | undefined,
    user: AuthUser,
  ): Promise<Content> {
    try {
      if (input.type === ContentType.Video && !file && !input.embedUrl) {
        throw new BadRequestException(
          'Un video requiere un archivo o una URL embebida',
        );
      }
      if (input.type === ContentType.Document && !file) {
        throw new BadRequestException('Debe adjuntar un archivo');
      }

      if (file) {
        validateContentFile(
          file.mimetype,
          input.type,
          file.size,
          this.maxFileSizeBytes(),
        );
        await validateFileSignature(file.path, file.mimetype);
      }

      if (input.categoryId) {
        await this.assertCategoryValid(input.categoryId);
      }
      if (input.areaId) {
        await this.assertAreaValid(input.areaId);
      }
      if (input.type === ContentType.Video) {
        if (!input.cursoId) {
          throw new BadRequestException(
            'Todo video debe pertenecer a un curso',
          );
        }
        await this.assertCursoValid(input.cursoId);
      }

      const content = this.contentsRepository.create({
        title: input.title,
        description: input.description ?? null,
        code: input.code ?? null,
        version: input.version ?? null,
        elaborationDate: this.normalizeDate(input.elaborationDate),
        updateDate: this.normalizeDate(input.updateDate),
        type: input.type,
        filePath: file ? file.filename : null,
        embedUrl: input.embedUrl ?? null,
        originalName: file ? file.originalname : null,
        mimeType: file ? file.mimetype : null,
        sizeBytes: file ? file.size : null,
        isPublished: input.isPublished,
        categoryId: input.categoryId ?? null,
        areaId: input.areaId ?? null,
        cursoId: input.cursoId ?? null,
        position: input.position ?? 0,
        uploadedById: user.userId,
      });

      const saved = await this.contentsRepository.save(content);
      return this.contentsRepository.findOneOrFail({
        where: { id: saved.id },
        relations: { category: true, area: true, uploadedBy: true },
      });
    } catch (err) {
      if (file) {
        await unlink(file.path).catch(() => undefined);
      }
      throw err;
    }
  }

  async findAll(query: ListContentsQuery, user: AuthUser) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));

    const qb = this.contentsRepository
      .createQueryBuilder('content')
      .leftJoinAndSelect('content.category', 'category')
      .leftJoinAndSelect('content.area', 'area')
      .leftJoinAndSelect('content.uploadedBy', 'uploadedBy');

    this.applyVisibility(qb, user);

    if (query.scope === 'mine') {
      qb.andWhere('content.uploadedById = :uploadedById', {
        uploadedById: user.userId,
      });
    }

    if (query.q) {
      qb.andWhere(
        '(content.title ILIKE :q OR content.description ILIKE :q)',
        { q: `%${query.q}%` },
      );
    }
    if (query.category) {
      if (query.category === 'none') {
        qb.andWhere('content.categoryId IS NULL');
      } else {
        qb.andWhere('content.categoryId = :category', {
          category: query.category,
        });
      }
    }
    if (query.area) {
      if (query.area === 'none') {
        qb.andWhere('content.areaId IS NULL');
      } else {
        qb.andWhere('content.areaId = :area', { area: query.area });
      }
    }
    if (query.type) {
      qb.andWhere('content.type = :type', { type: query.type });
    }
    if (query.from) {
      qb.andWhere('content.createdAt >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('content.createdAt <= :to', { to: new Date(query.to) });
    }

    const [items, total] = await qb
      .orderBy('content.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { items: items.map(toContentDto), total, page, limit };
  }

  async findOne(id: string, user: AuthUser): Promise<Content> {
    const content = await this.contentsRepository.findOne({
      where: { id },
      relations: { category: true, area: true, uploadedBy: true },
    });
    if (!content) {
      throw new NotFoundException('Contenido no encontrado');
    }
    const isReader =
      user.role === Role.Lector ||
      user.role === Role.Comunicador ||
      user.role === Role.GestorDocumental;
    if (
      isReader &&
      !content.isPublished &&
      content.uploadedById !== user.userId
    ) {
      throw new NotFoundException('Contenido no encontrado');
    }
    return content;
  }

  async update(
    id: string,
    dto: UpdateContentDto,
    user: AuthUser,
    file?: Express.Multer.File,
  ): Promise<Content> {
    try {
      const content = await this.findOne(id, user);
      this.assertCanModify(content, user);

      if (file) {
        if (
          content.type === ContentType.Video &&
          user.role === Role.GestorDocumental
        ) {
          throw new ForbiddenException(
            'El gestor documental solo puede subir documentos',
          );
        }
        validateContentFile(
          file.mimetype,
          content.type,
          file.size,
          this.maxFileSizeBytes(),
        );
        await validateFileSignature(file.path, file.mimetype);
      }

      if (dto.title !== undefined) content.title = dto.title;
      if (dto.description !== undefined) content.description = dto.description;
      if (dto.code !== undefined) content.code = dto.code;
      if (dto.version !== undefined) content.version = dto.version;
      if (dto.elaborationDate !== undefined)
        content.elaborationDate = this.normalizeDate(dto.elaborationDate);
      if (dto.updateDate !== undefined)
        content.updateDate = this.normalizeDate(dto.updateDate);
      if (dto.categoryId !== undefined) {
        if (dto.categoryId) {
          await this.assertCategoryValid(dto.categoryId);
          content.categoryId = dto.categoryId;
          // También se actualiza la relación cargada: si solo cambia la
          // columna, TypeORM guarda el id de la relación anterior.
          content.category = { id: dto.categoryId } as Category;
        } else {
          content.categoryId = null;
          content.category = null;
        }
      }
      if (dto.areaId !== undefined) {
        if (dto.areaId) {
          await this.assertAreaValid(dto.areaId);
          content.areaId = dto.areaId;
          content.area = { id: dto.areaId } as Area;
        } else {
          content.areaId = null;
          content.area = null;
        }
      }
      if (dto.isPublished !== undefined) content.isPublished = dto.isPublished;
      if (dto.position !== undefined) content.position = dto.position;

      const previousFilePath = file ? this.getFilePath(content) : null;
      if (file) {
        content.filePath = file.filename;
        content.originalName = file.originalname;
        content.mimeType = file.mimetype;
        content.sizeBytes = file.size;
        content.embedUrl = null;
      }

      const saved = await this.contentsRepository.save(content);

      if (previousFilePath) {
        await unlink(previousFilePath).catch(() => undefined);
      }

      return this.contentsRepository.findOneOrFail({
        where: { id: saved.id },
        relations: { category: true, area: true, uploadedBy: true },
      });
    } catch (err) {
      if (file) {
        await unlink(file.path).catch(() => undefined);
      }
      throw err;
    }
  }

  /**
   * Lee el encabezado de un documento recién subido para precargar sus
   * metadatos. Solo se soportan PDF con capa de texto; el archivo temporal se
   * elimina siempre, porque esta operación no lo guarda.
   */
  async extractHeaderMetadata(
    file: Express.Multer.File | undefined,
  ): Promise<ContentHeaderExtraction> {
    if (!file) {
      throw new BadRequestException('Debe adjuntar un archivo');
    }

    try {
      validateContentFile(
        file.mimetype,
        ContentType.Document,
        file.size,
        this.maxFileSizeBytes(),
      );

      const isPdf = file.mimetype === 'application/pdf';
      const isDocx = file.mimetype === DOCX_MIME;

      if (!isPdf && !isDocx) {
        return {
          supported: false,
          title: null,
          code: null,
          version: null,
          elaborationDate: null,
          updateDate: null,
          pageCount: null,
          message:
            'La lectura automática del encabezado solo está disponible para archivos PDF y Word (.docx)',
        };
      }

      await validateFileSignature(file.path, file.mimetype);

      const buffer = await readFile(file.path);
      let pages: string[];
      let totalPages: number | null = null;

      if (isPdf) {
        try {
          ({ pages, totalPages } = await extractPdfText(buffer));
        } catch {
          throw new BadRequestException('No se pudo leer el archivo PDF');
        }
      } else {
        try {
          pages = [await extractDocxText(buffer)];
        } catch {
          throw new BadRequestException('No se pudo leer el archivo Word');
        }
      }

      const fields = parseDocumentHeader(pages);
      const hasText = pages.some((page) => page.trim().length > 0);

      return {
        supported: true,
        ...fields,
        pageCount: fields.pageCount ?? totalPages,
        message: !hasText
          ? isPdf
            ? 'El PDF no tiene texto seleccionable (parece escaneado); completá los datos manualmente'
            : 'El documento no tiene texto legible; completá los datos manualmente'
          : fields.code || fields.title || fields.elaborationDate
            ? null
            : 'No se reconoció el encabezado del documento; completá los datos manualmente',
      };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  async remove(id: string, user: AuthUser): Promise<void> {
    const content = await this.findOne(id, user);
    this.assertCanModify(content, user);

    const fullPath = this.getFilePath(content);
    await this.contentsRepository.remove(content);
    if (fullPath) {
      await unlink(fullPath).catch(() => undefined);
    }

    await this.auditService
      .record({
        action: 'content.delete',
        userId: user.userId,
        username: user.username,
        details: `Documento/video "${content.title}" eliminado`,
      })
      .catch(() => undefined);
  }

  private applyVisibility(
    qb: SelectQueryBuilder<Content>,
    user: AuthUser,
  ): void {
    if (user.role === Role.Lector || user.role === Role.Comunicador) {
      qb.andWhere('content.isPublished = :published', { published: true });
    } else if (user.role === Role.GestorDocumental) {
      qb.andWhere(
        '(content.isPublished = :published OR content.uploadedById = :me)',
        { published: true, me: user.userId },
      );
    }
  }

  /**
   * Cuenta documentos agrupados por área o categoría, respetando las mismas
   * reglas de visibilidad que el listado. No trae documentos: solo totales.
   */
  async getGroupedCounts(
    query: ListContentsQuery & { groupBy: 'area' | 'category' },
    user: AuthUser,
  ): Promise<Array<{ id: string | null; name: string | null; total: number }>> {
    const isArea = query.groupBy === 'area';
    const column = isArea ? 'content.areaId' : 'content.categoryId';
    const alias = isArea ? 'area' : 'category';

    const qb = this.contentsRepository
      .createQueryBuilder('content')
      .leftJoin(isArea ? 'content.area' : 'content.category', alias)
      .select(column, 'id')
      .addSelect(`${alias}.name`, 'name')
      .addSelect('COUNT(*)', 'total')
      .groupBy(column)
      .addGroupBy(`${alias}.name`);

    this.applyVisibility(qb, user);

    if (query.q) {
      qb.andWhere(
        '(content.title ILIKE :q OR content.description ILIKE :q)',
        { q: `%${query.q}%` },
      );
    }
    if (query.category) {
      if (query.category === 'none') {
        qb.andWhere('content.categoryId IS NULL');
      } else {
        qb.andWhere('content.categoryId = :category', {
          category: query.category,
        });
      }
    }
    if (query.area) {
      if (query.area === 'none') {
        qb.andWhere('content.areaId IS NULL');
      } else {
        qb.andWhere('content.areaId = :area', { area: query.area });
      }
    }
    if (query.type) {
      qb.andWhere('content.type = :type', { type: query.type });
    }

    const rows = await qb.getRawMany<{
      id: string | null;
      name: string | null;
      total: string;
    }>();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      total: Number(row.total),
    }));
  }

  getFilePath(content: Content): string | null {
    if (!content.filePath) return null;
    return resolveUploadPath(this.uploadDir, content.filePath);
  }

  private assertCanModify(content: Content, user: AuthUser): void {
    const isOwner = content.uploadedById === user.userId;
    if (!isOwner && user.role !== Role.Admin) {
      throw new ForbiddenException(
        'Solo el autor o un administrador puede modificar este contenido',
      );
    }
  }

  private normalizeDate(value: string | null | undefined): string | null {
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException('Fecha inválida (formato YYYY-MM-DD)');
    }
    return value;
  }

  private async assertCategoryValid(categoryId: string): Promise<void> {
    const category = await this.categoriesService.findById(categoryId);
    if (!category || !category.isActive) {
      throw new BadRequestException('La categoría seleccionada no es válida');
    }
  }

  private async assertAreaValid(areaId: string): Promise<void> {
    const area = await this.areasRepository.findOne({
      where: { id: areaId, isActive: true },
    });
    if (!area) {
      throw new BadRequestException('El área seleccionada no es válida');
    }
  }

  private async assertCursoValid(cursoId: string): Promise<void> {
    const curso = await this.cursosRepository.findOne({ where: { id: cursoId } });
    if (!curso) {
      throw new BadRequestException('El curso seleccionado no es válido');
    }
  }

  async findByCourse(cursoId: string, role: Role): Promise<Content[]> {
    const qb = this.contentsRepository
      .createQueryBuilder('content')
      .leftJoinAndSelect('content.category', 'category')
      .leftJoinAndSelect('content.area', 'area')
      .leftJoinAndSelect('content.uploadedBy', 'uploadedBy')
      .where('content.cursoId = :cursoId', { cursoId });

    if (
      role === Role.Lector ||
      role === Role.Comunicador ||
      role === Role.GestorDocumental
    ) {
      qb.andWhere('content.isPublished = :published', { published: true });
    }

    return qb.orderBy('content.position', 'ASC').addOrderBy('content.createdAt', 'ASC').getMany();
  }
}
