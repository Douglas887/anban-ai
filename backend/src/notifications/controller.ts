import { Controller, Get, Post, Patch, Delete, Body, Headers, Query, Param, Inject, HttpCode } from '@nestjs/common';
import { z } from 'zod';
import { NotificationService } from './service';
import { query, category, carePatch, pushInput } from './schemas';
import { keySchema } from '../profiles/schemas';
import { ApiError } from '../auth/store';
const token = (v?: string) => {
    if (!v?.startsWith('Bearer '))
        throw new ApiError(401, 10001, 'Please sign in');
    return v.slice(7);
};
@Controller()
export class NotificationController {
    constructor(
    @Inject(NotificationService)
    readonly s: NotificationService) { }
    @Get('notifications')
    list(
    @Headers('authorization')
    a: string,
    @Query()
    q: unknown) { return this.s.list(token(a), query.parse(q)); }
    @Get('notifications/unread-count')
    unread(
    @Headers('authorization')
    a: string) { return this.s.unread(token(a)); }
    @Get('notifications/:id')
    detail(
    @Headers('authorization')
    a: string,
    @Param('id')
    id: string) { return this.s.detail(token(a), id); }
    @Post('notifications/read-all')
    @HttpCode(200)
    all(
    @Headers('authorization')
    a: string,
    @Headers('idempotency-key')
    k: string,
    @Body()
    b: unknown) { return this.s.readAll(token(a), z.object({ category: category.optional() }).strict().parse(b ?? {}), keySchema.parse(k)); }
    @Post('notifications/:id/read')
    @HttpCode(200)
    read(
    @Headers('authorization')
    a: string,
    @Headers('idempotency-key')
    k: string,
    @Param('id')
    id: string) { return this.s.read(token(a), id, keySchema.parse(k)); }
    @Delete('notifications/:id')
    delete(
    @Headers('authorization')
    a: string,
    @Headers('idempotency-key')
    k: string,
    @Param('id')
    id: string) { return this.s.delete(token(a), id, keySchema.parse(k)); }
    @Get('care/settings')
    settings(
    @Headers('authorization')
    a: string) { return this.s.settings(token(a)); }
    @Patch('care/settings')
    patch(
    @Headers('authorization')
    a: string,
    @Headers('idempotency-key')
    k: string,
    @Body()
    b: unknown) { return this.s.patch(token(a), carePatch.parse(b), keySchema.parse(k)); }
    @Post('push/devices')
    @HttpCode(200)
    bind(
    @Headers('authorization')
    a: string,
    @Body()
    b: unknown) { return this.s.bind(token(a), pushInput.parse(b)); }
    @Delete('push/devices/:id')
    unbind(
    @Headers('authorization')
    a: string,
    @Headers('idempotency-key')
    k: string,
    @Param('id')
    id: string) { return this.s.unbind(token(a), id, keySchema.parse(k)); }
}
