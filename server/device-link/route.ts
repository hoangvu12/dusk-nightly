import { z } from "zod";

export interface LinkRoute<In extends z.ZodType, Out extends z.ZodType> {
  name: string;
  input: In;
  output: Out;
}

export function linkRoute<In extends z.ZodType, Out extends z.ZodType>(name: string, input: In, output: Out): LinkRoute<In, Out> {
  if (!/^[\w-]+$/.test(name)) throw new Error(`a device link route name is letters, digits, - and _: ${name}`);
  return { name, input, output };
}

/** Only the owner's own Devices get as far as a handler. */
export interface LinkCaller {
  id: string;
  address: string;
}

export class DeviceLinkError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const deviceSettings = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  alwaysOn: z.boolean().optional(),
}).strict();

export const deviceIdentity = z.object({ id: z.string().min(1), name: z.string(), alwaysOn: z.boolean(), platform: z.string().optional() });
