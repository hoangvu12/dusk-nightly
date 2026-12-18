import { z } from "zod";

import { APPROVAL_MODES } from "../../shared/approval-mode.ts";
import { workOriginSchema } from "../peer-provenance.ts";
import { linkRoute } from "../device-link/route.ts";

export const remoteScope = z.object({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() });
const modelSelection = z.object({ instanceId: z.string().min(1), model: z.string().min(1) });

export const remoteThreadState = z.enum(["running", "queued", "waiting-on-you", "done", "failed"]);
export type RemoteThreadState = z.infer<typeof remoteThreadState>;

export const remoteParent = z.object({ botId: z.string().min(1), botName: z.string(), threadId: z.string().min(1) });

export const startRemoteThread = linkRoute("remote-thread-start",
  z.object({
    parent: remoteParent,
    title: z.string().trim().min(1).max(80),
    message: z.string().trim().min(1).max(100_000),
    modelSelection,
    engineNamed: z.boolean().default(true),
    origin: workOriginSchema,
    botId: z.string().min(1),
    ownerDeviceId: z.string().min(1).optional(),
    botName: z.string(),
    plain: z.boolean(),
    approvalMode: z.enum(APPROVAL_MODES),
    toolScope: remoteScope.optional(),
    computerAllowed: z.boolean(),
    depth: z.number().int().min(1).default(1),
  }),
  z.object({ threadId: z.string(), botId: z.string(), title: z.string(), state: remoteThreadState, position: z.number().int().optional(), error: z.string().optional(), warning: z.string().optional() }));

export const reportRemoteThread = linkRoute("remote-thread-report",
  z.object({ threadId: z.string().min(1), parentThreadId: z.string().min(1), ok: z.boolean(), result: z.string() }),
  z.object({ delivered: z.boolean() }));

export const remoteThreadStates = linkRoute("remote-thread-states",
  z.object({ threadIds: z.array(z.string().min(1)).max(500) }),
  z.object({ states: z.record(z.string(), remoteThreadState), lastActivityAt: z.record(z.string(), z.number()).optional() }));
