import { randomUUID } from 'node:crypto';
import { ai_tool_grants, ai_tool_previews } from '@prisma/client';
import { ApiError } from '../auth/store';
import { Tx, json, canonical } from '../calendar/access';
import { eventData } from '../calendar/events';
import { EventData, expandEvents, eventAt, eventOccurs, overlaps } from '../calendar/engine';
import { eventInputSchema, eventUpdateSchema } from '../calendar/schemas';
import { profilePatch, choices, goalChoices, normalize } from '../profiles/schemas';
import { carePatch } from '../notifications/schemas';
import { careView, NotificationService } from '../notifications/service';
import { dayBounds, localDay, addDays } from '../health/time';
import { TaskScope, denied, invalid } from './auth';
import { ToolQueries } from './queries';
export const previewNames = ['preview_create_event', 'preview_update_event', 'preview_delete_event', 'preview_profile_update', 'preview_memory_update', 'preview_activity_schedule', 'preview_care_settings'];
const instanceDetails = (data: EventData, day: string) => { const e = eventAt(data, day)?.details; if (!e)
    return null; const { repeat, ...single } = e; return single; };
const changed = (): never => { throw new ApiError(409, 15001, '预览或目标已变更，请重新预览'); };
export class ToolPreviews {
    constructor(readonly q: ToolQueries) { }
    async prepare(tx: Tx, user: string, name: string, raw: any, s: TaskScope) {
        const settings = await tx.user_settings.findUnique({ where: { user_id: user } }), tz = settings?.timezone ?? 'Asia/Shanghai';
        let args = structuredClone(raw), snapshot: any = { timezone: tz }, changes: any = {}, conflicts: any[] = [];
        if (name === 'preview_profile_update') {
            if (args.profile) {
                const p = profilePatch.safeParse(args.profile);
                if (!p.success)
                    return invalid();
                args.profile = p.data;
                await this.validateAvatar(tx, user, args.profile);
            }
            const before = await this.q.profiles.profileSnapshotInTransaction(tx, user);
            snapshot.version = before.version;
            for (const [key, value] of Object.entries(args.profile ?? {}))
                changes['profile.' + key] = { before: (before.profile as any)[key] ?? null, after: value };
            for (const key of ['interests', 'goals'] as const)
                if (args[key]) {
                    const p = (key === 'interests' ? choices : goalChoices).safeParse(args[key]);
                    if (!p.success)
                        return invalid();
                    args[key] = p.data;
                    const after = await this.choice(tx, key, p.data);
                    changes[key] = { before: before[key], after };
                }
        }
        else if (name === 'preview_care_settings') {
            const p = carePatch.safeParse(args);
            if (!p.success)
                return invalid();
            args = p.data;
            await this.validateCare(tx, args);
            snapshot.version = settings?.care_version ?? 1;
            const before = careView(settings);
            for (const [k, v] of Object.entries(args))
                changes[k] = { before: (before as any)[k] ?? null, after: v };
        }
        else if (name === 'preview_memory_update') {
            if (!!args.memory_id !== (args.version !== undefined))
                return invalid();
            args.proposal = this.q.memory.entry(args.proposal);
            args.proposal = { ...args.proposal, ...(args.proposal.valid_until ? { valid_until: args.proposal.valid_until.toISOString() } : {}) };
            if (args.proposal.valid_until === null)
                delete args.proposal.valid_until;
            let before = null;
            if (args.memory_id) {
                if (!s.memory_ids.includes(args.memory_id))
                    return denied();
                const m = await this.q.memory.own(tx, user, args.memory_id);
                if (m.status !== 'active' || m.version !== args.version || m.valid_until && +m.valid_until <= Date.now())
                    return changed();
                before = this.q.memory.view(m);
                snapshot.version = m.version;
            }
            changes = { proposal: { before, after: args.proposal } };
        }
        else {
            if (!s.allow_details || !s.start_date || !s.end_date)
                return denied();
            const bounds = { start: dayBounds(s.start_date, tz).start, end: dayBounds(s.end_date, tz).end };
            const within = (a: Date, b: Date) => { if (+a < +bounds.start || +b > +bounds.end || +b <= +a)
                return denied(); };
            let before: EventData | undefined, next: EventData | undefined, targets: any[] = [];
            if (name === 'preview_activity_schedule') {
                const r = await this.q.activity.ownRec(tx, user, args.recommendation_id);
                const old = await tx.user_activities.findUnique({ where: { recommendation_id: r.id } });
                if (!old)
                    this.q.activity.valid(r);
                if (old && (old.status !== 'accepted' || old.started_at || old.planned_event_id))
                    return changed();
                snapshot.recommendation = { id: r.id, status: r.status, catalog_version: r.catalog_version, expires_at: r.expires_at.toISOString() };
                snapshot.activity = old ? { id: old.id, version: old.version } : null;
                const parsed = eventInputSchema.safeParse({ title: old ? (old.snapshot as {
                        title: string;
                    }).title : r.title, start: args.start, end: args.end, timezone: args.timezone, mute_care: false, ...(args.reminder_minutes === undefined ? {} : { reminder_minutes: args.reminder_minutes }) });
                if (!parsed.success)
                    return invalid();
                next = { id: 'preview', version: 1, details: parsed.data, exceptions: [] };
            }
            else if (name === 'preview_create_event') {
                const p = eventInputSchema.safeParse(args.event);
                if (!p.success)
                    return invalid();
                args.event = p.data;
                next = { id: 'preview', version: 1, details: p.data, exceptions: [] };
            }
            else {
                const row = await tx.personal_events.findFirst({ where: { id: args.event_id, user_id: user, deleted_at: null }, include: { exceptions: true } });
                if (!row || row.version !== args.change.version)
                    return changed();
                before = eventData(row);
                snapshot.version = row.version;
                if (!eventOccurs(before, args.change.occurrence_date))
                    return invalid();
                // Refuse unbounded series: finite grants cannot authorize mutations of an unbounded series.
                if (args.change.scope === 'single') {
                    const point = eventAt(before, args.change.occurrence_date);
                    if (!point)
                        return invalid();
                    within(point.start, point.end);
                }
                else {
                    this.bounded(before, bounds, within);
                    const oldTargets = expandEvents([before], bounds.start, bounds.end);
                    for (const o of oldTargets)
                        within(o.start, o.end);
                }
                if (name === 'preview_update_event') {
                    const p = eventUpdateSchema.safeParse(args.change);
                    if (!p.success)
                        return invalid();
                    args.change = p.data;
                    const c = args.change;
                    if (c.scope === 'single') {
                        const e = { ...c.event };
                        delete e.repeat;
                        next = { ...before, exceptions: [...before.exceptions.filter(x => x.occurrence_date !== c.occurrence_date), { kind: 'modify', occurrence_date: c.occurrence_date, overrides: e }] };
                        targets = [eventAt(next, c.occurrence_date)];
                    }
                    else if (c.scope === 'all') {
                        next = { ...before, details: c.event };
                        for (const e of next.exceptions)
                            if (!eventOccurs(next, e.occurrence_date))
                                return changed();
                    }
                    else {
                        const point = eventAt(before, c.occurrence_date);
                        if (!point || +point.start < Date.now() || Date.parse(c.event.start) < Date.now())
                            return changed();
                        const first = localDay(new Date(c.event.start), c.event.timezone), shift = Math.round((Date.parse(first) - Date.parse(c.occurrence_date)) / 86400000);
                        next = { id: 'preview', version: 1, details: c.event, active_from: first, exceptions: before.exceptions.filter(x => x.occurrence_date >= c.occurrence_date).map(x => ({ ...x, occurrence_date: addDays(x.occurrence_date, shift) })) };
                        for (const e of next.exceptions)
                            if (!eventOccurs(next, e.occurrence_date) || e.overrides && Date.parse(e.overrides.start) < Date.now())
                                return changed();
                    }
                }
                else if (args.change.scope !== 'all' && +eventAt(before, args.change.occurrence_date)!.start < Date.now())
                    return changed();
                changes.range = { scope: args.change.scope, occurrence_date: args.change.occurrence_date };
            }
            if (next) {
                if (args.change?.scope !== 'single')
                    this.bounded(next, bounds, within);
                if (!targets.length)
                    targets = expandEvents([next], bounds.start, bounds.end);
                for (const o of targets)
                    within(o.start, o.end);
                const busy = await this.q.calendar.busy(tx, user, bounds.start, bounds.end);
                for (const o of targets) {
                    for (const b of busy) {
                        if (b.kind === 'event' && b.id === before?.id && (args.change?.scope !== 'single' || b.occurrence_date === args.change.occurrence_date))
                            continue;
                        if (overlaps(o, b))
                            conflicts.push({ start: new Date(Math.max(+o.start, +b.start)).toISOString(), end: new Date(Math.min(+o.end, +b.end)).toISOString() });
                    }
                    for (const b of targets)
                        if (b !== o && overlaps(o, b))
                            conflicts.push({ start: new Date(Math.max(+o.start, +b.start)).toISOString(), end: new Date(Math.min(+o.end, +b.end)).toISOString() });
                }
            }
            changes.event = { before: before ? (args.change?.scope === 'single' ? instanceDetails(before, args.change.occurrence_date) : before.details) : null, after: next ? (args.change?.scope === 'single' ? instanceDetails(next, args.change.occurrence_date) : next.details) : null };
            if (name !== 'preview_delete_event')
                changes.allow_conflict = { before: false, after: args.change?.allow_conflict ?? args.allow_conflict };
            snapshot.scope = s;
        }
        return { arguments: args, changes, conflicts, target_snapshot: snapshot };
    }
    private bounded(e: EventData, b: {
        start: Date;
        end: Date;
    }, within: (a: Date, b: Date) => void) { const d = e.details; if (d.repeat && !d.repeat.until)
        return denied(); within(new Date(d.start), new Date(d.end)); if (d.repeat?.until) {
        const end = dayBounds(d.repeat.until, d.timezone).end;
        if (+end > +b.end)
            return denied();
    } for (const x of e.exceptions) {
        if (x.overrides)
            within(new Date(x.overrides.start), new Date(x.overrides.end));
        if (+dayBounds(x.occurrence_date, d.timezone).start < +b.start || +dayBounds(x.occurrence_date, d.timezone).end > +b.end)
            return denied();
    } }
    async validateAvatar(tx: Tx, user: string, p: any) { if (p.avatar_file_id) {
        const f = await tx.files.findFirst({ where: { id: p.avatar_file_id, user_id: user, status: 'ready', purpose: 'avatar' } });
        if (!f || f.expires_at && +f.expires_at <= Date.now())
            return invalid();
    } }
    async choice(tx: Tx, kind: 'interests' | 'goals', a: any) { const ids = [...new Set(a.preset_ids)] as string[], rows = kind === 'interests' ? await tx.interests.findMany({ where: { id: { in: ids } } }) : await tx.goals.findMany({ where: { id: { in: ids } } }); if (rows.length !== ids.length)
        return invalid(); const entries = new Map(rows.map(r => [normalize(r.name), r.name])); for (const v of a.custom) {
        const name = v.normalize('NFKC').trim().replace(/\s+/g, ' ');
        if (!entries.has(normalize(name)))
            entries.set(normalize(name), name);
    } return [...entries.values()].sort(); }
    async validateCare(tx: Tx, a: any) { if (a.paused_until && Date.parse(a.paused_until) <= Date.now())
        return invalid(); if (a.types) {
        const r = await tx.care_rules.findMany({ where: { code: { in: a.types }, enabled: true } });
        if (r.length !== a.types.length)
            return invalid();
    } }
    view(p: ai_tool_previews) { return { preview_id: p.id, operation: p.operation, changes: p.changes, conflicts: p.conflicts, expires_at: p.expires_at.toISOString() }; }
    async create(tx: Tx, user: string, g: ai_tool_grants, call: string, name: string, args: any, s: TaskScope, hash: string) { const old = await tx.ai_tool_previews.findUnique({ where: { call_id: call } }); if (old) {
        if (old.status !== 'pending' || +old.expires_at <= Date.now())
            return changed();
        return this.view(old);
    } const prepared = await this.prepare(tx, user, name, args, s), task = await tx.ai_generation_tasks.findUniqueOrThrow({ where: { id: g.task_id } }), session = await tx.user_sessions.findUniqueOrThrow({ where: { id: task.requested_session_id } }); const p = await tx.ai_tool_previews.create({ data: { id: randomUUID(), grant_id: g.id, call_id: call, user_id: user, operation: name, input_digest: hash, ...Object.fromEntries(Object.entries(prepared).map(([k, v]) => [k, json(v)])), expires_at: new Date(Math.min(Date.now() + 600000, +session.expires_at, +session.absolute_expires_at)) } as any }); return this.view(p); }
    async execute(tx: Tx, user: string, p: ai_tool_previews, s: TaskScope, selected?: string[]) {
        const args = p.arguments as any, current = await this.prepare(tx, user, p.operation, args, s), snap = p.target_snapshot as any;
        if (canonical(current.target_snapshot) !== canonical(snap))
            return changed();
        const a = this.selection(p.operation, args, p.changes as any, selected);
        switch (p.operation) {
            case 'preview_create_event': return this.q.calendar.eventOps.createInTransaction(tx, user, a);
            case 'preview_update_event': return this.q.calendar.eventOps.updateInTransaction(tx, user, a.event_id, a.change);
            case 'preview_delete_event': return this.q.calendar.eventOps.deleteInTransaction(tx, user, a.event_id, a.change);
            case 'preview_activity_schedule': {
                const { recommendation_id, ...input } = a;
                return this.q.activity.scheduleInTransaction(tx, user, recommendation_id, input);
            }
            case 'preview_profile_update': {
                if (a.profile)
                    await this.q.profiles.patchProfileInTransaction(tx, user, a.profile);
                for (const k of ['interests', 'goals'] as const)
                    if (a[k])
                        await this.q.profiles.replaceInTransaction(tx, user, k, a[k]);
                return { changed: true };
            }
            case 'preview_memory_update': {
                const m = a.memory_id ? await this.q.memory.replace(tx, await this.q.memory.own(tx, user, a.memory_id), a.proposal, 'chat') : await this.q.memory.insert(tx, user, a.proposal, 'chat');
                return { changed: true, memory_id: m.id };
            }
            case 'preview_care_settings': return new NotificationService(this.q.calendar.db, this.q.calendar.access.auth).patchInTransaction(tx, user, a);
            default: return invalid();
        }
    }
    selection(name: string, args: any, changes: any, selected?: string[]) { if (selected === undefined)
        return args; if (!['preview_profile_update', 'preview_care_settings'].includes(name) || !selected.length || new Set(selected).size !== selected.length || selected.some(k => !Object.hasOwn(changes, k)))
        return invalid(); const out: any = {}; for (const key of selected) {
        if (key.startsWith('profile.')) {
            out.profile ??= {};
            out.profile[key.slice(8)] = args.profile[key.slice(8)];
        }
        else
            out[key] = args[key];
    } if (name === 'preview_care_settings' && !carePatch.safeParse(out).success)
        return invalid(); return out; }
}
