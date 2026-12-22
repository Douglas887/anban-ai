import { randomUUID, createHash } from 'node:crypto';
import { Tx, json, canonical } from '../calendar/access';
import { ApiError } from '../auth/store';
import { ToolsService } from './service';
const actionKey = (task: string, block: string) => createHash('sha256').update(canonical({ task, block })).digest('hex');
const invalid = (): never => { throw new ApiError(409, 15001, '操作卡已失效'); };
type ReceiptResource = {
    kind: 'memory' | 'event' | 'activity';
    id: string;
    version: number;
};
type ToolReceipt = {
    memory_version: number;
    schedule_count?: number;
    profile_version?: number;
    care_version?: number;
    care_settings_digest?: string;
    resource?: ReceiptResource;
};
export class ToolCards {
    constructor(readonly tools: ToolsService) { }
    async bind(tx: Tx, user: string, task: any, event: any) {
        if (event?.type !== 'block' || !['profile_card', 'memory_card', 'schedule_card'].includes(event.block_type))
            return event;
        const p = typeof event.data?.preview_id === 'string' ? await tx.ai_tool_previews.findFirst({ where: { id: event.data.preview_id, user_id: user, grant: { task_id: task.id, attempt: task.attempt } }, include: { call: true } }) : null;
        if (!p || p.status !== 'pending' || +p.expires_at <= Date.now() || event.data.operation !== p.operation || p.call.tool_name !== p.operation || p.input_digest !== p.call.input_digest)
            return invalid();
        const kind = p.operation === 'preview_memory_update' ? 'memory_card' : ['preview_profile_update', 'preview_care_settings'].includes(p.operation) ? 'profile_card' : 'schedule_card';
        if (event.block_type !== kind)
            return invalid();
        const grant = await this.tools.verifyTaskScope(tx, user, task, 'http');
        if (!grant || grant.id !== p.grant_id)
            return invalid();
        const prepared = await this.tools.previews.prepare(tx, user, p.operation, p.arguments, this.tools.scopeOf(grant));
        if (canonical(prepared.target_snapshot) !== canonical(p.target_snapshot))
            return invalid();
        let action = p.action_id ? await tx.message_actions.findUnique({ where: { id: p.action_id } }) : null;
        if (action) {
            if (action.message_id !== task.result.id || action.action_key !== actionKey(task.id, event.block_id) || action.status !== 'pending' || action.preview_id !== p.id)
                return invalid();
        }
        else {
            action = await tx.message_actions.create({ data: { id: randomUUID(), message_id: task.result.id, kind, payload: json({}), expires_at: p.expires_at, action_key: actionKey(task.id, event.block_id), preview_id: p.id } });
            await tx.ai_tool_previews.update({ where: { id: p.id }, data: { action_id: action.id, action_version: action.version } });
        }
        return { type: 'trusted_card', block: { block_id: event.block_id, type: kind, action_id: action.id, action_version: action.version, data: { operation: p.operation, preview_id: p.id, fields: { ...(p.changes as any), _preview: { conflicts: p.conflicts, expires_at: p.expires_at.toISOString() } } } } };
    }
    async guard(tx: Tx, user: string, id: string, replay: boolean) {
        const a = await tx.message_actions.findFirst({ where: { id, message: { deleted_at: null, conversation: { user_id: user, deleted_at: null } } }, include: { message: true } });
        if (!a || !a.preview_id || !a.message.generation_task_id || !a.message.is_selected || a.message.status !== 'completed')
            return invalid();
        const p = await tx.ai_tool_previews.findUnique({ where: { id: a.preview_id } });
        if (!p || p.user_id !== user || p.action_id !== id || a.expires_at && +a.expires_at <= Date.now())
            return invalid();
        const task = await this.tools.chat.rawTask(tx, user, a.message.generation_task_id);
        if (task.state !== 'completed' || task.result?.id !== a.message.id)
            return invalid();
        const g = await this.tools.verifyTaskScope(tx, user, task, 'source');
        if (!g || g.id !== p.grant_id || !this.tools.scopeOf(g).tools.includes(p.operation))
            return invalid();
        const receipt = a.payload as unknown as ToolReceipt;
        // Successful writes may intentionally advance memory generation. Permit only the
        // exact post-commit version saved in this receipt; later edits still invalidate it.
        await this.tools.chat.verifyTask(tx, user, task, replay && a.status === 'executed' ? receipt.memory_version : undefined, replay && a.status === 'executed' ? receipt : undefined);
        const u = await tx.users.findUniqueOrThrow({ where: { id: user } });
        if (u.memory_forget_before && +task.input.created_at <= +u.memory_forget_before || u.feedback_forget_before && +task.input.created_at <= +u.feedback_forget_before)
            return invalid();
        if (replay && a.status === 'executed') {
            const u = await tx.users.findUniqueOrThrow({ where: { id: user } });
            if (receipt.memory_version !== u.memory_version)
                return invalid();
            if (receipt.profile_version !== undefined && receipt.profile_version !== u.profile_version)
                return invalid();
            if (receipt.care_version !== undefined && (await tx.user_settings.findUnique({ where: { user_id: user } }))?.care_version !== receipt.care_version)
                return invalid();
            if (receipt.resource) {
                const r = receipt.resource, row = r.kind === 'memory' ? await tx.user_memories.findFirst({ where: { id: r.id, user_id: user, deleted_at: null, status: 'active' } }) : r.kind === 'event' ? await tx.personal_events.findFirst({ where: { id: r.id, user_id: user } }) : await tx.user_activities.findFirst({ where: { id: r.id, user_id: user } });
                if (!row || row.version !== r.version || r.kind === 'memory' && 'valid_until' in row && row.valid_until && +row.valid_until <= Date.now())
                    return invalid();
            }
        }
        if (replay) {
            if (!['executed', 'rejected'].includes(a.status) || !['executed', 'rejected'].includes(p.status))
                return invalid();
        }
        else if (a.status !== 'pending' || p.status !== 'pending' || +p.expires_at <= Date.now() || p.action_version !== a.version)
            return invalid();
        return { a, p, g };
    }
    async action(tx: Tx, user: string, id: string, input: {
        version: number;
        selected_fields?: string[];
    }, confirm: boolean) {
        const { a, p, g } = (await this.guard(tx, user, id, false))!;
        if (a.version !== input.version)
            return invalid();
        const result: any = confirm ? await this.tools.previews.execute(tx, user, p, this.tools.scopeOf(g), input.selected_fields) : undefined;
        let resource: ReceiptResource | undefined;
        const ref = result?.memory_id ?? result?.id ?? (p.operation === 'preview_delete_event' ? (p.arguments as any).event_id : undefined);
        if (ref) {
            const kind = p.operation === 'preview_memory_update' ? 'memory' : p.operation === 'preview_activity_schedule' ? 'activity' : 'event', row = kind === 'memory' ? await tx.user_memories.findUnique({ where: { id: ref } }) : kind === 'activity' ? await tx.user_activities.findUnique({ where: { id: ref } }) : await tx.personal_events.findUnique({ where: { id: ref } });
            if (row)
                resource = { kind, id: ref, version: row.version };
        }
        const u = await tx.users.findUniqueOrThrow({ where: { id: user } }), status = confirm ? 'executed' : 'rejected';
        await tx.message_actions.update({ where: { id }, data: { status, payload: json({ memory_version: u.memory_version, schedule_count: await tx.schedule_change_logs.count({ where: { user_id: user } }), ...(resource ? { resource } : {}), ...(p.operation === 'preview_profile_update' ? { profile_version: u.profile_version } : {}), ...(p.operation === 'preview_care_settings' ? { care_version: (await tx.user_settings.findUnique({ where: { user_id: user } }))?.care_version } : {}), ...(p.operation === 'preview_care_settings' ? { care_settings_digest: createHash('sha256').update(canonical(await tx.user_settings.findUnique({ where: { user_id: user } }))).digest('hex') } : {}) }), version: { increment: 1 }, executed_at: confirm ? new Date() : null } });
        await tx.ai_tool_previews.update({ where: { id: p.id }, data: { status, arguments: json({}), changes: json({}), conflicts: json([]), target_snapshot: json({}), executed_at: confirm ? new Date() : null } });
        return { conversation_id: a.message.conversation_id, data: { changed: true } };
    }
}
