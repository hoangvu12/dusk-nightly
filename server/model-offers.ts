type Offering = { instanceId: string; models: { default?: string; options: ReadonlyArray<{ id: string }> } };

const CLOSEST_SHOWN = 10;

const offeredIds = (instance: Offering) => [...new Set([...(instance.models.default ? [instance.models.default] : []), ...instance.models.options.map((option) => option.id)])];

/** The instance ids that offer `model`, for a refusal a bot can correct itself from. */
export function instancesOffering(instances: ReadonlyArray<Offering>, model: string): string {
  const ids = instances.filter((instance) => offeredIds(instance).includes(model)).map((instance) => `"${instance.instanceId}"`);
  return ids.length ? `; "${model}" is offered by instance ${ids.join(", ")}` : `; no instance offers "${model}". See list_engines for the instance ids`;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

const distance = (asked: string, id: string) => {
  const tail = id.split("/").slice(-asked.split("/").length).join("/");
  return Math.min(editDistance(asked.toLowerCase(), id.toLowerCase()), editDistance(asked.toLowerCase(), tail.toLowerCase()));
};

export function offeredModel(instance: Offering, model: string): { ok: true; model: string } | { ok: false; error: string } {
  const ids = offeredIds(instance);
  if (ids.includes(model)) return { ok: true, model };
  const prefixed = ids.filter((id) => id.endsWith(`/${model}`));
  if (prefixed.length === 1) return { ok: true, model: prefixed[0]! };
  const quoted = (list: string[]) => list.map((id) => `"${id}"`);
  if (prefixed.length > 1) return { ok: false, error: `model "${model}" could be ${quoted(prefixed).join(" or ")} on instance "${instance.instanceId}": use one of these ids` };
  const closest = ids.map((id) => ({ id, far: distance(model, id) })).sort((a, b) => a.far - b.far).slice(0, CLOSEST_SHOWN).map(({ id }) => id);
  return { ok: false, error: `model "${model}" is not offered by instance "${instance.instanceId}"${closest.length ? `; it offers ${quoted(closest).join(", ")}` : ""}. See list_models for every id it offers.` };
}
