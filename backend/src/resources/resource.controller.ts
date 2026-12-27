import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { User } from '../auth/auth.js';
import { ResourceService } from './resource.service.js';
import type { Ctx } from './types.js';

type Body_ = Record<string, unknown>;
type Q = Record<string, string | undefined>;
const object = (b: unknown): Body_ => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Body_) : {});
/** Repeated query keys arrive as arrays; only single strings are used. */
const strings = (q: Record<string, unknown>): Q => Object.fromEntries(Object.entries(q).filter(([, v]) => typeof v === 'string')) as Q;

@Controller('api')
export class ResourceController {
  constructor(private readonly service: ResourceService) {}

  @Get('options/:ref')
  options(@User() u: Ctx, @Param('ref') ref: string, @Query() q: Record<string, unknown>) {
    const { q: text, id } = strings(q);
    return this.service.options(ref, u, text ?? '', id ? Number(id) || 0 : undefined);
  }
  @Get('r/:key/meta') meta(@User() u: Ctx, @Param('key') key: string) { return this.service.meta(key, u); }
  @Get('r/:key') list(@User() u: Ctx, @Param('key') key: string, @Query() q: Record<string, unknown>) { return this.service.list(key, u, strings(q)); }
  @Get('r/:key/:id') detail(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number) { return this.service.detail(key, u, id); }
  @Post('r/:key') create(@User() u: Ctx, @Param('key') key: string, @Body() b: unknown) { return this.service.create(key, u, object(b)); }
  @Post('r/:key/bulk/:action') @HttpCode(200)
  bulk(@User() u: Ctx, @Param('key') key: string, @Param('action') action: string, @Body() b: unknown) {
    const ids = object(b).ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every((i) => Number.isInteger(i))) throw new BadRequestException('Pick between 1 and 200 records.');
    return this.service.bulk(key, u, action, ids);
  }
  @Patch('r/:key/:id') update(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number, @Body() b: unknown) { return this.service.update(key, u, id, object(b)); }
  @Delete('r/:key/:id') remove(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number) { return this.service.remove(key, u, id); }
  @Post('r/:key/:id/restore') @HttpCode(200) restore(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number) { return this.service.restore(key, u, id); }
  @Post('r/:key/:id/actions/:action') @HttpCode(200)
  act(@User() u: Ctx, @Param('key') key: string, @Param('id', ParseIntPipe) id: number, @Param('action') action: string, @Body() b: unknown) { return this.service.act(key, u, id, action, object(b)); }
}
