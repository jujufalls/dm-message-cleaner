({__plugin:null,__load(){if(this.__plugin)return this.__plugin;this.__plugin=(function () {
'use strict';
const locales = unbound.i18n.createLocales({"MENU":"Open private DM Cleaner buttons or give a written reply","MENU_FAILED":"Please reopen /cleaner to see your controls.","REPLY":"Type your choice here, such as scan, hide, show or status","ROOT":"Manage your own messages in this direct message","SCAN":"Preview the messages that would be removed","FROM":"Optional starting date in UTC (YYYY-MM-DD), inclusive","THROUGH":"Optional ending date in UTC (YYYY-MM-DD), inclusive","DELETE":"Review and confirm deletion of the previewed messages","STATUS":"Show scan or deletion progress privately","PAUSE":"Pause after the current request","RESUME":"Resume a paused deletion","STOP":"Stop the current scan or removal","CONFIRM_TITLE":"Permanently delete your messages?","CONFIRM_BODY":"Remove {count} of your messages from this DM (channel {channel})? {period}. Oldest matching messages are deleted first. This cannot be undone. Other people's messages are excluded. Automated deletion can violate Discord's rules.","CONFIRM_BUTTON":"Delete my messages","SCAN_DONE":"Preview ready: {count} of your messages found. Tap Refresh or reopen /cleaner.","DONE":"DM cleaner finished: {count} messages deleted.","STOPPED":"DM cleaner stopped.","FAILED":"DM cleaner stopped because a request failed. Run /dmclean status for details.","HIDE":"Locally hide the other person's messages in this DM","UNHIDE":"Restore the other person's messages in this DM","VISIBILITY":"Show whether message hiding is enabled in this DM"});
locales.messages;
locales.format;
locales.useMessages;/** Pure, dependency-injected logic. It never receives a Discord token or stores message content. */ class Stopped extends Error {
    constructor(){
        super("Stopped by you.");
    }
}
function validId(x) {
    return typeof x === "string" && /^[1-9][0-9]{16,19}$/.test(x);
}
function isOneToOneDM(channel) {
    return !!channel && validId(channel.id) && channel.type === 1 && channel.guild_id == null;
}
function compareIds(a, b) {
    return a.length - b.length || (a === b ? 0 : a < b ? -1 : 1);
}
function parseDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Use dates like 2026-12-01 (UTC).");
    var t = Date.parse(s + "T00:00:00Z");
    if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new Error("Invalid date. Use YYYY-MM-DD.");
    return t;
}
function dateRange(from, through) {
    var start = from === undefined ? undefined : parseDate(from);
    var endExclusive = through === undefined ? undefined : parseDate(through) + 86400000;
    if (start !== undefined && endExclusive !== undefined && start >= endExclusive) throw new Error("Starting date must not be later than ending date.");
    return {
        start,
        endExclusive
    };
}
function active(control) {
    if (control.cancelled) throw new Stopped();
}
async function checkpoint(control, transport) {
    var delay = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : 0;
    active(control);
    for(var remaining = delay; remaining > 0 || control.paused;){
        active(control);
        var step = control.paused ? 200 : Math.min(200, remaining);
        await transport.sleep(step);
        if (!control.paused) remaining -= step;
    }
    active(control);
}
async function scanHistory(scope, range, control, transport) {
    var onProgress = arguments.length > 4 && arguments[4] !== void 0 ? arguments[4] : ()=>{};
    if (!validId(scope.channelId) || !validId(scope.userId)) throw new Error("Invalid scope.");
    var before;
    var examined = 0;
    var targets = [];
    var seen = new Set();
    while(true){
        await checkpoint(control, transport);
        transport.verifyScope(scope);
        var page = await transport.getPage(scope.channelId, before);
        active(control);
        if (!Array.isArray(page) || page.length > 100) throw new Error("Unexpected message response. Nothing will be deleted.");
        if (!page.length) return targets.sort((a,b)=>a.sent-b.sent || compareIds(a.id,b.id));
        var oldest = void 0;
        for (var raw of page){

            if (!raw || !validId(raw.id) || raw.channel_id !== scope.channelId || !validId(raw.author?.id) || before && compareIds(raw.id, before) >= 0 || seen.has(raw.id)) {
                throw new Error("Inconsistent history returned. No deletion preview was created.");
            }
            seen.add(raw.id);
            examined++;
            if (!oldest || compareIds(raw.id, oldest) < 0) oldest = raw.id;
            if (raw.author.id !== scope.userId) continue;
            {
                var sent = typeof raw.timestamp === "string" ? Date.parse(raw.timestamp) : NaN;
                if (!Number.isFinite(sent)) throw new Error("A message has an invalid timestamp.");
                if (range.start !== undefined && sent < range.start) continue;
                if (range.endExclusive !== undefined && sent >= range.endExclusive) continue;
            }
            targets.push(Object.freeze({
                id: raw.id,
                sent: sent,
                channelId: scope.channelId,
                userId: scope.userId
            }));
        }
        onProgress({
            examined,
            found: targets.length
        });
        before = oldest;
        if (!before) throw new Error("History cursor missing.");

        await checkpoint(control, transport, 1000);
    }
}
async function deleteHistory(scope, targets, control, transport) {
    var onProgress = arguments.length > 4 && arguments[4] !== void 0 ? arguments[4] : ()=>{};
    if (!validId(scope.channelId) || !validId(scope.userId)) throw new Error("Invalid scope.");

    var seen = new Set();
    var previous;
    for (var target of targets){
        if (!Number.isFinite(target.sent) || (previous && (previous.sent > target.sent ||
            (previous.sent === target.sent && compareIds(previous.id,target.id)>=0))))
            throw new Error("Message order could not be verified. Scan again.");
        previous = target;
        if (!validId(target.id) || target.channelId !== scope.channelId || target.userId !== scope.userId || seen.has(target.id)) throw new Error("Deletion plan is invalid; nothing was deleted.");
        seen.add(target.id);
    }
    var deleted = 0;
    for (var target1 of targets){
        await checkpoint(control, transport, deleted ? 2000 : 0);
        transport.verifyScope(scope);
        active(control);
        verifyActiveDM(scope);
        await transport.deleteOne(scope.channelId, target1.id);
        deleted++;
        onProgress({
            deleted,
            total: targets.length
        });
        active(control);
    }
    return deleted;
}function currentScope(channelId) {
    var channel = unbound.flux.getStore('Channel').getChannel(channelId);
    if (!isOneToOneDM(channel) || channel?.id !== channelId) throw new Error("Use this command inside a one-to-one DM. Servers and group DMs are blocked.");
    var userId = unbound.flux.getStore('User').getCurrentUser()?.id;
    if (!validId(userId)) throw new Error("Could not verify your signed-in account.");
    return {
        channelId,
        userId
    };
}
function statusOf(value) {
    var s = value?.status ?? value?.statusCode ?? value?.response?.status;
    return typeof s === "number" && Number.isInteger(s) ? s : undefined;
}
function requestError(e) {
    var status = statusOf(e);
    if (status === 429) return new Error("Discord rate-limited the request. Stopped; do not resume until the limit clears.");
    return new Error(status ? `Discord returned HTTP ${status}. Stopped. Rescan before trying again.` : "Discord did not confirm the request. Stopped. Rescan; the last request may have completed.");
}
function verifyResponse(response) {
    var s = statusOf(response);
    if (s === undefined || s < 200 || s >= 300) throw requestError(response);
}
function discordTransport() {

    var rest = unbound.metro.common.REST;
    if (!rest || typeof rest.get !== 'function' || typeof rest.del !== 'function') throw new Error("This Discord build does not expose the expected REST client. No action taken.");
    return {
        verifyScope (scope) {
            var current = currentScope(scope.channelId);
            if (current.userId !== scope.userId) throw new Error("Signed-in account changed. Stopped.");
        },
        sleep: (ms)=>new Promise((resolve)=>setTimeout(resolve, ms)),
        async getPage (channelId, before) {
            var response;
            try {
                response = await rest.get({
                    url: `/channels/${channelId}/messages`,
                    query: before ? {
                        limit: 100,
                        before
                    } : {
                        limit: 100
                    }
                });
            } catch (error) {
                throw requestError(error);
            }
            verifyResponse(response);
            return response.body;
        },
        async deleteOne (channelId, messageId) {
            var response;
            try {
                response = await rest.del({
                    url: `/channels/${channelId}/messages/${messageId}`
                });
            } catch (error) {
                throw requestError(error);
            }
            verifyResponse(response);
        }
    };
}var HIDDEN_TEXT = '[Message hidden]';
function record(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function scopeKey(scope) {
    return scope.userId + ':' + scope.channelId;
}
function loadKeys(value) {
    return new Set(Array.isArray(value) ? value.filter((key)=>{
        if (typeof key !== 'string') return false;
        var parts = key.split(':');
        return parts.length === 2 && validId(parts[0]) && validId(parts[1]);
    }) : []);
}
function identity(value) {
    if (!record(value)) return;
    var channelId = value.channel_id ?? value.channelId;
    var authorId = value.author?.id ?? value.authorId ?? value.author_id;
    return validId(value.id) && validId(channelId) && validId(authorId) ? {
        id: value.id,
        channelId,
        authorId
    } : undefined;
}
function cloneWith(source, overrides) {


    var descriptors = Object.getOwnPropertyDescriptors(source);
    for (var key of Object.keys(overrides)){
        descriptors[key] = {
            value: overrides[key],
            enumerable: true,
            writable: true,
            configurable: true
        };
    }
    return Object.create(Object.getPrototypeOf(source), descriptors);
}
var mediaKeys = [
    'attachments',
    'embeds',
    'stickerItems',
    'sticker_items',
    'stickers',
    'components',
    'messageSnapshots',
    'message_snapshots',
    'reactions',
    'attachmentItems',
    'embedItems',
    'stickerAssets',
    'mediaAttachments',
    'accessibilityActions',
    'messageAccessories',
    'accessories'
];
var nullableKeys = [
    'poll',
    'activity',
    'application',
    'referencedMessage',
    'referenced_message',
    'replyPreview',
    'referencedMessageData',
    'forwardedMessage'
];
var textKeys = [
    'content',
    'text',
    'messageContent',
    'parsedContent',
    'renderedContent',
    'contentNodes',
    'contentText',
    'plainText',
    'accessibilityLabel',
    'accessibilityHint'
];
function blankText(value) {
    var placeholder = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : true, depth = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : 0;
    if (typeof value === 'string') return placeholder ? HIDDEN_TEXT : '';
    if (Array.isArray(value)) return [];


    if (record(value) && depth < 3) {
        var changes = {};
        for (var key of [
            ...textKeys,
            'children',
            'nodes',
            'parts',
            'value',
            'label'
        ]){
            if (typeof value[key] === 'string' || Array.isArray(value[key]) || record(value[key])) {
                changes[key] = blankText(value[key], false, depth + 1);
            }
        }
        return Object.keys(changes).length ? cloneWith(value, changes) : value;
    }
    return value;
}
function redact(value, raw) {
    var changes = {};
    for (var key of textKeys)if (key in value) {
        var next = blankText(value[key]);
        if (next !== value[key]) changes[key] = next;
    }
    if (raw && typeof value.content === 'string') changes.content = HIDDEN_TEXT;
    for (var key1 of mediaKeys){
        if (key1 in value && Array.isArray(value[key1])) changes[key1] = [];
    }
    for (var key2 of nullableKeys){
        if (key2 in value && value[key2] != null) changes[key2] = null;
    }
    return Object.keys(changes).length ? cloneWith(value, changes) : value;
}
var messageFields = [
    'message',
    'messageRecord',
    'rawMessage'
];
/** Sanitize raw message input before Discord constructs native render data. */ function rewriteRowInputs(args, shouldHide) {
    var onMask = arguments.length > 2 && arguments[2] !== void 0 ? arguments[2] : ()=>{};
    var changed = false;
    var visit = (arg, depth)=>{
        if (!record(arg)) return arg;
        var info = identity(arg);
        if (info && typeof arg.content === 'string') {
            if (!shouldHide(info)) return arg;
            var safe = redact(arg, true);
            if (safe !== arg) {
                changed = true;
                onMask(info);
            }
            return safe;
        }
        if (depth >= 2) return arg;
        var overrides = {};

        for (var key of [
            ...messageFields,
            'row',
            'data',
            'options'
        ]){
            if (!record(arg[key])) continue;
            var child = visit(arg[key], depth + 1);
            if (child !== arg[key]) overrides[key] = child;
        }
        return Object.keys(overrides).length ? cloneWith(arg, overrides) : arg;
    };
    var rewritten = args.map((arg)=>visit(arg, 0));
    return changed ? rewritten : undefined;
}
/** Fall back to the actual generated native row; preserve its ID, layout and type. */ function redactRenderedRow(row, args, shouldHide) {
    var resolveMessage = arguments.length > 3 && arguments[3] !== void 0 ? arguments[3] : ()=>undefined, onMask = arguments.length > 4 && arguments[4] !== void 0 ? arguments[4] : ()=>{};
    if (!record(row) || !record(row.message) || !validId(row.message.id)) return row;
    var renderedId = row.message.id;
    var reportedChannel = row.message.channel_id ?? row.message.channelId ?? row.channelId ?? row.channel_id;

    var info = identity(row.message);
    if (!info) {
        var examined = args.flatMap((arg)=>record(arg) ? [
                arg,
                arg.message,
                arg.messageRecord,
                arg.rawMessage
            ] : []);
        info = examined.map(identity).find((candidate)=>candidate?.id === renderedId);
    }
    if (!info) info = resolveMessage(renderedId, validId(reportedChannel) ? reportedChannel : undefined);
    if (!info || info.id !== renderedId || validId(reportedChannel) && info.channelId !== reportedChannel || !shouldHide(info)) return row;
    var safeMessage = redact(row.message, false);
    var safeRow = redact(row, false);
    if (safeMessage === row.message && safeRow === row) return row;
    onMask(info);
    return cloneWith(safeRow, {
        message: safeMessage
    });
}var KEY = 'hiddenDMs';
var hidden = new Set();
var observed = new Set();
var removers = [];
var storageListener;
var channelListener;
var supported = false;
var available = false;
function redraw() {
    try {
        unbound.plugins.redrawChat?.();
    } catch (unused) {}
}
function userId() {
    var id = unbound.flux.getStore('User')?.getCurrentUser?.()?.id;
    return validId(id) ? id : undefined;
}
function isHidden(message) {
    if (!hidden.size) return false;
    try {
        var me = userId();
        if (!me || me === message.authorId || !hidden.has(scopeKey({
            userId: me,
            channelId: message.channelId
        }))) return false;
        var channel = unbound.flux.getStore('Channel')?.getChannel?.(message.channelId);
        return channel?.id === message.channelId && isOneToOneDM(channel);
    } catch (unused) {
        return false;
    }
}
function note(message) {
    var me = userId();
    if (me) observed.add(scopeKey({
        userId: me,
        channelId: message.channelId
    }));
}
function lookupMessage(id, channelId) {
    try {
        var me = userId();

        var channel = channelId ?? unbound.flux.getStore('SelectedChannel')?.getChannelId?.();
        if (!me || !validId(channel) || !hidden.has(scopeKey({
            userId: me,
            channelId: channel
        }))) return;
        var store = unbound.flux.getStore('Message');
        var result = identity(store?.getMessage?.(channel, id));
        return result?.id === id && result.channelId === channel ? result : undefined;
    } catch (unused) {
        return undefined;
    }
}
function hook(parent, key) {
    if (!parent || typeof parent[key] !== 'function') return false;
    var installed = [];
    try {
        installed.push(unbound.patcher.before(parent, key, (param)=>{
            var args = param.args;
            try {
                return rewriteRowInputs(args, isHidden, note);
            } catch (unused) {
                return;
            }
        }));
        installed.push(unbound.patcher.after(parent, key, (param)=>{
            var args = param.args, result = param.result;
            try {
                var masked = redactRenderedRow(result, args, isHidden, lookupMessage, note);
                if (masked !== result) return masked;
            } catch (unused) {}
        }));
        removers.push(...installed);
        return true;
    } catch (unused) {
        for (var remove of installed.reverse()){
            try {
                remove();
            } catch (unused) {}
        }
        return false;
    }
}
function installHooks() {
    if (removers.length) return true;



    try {
        var manager = unbound.metro.findByName('RowManager', {
            lazy: false
        });
        if (manager?.prototype && hook(manager.prototype, 'generate')) return true;
    } catch (unused) {}
    try {
        var generator = unbound.metro.findByProps('generateMessageRowData', {
            lazy: false
        });
        if (generator && hook(generator, 'generateMessageRowData')) return true;
    } catch (unused) {}
    try {
        var generator1 = unbound.metro.findByFilePath('modules/messages/native/renderer/RowGenerator.tsx', {
            lazy: false
        });
        if (generator1 && hook(generator1, 'generateMessageRowData')) return true;
    } catch (unused) {}
    return false;
}
function startHiding() {
    try {
        var bucket = unbound.storage.getBucket();
        hidden = loadKeys(bucket.get(KEY, []));
        available = true;

        try {
            storageListener = unbound.storage.onChange((change)=>change.store === 'local.dm-message-cleaner' && (change.key === KEY || change.key == null), ()=>{
                hidden = loadKeys(bucket.get(KEY, []));
                observed.clear();
                if (hidden.size && !supported) supported = installHooks();
                redraw();
            });
        } catch (unused) {}
    } catch (unused) {
        available = false;
        hidden.clear();
    }


    if (hidden.size) supported = installHooks();
    if (supported) redraw();

    try {
        channelListener = unbound.flux.onAction('CHANNEL_SELECT', (param)=>{
            var channelId = param.channelId;
            if (panel && channelId !== panel.channelId) panel=null;
            if (job && channelId !== job.scope.channelId) job.reviewUntil=0;
            try {
                var me = userId();
                if (!supported && me && validId(channelId) && hidden.has(scopeKey({
                    userId: me,
                    channelId
                }))) {
                    supported = installHooks();
                    if (supported) redraw();
                }
            } catch (unused) {}
        });
    } catch (unused) {}
}
function stopHiding() {
    for (var remove of removers.splice(0).reverse()){
        try {
            remove();
        } catch (unused) {}
    }
    try {
        storageListener?.();
    } catch (unused) {}
    storageListener = undefined;
    try {
        channelListener?.();
    } catch (unused) {}
    channelListener = undefined;
    supported = false;
    available = false;
    hidden.clear();
    observed.clear();
    redraw();
}
function visibilityStatus(scope) {
    var key = scopeKey(scope);
    if (!available) return 'Local hide storage is unavailable on this build.';
    if (!hidden.has(key)) return 'Their messages are visible in this DM.';
    if (!supported && (supported = installHooks())) redraw();
    if (!supported) return 'Hide rule saved, but this Discord build did not expose a supported chat renderer.';
    return observed.has(key) ? 'Local hide is enabled. The render filter has masked matching message data this session.' : 'Local hide is saved and the renderer hook is installed. Reopen this DM if old rows remain. No matching message data has been observed yet.';
}
async function setHidden(scope, enable) {
    if (!available) throw new Error('Local hide storage is unavailable. Nothing changed.');
    if (enable && !(supported = installHooks())) return 'This Discord build does not expose a supported chat renderer. Nothing was hidden.';
    var key = scopeKey(scope);
    var next = new Set(hidden);
    if (enable) next.add(key);
    else next.delete(key);
    unbound.storage.getBucket().set(KEY, [
        ...next
    ]);
    hidden = next;
    observed.delete(key);
    try {
        await unbound.storage.persist();
    } catch (unused) {
        redraw();
        return 'The local rule was changed, but saving could not be confirmed. Check /dmclean visibility after restarting.';
    }
    redraw();
    return enable ? 'Local hide saved for this DM. Their messages are masked when rendered; reopen the DM if needed. Run /dmclean visibility to check, or /dmclean unhide to restore them.' : 'Their messages are visible again in this DM. Reopen the conversation if old rows are still masked.';
}var job;
var enabled = false;
var removeCommands;
var PREVIEW_MS = 10 * 60 * 1000;
var privateReply = (content)=>({
        ephemeral: true,
        content: "**DM Cleaner** · "+content
    });
function scopeOf(context) {
    if (context.guild || !isOneToOneDM(context.channel)) throw new Error("Open a one-to-one DM first. Servers and group chats are blocked.");
    return currentScope(context.channel.id);
}
function scopedJob(context) {
    var scope = scopeOf(context);
    if (!job || scope.channelId !== job.scope.channelId || scope.userId !== job.scope.userId) throw new Error("There is no DM cleaner job for this conversation. Run /dmclean scan first.");
    return job;
}
function busy(j) {
    return !!j && [
        'scanning',
        'confirming',
        'deleting'
    ].includes(j.phase);
}
function safeError(e) {

    return e instanceof Error && e.message.length <= 250 && !/[\r\n]/.test(e.message) ? e.message : "An unexpected error occurred. Nothing further will be attempted.";
}
function fail(j, e) {
    j.phase = j.control.cancelled || e instanceof Stopped ? 'stopped' : 'error';
    j.detail = j.phase === 'stopped' ? "Stopped by you." : safeError(e);
    j.plan = [];
    if (enabled && j === job) {
        if (j.phase === 'stopped') unbound.toasts.info('STOPPED');
        else unbound.toasts.warning('FAILED');
    }
}
function startScan(context, from, through) {
    var scope = scopeOf(context);
    if (busy(job)) return privateReply("Another scan or deletion is running. Stop it in the original DM first.");
    if (job && job.phase === "ready" && job.scope.userId === scope.userId && job.scope.channelId === scope.channelId) stopJob(context);
    var range = dateRange(from, through);
    var transport = discordTransport();
    var j = {
        period: (from || through) ? (from || "Start")+" to "+(through || "today")+" UTC" : "All dates",
        scope,
        phase: 'scanning',
        control: {
            cancelled: false,
            paused: false
        },
        examined: 0,
        found: 0,
        deleted: 0,
        expires: 0,
        plan: []
    };
    job = j;
    void (async ()=>{
        try {
            j.plan = await scanHistory(scope, range, j.control, transport, (p)=>{
                j.examined = p.examined;
                j.found = p.found;
            });
            if (!enabled || j.control.cancelled) throw new Stopped();
            j.expires = Date.now() + PREVIEW_MS;
            j.phase = 'ready';
            if (job === j) unbound.toasts.success('SCAN_DONE', {
                count: j.plan.length
            });
        } catch (e) {
            fail(j, e);
        }
    })();
    return privateReply("Scanning this DM only. No messages are being deleted. Use /dmclean status to check progress or /dmclean stop to cancel.");
}
function verifyActiveDM(scope) {
    let selected;
    try { selected = unbound.flux.getStore('SelectedChannel')?.getChannelId?.(); } catch {}
    if (selected !== scope.channelId) throw new Error("I couldn't verify the active DM. Deletion stopped. Reopen the original chat and scan again.");
}
async function confirmDelete(context,reviewedJob) {
    if (job) job.reviewUntil=0;
    var j = scopedJob(context);
    if (j.phase !== 'ready') return privateReply("A completed preview is required. Run /dmclean scan and wait until it is ready.");
    if (Date.now() >= j.expires) {
        j.plan = [];
        j.phase = 'stopped';
        j.detail = "Preview expired. Scan again.";
        return privateReply("The preview expired. Run /dmclean scan again.");
    }
    if (!j.plan.length) return privateReply("No matching messages were found.");
    var transport = discordTransport();
    transport.verifyScope(j.scope); verifyActiveDM(j.scope);
    j.phase = 'confirming';
    var confirmed;
    try {
        confirmed = reviewedJob === j || await unbound.dialogs.confirm('CONFIRM_TITLE', {
            body: 'CONFIRM_BODY',
            bodyVars: {
                count: j.plan.length,
                channel: j.scope.channelId,
                period: j.period
            },
            confirm: 'CONFIRM_BUTTON',
            destructive: true
        });
        if (!enabled || j.control.cancelled || j !== job) throw new Stopped();
        if (Date.now() >= j.expires) throw new Error("The preview expired. Scan again.");
        if (!confirmed) {
            j.phase = 'ready';
            return privateReply("Cancelled. No messages were deleted.");
        }
        transport.verifyScope(j.scope); verifyActiveDM(j.scope);
    } catch (e) {
        fail(j, e);
        return privateReply(j.detail ?? "Cancelled.");
    }
    j.phase = 'deleting';
    var snapshot = j.plan;
    void (async ()=>{
        try {
            await deleteHistory(j.scope, snapshot, j.control, transport, (p)=>{
                j.deleted = p.deleted;
            });
            if (!enabled || j.control.cancelled) throw new Stopped();
            j.phase = 'complete';
            j.plan = [];
            if (job === j) unbound.toasts.success('DONE', {
                count: j.deleted
            });
        } catch (e) {
            fail(j, e);
        }
    })();
    return privateReply(`Deleting the ${snapshot.length} previewed messages one at a time. Run /cleaner for progress. Enter pause or stop in its reply field.`);
}
function status(context) {
    var j = scopedJob(context);
    if (j.phase === 'ready' && Date.now() >= j.expires) {
        j.plan = [];
        j.phase = 'stopped';
        j.detail = "Preview expired; scan again.";
    }
    var phase = j.control.cancelled && busy(j) ? 'stopping after current request' : j.phase === 'deleting' && j.control.paused ? 'paused (an in-flight request may finish)' : j.phase;
    var ready = j.phase === 'ready' && j.plan.length ? "\nUse /dmclean delete to confirm this preview." : "";
    return privateReply(`DM Cleaner: ${phase}\nMessages examined: ${j.examined}\nYour matching messages: ${j.found}\nDeleted: ${j.deleted}${ready}${j.detail ? "\n" + j.detail : ""}`);
}
function setPause(context, paused) {
    var j = scopedJob(context);
    if (j.phase !== 'deleting' || j.control.cancelled) return privateReply(paused ? "No active deletion to pause." : "No active deletion to resume.");
    j.control.paused = paused;
    return privateReply(paused ? "Paused. The current network request may still finish." : "Resumed.");
}
function stopJob(context) {
    var j = scopedJob(context);
    if (!busy(j) && j.phase !== 'ready') return privateReply("There is no active job to stop.");
    j.control.cancelled = true;
    j.control.paused = false;
    if (j.phase === 'ready') {
        j.phase = 'stopped';
        j.plan = [];
    }
    if (j.phase === 'confirming') unbound.dialogs.dismissAll();
    return privateReply("Stop requested. No further deletion requests will start; an in-flight request may finish.");
}
function rangeCalendar(selection) {
    const React = unbound.metro.common.React;
    const RN = unbound.metro.common.ReactNative;
    if (!React?.createElement || !React.useState || !RN?.View || !RN.Text || !RN.Pressable) return undefined;
    const h=React.createElement;
    const View=RN.View, Text=RN.Text, Press=RN.Pressable;
    const today=new Date().toISOString().slice(0,10);
    const max=Number(today.slice(0,4))*12+Number(today.slice(5,7))-1;
    const min=2015*12;
    const months=['January','February','March','April','May','June','July','August','September','October','November','December'];
    const line={flexDirection:'row',alignItems:'center'};
    const white='#F4F6FF', muted='#B4BED8', accent='#AAF2DE';
    function label(text,style,key) {
        return h(Text,{key,numberOfLines:1,adjustsFontSizeToFit:true,style:{color:white,fontSize:14,textAlign:'center',...style}},text);
    }
    return function Calendar(){
        const [page,setPage]=React.useState(max);
        const [dates,setDates]=React.useState({start:selection.start||null,end:selection.end||null});
        const year=Math.floor(page/12), month=page%12;
        const first=new Date(Date.UTC(year,month,1)).getUTCDay();
        const count=new Date(Date.UTC(year,month+1,0)).getUTCDate();
        function update(start,end){
            selection.start=start;selection.end=end;
            setDates({start,end});
        }
        function choose(iso){
            if (iso>today) return;
            if (!dates.start || dates.end || iso<dates.start) update(iso,null);
            else update(dates.start,iso);
        }
        function jump(offset,caption,name){
            const dest=Math.max(min,Math.min(max,page+offset));
            return h(Press,{key:name,accessibilityLabel:name,accessibilityRole:'button',disabled:dest===page,
                onPress:()=>setPage(dest),style:{width:32,height:36,justifyContent:'center'}},
                label(caption,{fontSize:23,color:dest===page?'#566078':accent}));
        }
        function dayCell(slot){
            const d=slot-first+1;
            if(d<1 || d>count)return h(View,{key:slot,style:{flex:1}});
            const iso=new Date(Date.UTC(year,month,d)).toISOString().slice(0,10);
            const edge=iso===dates.start || iso===dates.end;
            const inside=dates.end && iso>dates.start && iso<dates.end;
            const future=iso>today;
            return h(Press,{key:slot,accessibilityRole:'button',accessibilityLabel:iso,
                accessibilityState:{disabled:future,selected:!!(edge||inside)},disabled:future,
                onPress:()=>choose(iso),style:{flex:1,height:33,alignItems:'center',justifyContent:'center',
                    borderRadius:edge?9:0,backgroundColor:edge?accent:inside?'#29504F':'transparent'}},
                label(String(d),{fontSize:14,fontWeight:edge?'800':'500',color:future?'#656E84':edge?'#102724':iso===today?accent:white}));
        }
        const rows=[];
        for(let w=0;w<Math.ceil((first+count)/7);w++){
            const cells=[];
            for(let k=0;k<7;k++)cells.push(dayCell(w*7+k));
            rows.push(h(View,{key:w,style:line},...cells));
        }
        return h(View,{style:{backgroundColor:'#171C29',borderRadius:14,padding:8,marginVertical:4}},
            label(!dates.start?'Tap a start date':!dates.end?'Tap the end date or the same day again':'Range selected · UTC',{fontSize:13,color:accent,fontWeight:'600'}),
            h(View,{style:line},jump(-12,'«','Previous year'),jump(-1,'‹','Previous month'),
                label(months[month]+' '+year,{flex:1,fontWeight:'700'}),jump(1,'›','Next month'),jump(12,'»','Next year')),
            h(View,{style:line},...['Su','Mo','Tu','We','Th','Fr','Sa'].map(s=>label(s,{flex:1,fontSize:12,color:muted},s))),
            ...rows,
            h(View,{style:line},label((dates.start||'Start')+'  →  '+(dates.end||'End'),{flex:1,fontSize:13,fontWeight:'600'}),
                h(Press,{accessibilityRole:'button',accessibilityLabel:'Clear dates',onPress:()=>update(null,null),style:{padding:8}},label('Clear',{color:accent,fontSize:13}))));
    };
}

var panel = null;
function openCleaner(context) {
    const owner = scopeOf(context);
    if(job) job.reviewUntil=0;
    if (panel) return privateReply("I already have a menu open. Close it first.");
    if (!unbound.dialogs.showDialog) return privateReply("I need a newer Unbound for buttons. You can still use /dmclean scan or /dmclean hide.");
    const session = {channelId:owner.channelId};
    panel = session;
    function current() {
        if (!enabled || panel !== session) return false;
        try {
            const active = unbound.flux.getStore('SelectedChannel')?.getChannelId?.();
            const scope = scopeOf(context);
            if ((!active || active === owner.channelId) && scope.userId === owner.userId && scope.channelId === owner.channelId) return true;
        } catch {}
        panel = null;
        return false;
    }
    function close() { if (panel === session) panel = null; }
    function draw(answer, range) {
        if (!current()) return;
        const j = job && job.scope.channelId === owner.channelId && job.scope.userId === owner.userId ? job : null;
        if (j && j.phase === 'ready') status(context);
        const buttons = [];
        let used = false;
        function add(label, action, variant) {
            buttons.push({label, variant:variant || 'secondary', onPress:async ()=>{
                if (used || !current()) return;
                used = true;
                let result;
                try { result = await action(); }
                catch (err) { result = {text:safeError(err)}; }
                if (!current()) return;
                try { draw(result?.text || result?.content, result?.range); }
                catch { close(); unbound.toasts.warning('MENU_FAILED'); }
            }});
        }
        let detail = '';
        const refresh = ()=>({text:"Here's the latest."});
        let content;
        if (range==='calendar' && !busy(job)) {
            const selection={start:null,end:null};
            content=rangeCalendar(selection);
            detail=content?'Include both dates in UTC. Use ‹ › for months and « » for years.':
                'Calendar unavailable. Use /dmclean scan with from and through in YYYY-MM-DD format.';
            if (content) add('Preview dates',()=>{
                if (!selection.start || !selection.end) return {text:'No scan started. Select both dates. If the calendar is missing, use /dmclean scan with from and through.'};
                const result=startScan(context,selection.start,selection.end);
                if (job!==j && job?.phase==='scanning') {
                    job.period=selection.start+' through '+selection.end+' UTC';
                    return {text:'Scanning '+job.period+'. Tap Refresh to see progress.'};
                }
                return result;
            },'primary');
            add('Back',()=>({range:true}));
        } else if (range && !busy(job)) {

            detail = "I'll count only your messages. Deletion always starts with the oldest match, after you confirm.";
            function addPeriod(days) {
                add(days ? 'Last '+days+' days (UTC)' : 'All my messages', ()=>{
                    const from = days ? new Date(Date.now()-(days-1)*86400000).toISOString().slice(0,10) : undefined;
                    const result = startScan(context, from);
                    if (job && job !== j && job.phase === 'scanning') {
                        job.period = from ? 'Since '+from+' UTC' : 'All dates';
                        return {text:"I'm checking this DM. Tap Refresh after the scan finishes."};
                    }
                    return result;
                });
            }
            add('Choose dates',()=>({range:'calendar'}),'primary');
            addPeriod(7);
            addPeriod(30);
            addPeriod(0);
            add('Back', ()=>({}));
        } else if (j && busy(j)) {
            detail = j.phase === 'scanning' ? 'Checked '+j.examined+' so far. Found '+j.found+' from you.' :
                j.phase === 'confirming' ? 'Waiting for your decision.' :
                (j.control.paused ? 'Paused. ' : '')+'Deleted '+j.deleted+' of '+j.found+', oldest first.';
            if (j.control.cancelled) detail = 'Stopping after the current request.';
            add('Refresh', refresh, 'primary');
            if (!j.control.cancelled && j.phase === 'deleting') {
                const paused = j.control.paused;
                add(paused ? 'Resume' : 'Pause', ()=>job === j ? setPause(context,!paused) : refresh());
            }
            if (!j.control.cancelled && j.phase !== 'confirming')
                add('Stop', ()=>job === j && busy(j) ? stopJob(context) : refresh());
        } else {
            if (j && j.phase === 'ready' && j.plan.length) {
                detail = (j.period || 'Current scan')+' · '+Math.ceil((j.expires-Date.now())/60000)+' min left\nI found '+j.plan.length+' of your messages. Oldest first, starting '+new Date(j.plan[0].sent).toISOString().slice(0,10)+' UTC.';
                add('Review deletion ('+j.plan.length+')', async ()=>{
                    if (job !== j || j.phase !== 'ready') return refresh();
                    const reply = await confirmDelete(context);
                    return j.phase === 'deleting' ? {text:"I started deleting. You can pause or stop here."} : reply;
                }, 'destructive');
                add('Discard preview', ()=>{
                    if (job !== j || j.phase !== 'ready') return refresh();
                    stopJob(context);
                    return {text:'I cleared the preview. No messages were deleted.'};
                });
            } else {
                if (j) detail = j.phase === 'ready' ? 'I found no messages from you in that range.' :
                    j.phase === 'complete' ? 'Finished. I deleted '+j.deleted+' of your messages.' :
                    (j.detail || 'Stopped.')+' Confirmed deletions: '+j.deleted+'.';
                if (busy(job)) detail = "I'm busy in another DM. Finish there first.";
                else add('Scan my messages', ()=>({range:true}), 'primary');
            }
            const hide = !hidden.has(scopeKey(owner));
            add(hide ? 'Hide their messages' : 'Show their messages', async ()=>{
                const msg = await setHidden(owner,hide);
                return {text:msg.startsWith('Local hide saved') ? "I'll mask their messages here. Reopen the DM if needed. This only changes your screen." : msg};
            });
            if (!hide) add('Check hiding', ()=>({text:visibilityStatus(owner)}));
        }
        const body = [answer,detail].filter(Boolean).join('\n\n') ||
            "What would you like to do? I can scan your messages or hide theirs on this device.";
        unbound.dialogs.showDialog({title:'DM Cleaner  ·  Only you',body,content,buttons,cancel:'Close',
            onCancel:close,onDismiss:()=>{ if (!used) close(); }});
    }
    if (!current()) return privateReply("I couldn't verify the active DM. Reopen this conversation and try /cleaner again.");
    try { draw(); } catch (err) { close(); return privateReply("Dialog failed to open. Try /cleaner again or use /dmclean status."); }
    return privateReply("I've opened your controls. Only you can see my replies. Closing the menu leaves active jobs running. Use /cleaner to reopen it.");
}

const helpText = "What would you like me to do?\n"+
    "1 · scan my messages\n2 · hide theirs here\n3 · show theirs again\n4 · check progress\n5 · check hiding\n"+
    "For older messages, try `the start till 2026-12-31`.\nUse the **reply** field of `/cleaner` for every answer. Plain DM text goes to the other person.";
async function written(context,input) {
    const scope = scopeOf(context);
    const word = String(input ?? '').trim().toLowerCase().replace(/\s+/g,' ');
    const j = job && job.scope.channelId === scope.channelId && job.scope.userId === scope.userId ? job : null;
    if (j && j.phase === 'ready') status(context);
    if (j && word !== 'delete' && !word.startsWith('confirm ')) j.reviewUntil = 0;
    if (word === 'help' || word === 'menu' || (!word && !j)) return privateReply(helpText);
    const wantsScan = /^(?:1|7|30|all|scan|from|start|the start|the beginning|beginning|until|through|till)\b/.test(word) ||
        (!word.startsWith('confirm') && /\d{1,4}[-/.]\d/.test(word));
    if (wantsScan && j && j.phase==='scanning') {
        stopJob(context);
        return privateReply("I stopped the earlier scan. No new scan started. Send your date choice again when it stops.");
    }
    if (wantsScan && busy(job)) return privateReply("Another scan or deletion is running. Finish it in the original DM first.");
    if (wantsScan && j?.phase==='ready') stopJob(context);
    if (word === '1' || word === 'scan') return privateReply("Which dates? Enter `the start till 2026-12-31` with your own end date, `7` or `30` for recent days, or `all` for the whole DM. Use the **reply** field of `/cleaner`. Dates include the full day in UTC.");
    const period = /^(?:scan )?(?:from )?(?:the )?(?:start|beginning) (?:till|until|to|through) (\d{4}-\d{2}-\d{2})$/.exec(word);
    if (period) {
        const end = period[1];
        dateRange(undefined,end);
        const result = startScan(context,undefined,end);
        if (job === j || job?.phase !== 'scanning') return result;
        job.period = 'From the start through '+end+' (inclusive, UTC)';
        return privateReply("I'm counting your messages from the start through "+end+" UTC, including that whole day. Nothing has been deleted. Run `/cleaner` to see your count.");
    }
    if (/^(scan )?(7|30|all)$/.test(word)) {
        const days = word.replace(/^scan /,'');
        const from = days === 'all' ? undefined : new Date(Date.now()-(Number(days)-1)*86400000).toISOString().slice(0,10);
        const answer = startScan(context,from);
        if (job === j || job?.phase !== 'scanning') return answer;
        return privateReply("I'm scanning your messages. Nothing has been deleted. Run `/cleaner` for progress or enter `stop` in its **reply** field.");
    }
    if (wantsScan) return privateReply("No new scan started. Use `the start till YYYY-MM-DD` in the **reply** field, or enter `7`, `30`, or `all`.");
    if (word === '2' || word === 'hide') return privateReply(await setHidden(scope,true));
    if (word === '3' || word === 'show' || word === 'unhide') return privateReply(await setHidden(scope,false));
    if (word === '5' || word === 'visibility') return privateReply(visibilityStatus(scope));
    if (!j) return privateReply("There's no scan for this DM yet.\n"+helpText);
    if (word === 'stop' || word === 'cancel') return stopJob(context);
    if (word === 'pause' || word === 'resume') return setPause(context,word === 'pause');
    if (word === 'delete') {
        if (j.phase !== 'ready' || !j.plan.length) return privateReply("I need a completed scan with matching messages first. Enter `scan` in `/cleaner`.");
        verifyActiveDM(scope);
        const now = Date.now();
        j.reviewUntil = Math.min(j.expires,now+60000);
        const seconds = Math.ceil((j.reviewUntil-now)/1000);
        return privateReply("Permanently delete "+j.plan.length+" of your messages in this DM? "+j.period+". Oldest first. This cannot be undone. Automated deletion can violate Discord's rules.\nWithin "+seconds+" seconds, enter `confirm "+j.plan.length+"` in the **reply** field of `/cleaner`, or enter `cancel`.");
    }
    if (word.startsWith('confirm')) {
        const approved = j.phase === 'ready' && j.plan.length && Date.now()<j.reviewUntil && word === 'confirm '+j.plan.length;
        j.reviewUntil=0;
        if (!approved) return privateReply("I couldn't match that confirmation. No new deletion started. Enter `delete` to review again.");
        return confirmDelete(context,j);
    }
    if (word && word !== '4' && word !== 'status' && word !== 'refresh') {
        if (j.phase === 'ready' || j.phase === 'scanning') {
            stopJob(context);
            return privateReply("I didn't recognize that, so I cancelled the previous scan or preview.\n"+helpText);
        }
        return privateReply("I didn't recognize that.\n"+helpText);
    }
    if (j.phase === 'ready') return privateReply(j.plan.length ?
        "I found "+j.plan.length+" of your messages. "+j.period+". Enter `delete` to review or `cancel` to discard this preview in the **reply** field of `/cleaner`." :
        "I found no messages from you in that range. Enter `scan` to try again.");
    if (j.phase === 'scanning') return privateReply("I've checked "+j.examined+" messages and found "+j.found+" from you. Run `/cleaner` again for progress or use `stop`.");
    if (j.phase === 'deleting') return privateReply("Deleted "+j.deleted+" of "+j.found+". "+(j.control.cancelled ? "Stopping after this request." : "Enter "+(j.control.paused ? "`resume`" : "`pause`")+" or `stop` in the **reply** field."));
    return privateReply((j.detail || (j.phase==='complete'?'Finished.':'Stopped.'))+" Confirmed deletions: "+j.deleted+".\n"+helpText);
}

function protectedCommand(handler) {
    return async function reply(args,context) {
        try { return await handler(args,context); }
        catch(err) { return privateReply(safeError(err)); }
    };
}
function start() {
    enabled = true;
    startHiding();
    const tree = {
        cleaner: {description:'MENU',options:{reply:unbound.commands.option.string({description:'REPLY',required:false})},execute:protectedCommand((args,context)=>args?.reply?.trim() ? written(context,args.reply) : openCleaner(context))},
        dmhide: {description:'HIDE',execute:protectedCommand(async (_args,context)=>privateReply(await setHidden(scopeOf(context),true)))},
        dmshow: {description:'UNHIDE',execute:protectedCommand(async (_args,context)=>privateReply(await setHidden(scopeOf(context),false)))},
        dmclean: {
            description: 'ROOT',
            subcommands: {
                scan: {
                    description: 'SCAN',
                    options: {
                        from: unbound.commands.option.string({
                            description: 'FROM',
                            required: false
                        }),
                        through: unbound.commands.option.string({
                            description: 'THROUGH',
                            required: false
                        })
                    },
                    execute: protectedCommand((param, context)=>{
                        var from = param.from, through = param.through;
                        return startScan(context, from, through);
                    })
                },
                delete: {
                    description: 'DELETE',
                    execute: protectedCommand((_options, context)=>confirmDelete(context))
                },
                status: {
                    description: 'STATUS',
                    execute: protectedCommand((_options, context)=>status(context))
                },
                pause: {
                    description: 'PAUSE',
                    execute: protectedCommand((_options, context)=>setPause(context, true))
                },
                resume: {
                    description: 'RESUME',
                    execute: protectedCommand((_options, context)=>setPause(context, false))
                },
                stop: {
                    description: 'STOP',
                    execute: protectedCommand((_options, context)=>stopJob(context))
                },
                hide: {
                    description: 'HIDE',
                    execute: protectedCommand(async (_options, context)=>privateReply(await setHidden(scopeOf(context), true)))
                },
                unhide: {
                    description: 'UNHIDE',
                    execute: protectedCommand(async (_options, context)=>privateReply(await setHidden(scopeOf(context), false)))
                },
                visibility: {
                    description: 'VISIBILITY',
                    execute: protectedCommand((_options, context)=>privateReply(visibilityStatus(scopeOf(context))))
                }
            }
        }
    };
    removeCommands = unbound.commands.register(tree);
}
function stop() {
    enabled = false;
    panel = null;
    stopHiding();
    if (job) {
        job.control.cancelled = true;
        job.control.paused = false;
        job.plan = [];
    }
    job = undefined;
    unbound.dialogs.dismissAll();
    removeCommands?.();
    removeCommands = undefined;
}
return {
  start: start,
  stop: stop
};
})();return this.__plugin;}})