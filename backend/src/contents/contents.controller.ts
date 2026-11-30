import { createReadStream, statSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ContentsService, toContentDto } from './contents.service.js';
import { UpdateContentDto } from './dto/content.dto.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { AuthUser } from '../common/guards/roles.guard.js';
import { Role } from '../common/role.enum.js';
import { ContentType } from '../common/content-type.enum.js';
import { extractToken, verifyFileAccess } from '../common/jwt.helper.js';

@Controller('contents')
export class ContentsController {
  constructor(
    private readonly contentsService: ContentsService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  async findAll(
    @Query()
    query: {
      q?: string;
      category?: string;
      area?: string;
      type?: string;
      from?: string;
      to?: string;
      page?: string;
      limit?: string;
      scope?: string;
    },
    @Req() req: { user: AuthUser },
  ) {
    if (query.type && !Object.values(ContentType).includes(query.type as ContentType)) {
      throw new BadRequestException('Tipo de contenido inválido');
    }
    return this.contentsService.findAll(
      {
        q: query.q,
        category: query.category,
        area: query.area,
        type: query.type,
        from: query.from,
        to: query.to,
        page: query.page ? Number(query.page) : undefined,
        limit: query.limit ? Number(query.limit) : undefined,
        scope: query.scope === 'mine' ? 'mine' : undefined,
      },
      req.user,
    );
  }

  @Post()
  @Roles(Role.Admin, Role.Editor, Role.GestorDocumental)
  @UseInterceptors(FileInterceptor('file'))
  async create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body()
    body: {
      title?: string;
      description?: string;
      code?: string;
      version?: string;
      elaborationDate?: string;
      updateDate?: string;
      type?: string;
      categoryId?: string;
      areaId?: string;
      cursoId?: string;
      position?: string;
      embedUrl?: string;
      isPublished?: string;
    },
    @Req() req: { user: AuthUser },
  ) {
    if (!body.title) {
      throw new BadRequestException('El título es obligatorio');
    }
    if (!body.type || !Object.values(ContentType).includes(body.type as ContentType)) {
      throw new BadRequestException('Tipo de contenido inválido');
    }
    if (
      req.user.role === Role.GestorDocumental &&
      body.type === ContentType.Video
    ) {
      if (file) {
        await unlink(file.path).catch(() => undefined);
      }
      throw new ForbiddenException(
        'El gestor documental solo puede subir documentos',
      );
    }
    if (!file && !body.embedUrl) {
      throw new BadRequestException(
        'Debe adjuntar un archivo o indicar una URL embebida',
      );
    }

    const content = await this.contentsService.create(
      {
        title: body.title,
        description: body.description,
        code: body.code || null,
        version: body.version || null,
        elaborationDate: body.elaborationDate || null,
        updateDate: body.updateDate || null,
        type: body.type as ContentType,
        categoryId: body.categoryId || null,
        areaId: body.areaId || null,
        cursoId: body.cursoId || null,
        position: body.position ? Number(body.position) : undefined,
        embedUrl: body.embedUrl || null,
        isPublished: body.isPublished === 'true',
      },
      file,
      req.user,
    );

    return toContentDto(content);
  }

  @Post('extract-metadata')
  @Roles(Role.Admin, Role.Editor, Role.GestorDocumental)
  @UseInterceptors(FileInterceptor('file'))
  async extractMetadata(@UploadedFile() file: Express.Multer.File | undefined) {
    return this.contentsService.extractHeaderMetadata(file);
  }

  @Get('stats')
  async stats(
    @Query()
    query: {
      groupBy?: string;
      q?: string;
      category?: string;
      area?: string;
      type?: string;
    },
    @Req() req: { user: AuthUser },
  ) {
    const groupBy = query.groupBy ?? 'area';
    if (groupBy !== 'area' && groupBy !== 'category') {
      throw new BadRequestException('groupBy inválido');
    }
    if (query.type && !Object.values(ContentType).includes(query.type as ContentType)) {
      throw new BadRequestException('Tipo de contenido inválido');
    }
    const groups = await this.contentsService.getGroupedCounts(
      {
        groupBy,
        q: query.q,
        category: query.category,
        area: query.area,
        type: query.type,
      },
      req.user,
    );
    return { groupBy, groups };
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req: { user: AuthUser }) {
    const content = await this.contentsService.findOne(id, req.user);
    return toContentDto(content);
  }

  @Patch(':id')
  @Roles(Role.Admin, Role.Editor, Role.GestorDocumental)
  @UseInterceptors(FileInterceptor('file'))
  async update(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UpdateContentDto,
    @Req() req: { user: AuthUser },
  ) {
    const content = await this.contentsService.update(id, dto, req.user, file);
    return toContentDto(content);
  }

  @Delete(':id')
  @Roles(Role.Admin, Role.Editor, Role.GestorDocumental)
  async remove(@Param('id') id: string, @Req() req: { user: AuthUser }) {
    await this.contentsService.remove(id, req.user);
    return { ok: true };
  }

  @Public()
  @Get(':id/file')
  async getFile(
    @Param('id') id: string,
    @Query('token') queryToken: string | undefined,
    @Query('preview') preview: string | undefined,
    @Req()
    req: {
      headers: {
        range?: string;
        authorization?: string;
      };
    },
    @Res() res: Response,
  ) {
    const user = await this.resolveFileUser(queryToken, req.headers.authorization);
    if (!user) {
      res.status(401).json({ message: 'No autenticado' });
      return;
    }

    const content = await this.contentsService.findOne(id, user);
    const filePath = this.contentsService.getFilePath(content);

    if (!filePath) {
      res.status(404).json({ message: 'Este contenido no tiene archivo adjunto' });
      return;
    }

    let stats;
    try {
      stats = statSync(filePath);
    } catch {
      res.status(404).json({ message: 'Archivo no encontrado' });
      return;
    }

    const range = req.headers.range;
    const isVideo = content.type === ContentType.Video;

    res.setHeader('Content-Type', content.mimeType ?? 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');

    if (!isVideo) {
      res.setHeader(
        'Content-Disposition',
        preview === '1'
          ? `inline; filename*=UTF-8''${encodeURIComponent(content.originalName ?? 'archivo')}`
          : `attachment; filename*=UTF-8''${encodeURIComponent(content.originalName ?? 'archivo')}`,
      );
    }

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (!match) {
        res.status(416).setHeader('Content-Range', `bytes */${stats.size}`);
        res.end();
        return;
      }

      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : stats.size - 1;

      if (start >= stats.size || end >= stats.size || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${stats.size}`);
        res.end();
        return;
      }

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stats.size}`);
      res.setHeader('Content-Length', end - start + 1);
      createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.setHeader('Content-Length', stats.size);
      createReadStream(filePath).pipe(res);
    }
  }

  private async resolveFileUser(
    queryToken: string | undefined,
    authorization: string | undefined,
  ): Promise<AuthUser | null> {
    const token = extractToken(queryToken, authorization);
    if (!token) {
      return null;
    }
    return verifyFileAccess(this.jwtService, this.config, token);
  }
}
