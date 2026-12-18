import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Minus, Plus } from "../../icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { JsonValue } from "../../../shared/json";
import { uiInputValue, uiString, type UiComponent, type UiScope } from "../../../shared/ui-card";
import type { WidgetNode, WidgetValues } from "../../../shared/widget";
import {
  WIDGET_FIELD_ACTION, WidgetCheckbox, WidgetDatePicker, WidgetFormProvider, widgetFieldId, type WidgetForm,
} from "../widget/WidgetControls";
import { WIDGET_CAPTION, WIDGET_FIELD_SHARE, WidgetFieldView } from "../widget/WidgetFields";
import { WidgetTimePicker } from "../widget/WidgetTimePicker";

export interface UiInputPlace {
  uid: string;
  card: { components: UiComponent[]; dataModel?: JsonValue; done?: true };
  enter(componentId: string, scope: UiScope, value: JsonValue): void;
}

const COLUMN = { axis: "col", gap: 8 } as const;

function form(uid: string, locked: boolean, values: WidgetValues, set: (name: string, value: string | boolean) => void, labels: Record<string, string>): WidgetForm {
  return {
    uid, values, setValue: set, other: {}, chooseOther: () => {}, setOther: () => {}, locked, errorId: `${uid}-error`,
    fields: new Map(Object.entries(labels).map(([name, label]) => [name, { name, type: "Input", label, node: { type: "Input", id: name } }])),
    actions: new Map(), press: () => {}, imagesAllowed: false, allowImages: () => {}, labelled: new Set(), compact: false, name: "", choices: new Map(),
  };
}

const fieldName = (id: string, scope: UiScope) => `${id}${scope.path}`.replace(/[^\w-]/g, "-");

const DATE = /^\d{4}-\d{2}-\d{2}/;
const TIME = /(?:^|T)(\d{2}:\d{2})$/;

function dateTimeParts(value: string) {
  return { date: DATE.exec(value)?.[0] ?? "", time: TIME.exec(value)?.[1] ?? "" };
}

const CHIP =
  "inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-3 text-[13px] font-medium leading-[18px] transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-focus peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-composer peer-disabled:cursor-not-allowed";
const CHIP_OFF = "bg-ink/[0.07] text-ink-secondary hover:bg-ink/[0.12] hover:text-ink";
const CHIP_ON = "bg-ink text-app hover:bg-[color-mix(in_srgb,var(--color-ink)_88.5%,var(--color-menu))]";

function Caption({ id, htmlFor, children }: { id?: string; htmlFor?: string; children: ReactNode }) {
  return htmlFor
    ? <label id={id} htmlFor={htmlFor} dir="auto" className={WIDGET_CAPTION}>{children}</label>
    : <div id={id} dir="auto" className={WIDGET_CAPTION}>{children}</div>;
}

function NumberStepper({ id, label, value, min, max, step, disabled, set }: {
  id: string; label: string; value: number; min?: number; max?: number; step: number; disabled: boolean; set: (value: number) => void;
}) {
  const [typed, setTyped] = useState(String(value));
  useEffect(() => setTyped(String(value)), [value]);
  const fits = (next: number) => Number.isFinite(next) && !(min !== undefined && next < min) && !(max !== undefined && next > max);
  const by = (delta: number) => {
    const next = Math.round((value + delta) * 1e6) / 1e6;
    if (fits(next)) set(next);
  };
  return (
    <div role="group" aria-label={label} className={cn("inline-flex h-10 shrink-0 items-center gap-0.5 self-start pointer-coarse:h-11 rounded-[10px] bg-ink/[0.04] px-1.5 transition-[background-color] duration-150", disabled ? "opacity-60" : "hover:bg-ink/[0.06]")}>
      <button type="button" aria-label={t("uiCard.fewer")} disabled={disabled || !fits(value - step)} onClick={() => by(-step)} className={cn(WIDGET_FIELD_ACTION, "disabled:cursor-not-allowed disabled:opacity-40")}>
        <Minus aria-hidden="true" size={14} />
      </button>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        aria-label={label}
        disabled={disabled}
        value={typed}
        onChange={(event) => {
          setTyped(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value.trim() && fits(next)) set(next);
        }}
        onBlur={() => setTyped(String(value))}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          by(event.key === "ArrowUp" ? step : -step);
        }}
        className="h-7 w-9 rounded-md bg-transparent pointer-coarse:h-11 pointer-coarse:w-11 text-center text-[14px] font-medium tabular-nums text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed"
      />
      <button type="button" aria-label={t("uiCard.more")} disabled={disabled || !fits(value + step)} onClick={() => by(step)} className={cn(WIDGET_FIELD_ACTION, "disabled:cursor-not-allowed disabled:opacity-40")}>
        <Plus aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

export function UiCardInput({ component, scope, at, style }: { component: UiComponent; scope: UiScope; at: UiInputPlace; style?: CSSProperties }): ReactNode {
  const { id } = component;
  const data = at.card.dataModel;
  const name = fieldName(id, scope);
  const uid = `${at.uid}-${name}`;
  const locked = at.card.done === true;
  const label = uiString(component.label, scope, data) || undefined;
  const accessibility = component["@accessibility"];
  const spoken = label ?? (accessibility && typeof accessibility === "object" && !Array.isArray(accessibility) ? uiString(accessibility.label, scope, data) : "");
  const current = uiInputValue(at.card, component, scope);
  const enter = (value: JsonValue) => at.enter(id, scope, value);
  const wrap = (children: ReactNode, className = "flex min-w-0 flex-col gap-1.5") => (
    <div data-ui-component={id} style={style} className={className}>{children}</div>
  );
  const text = typeof current === "string" ? current : "";

  switch (component.component) {
    case "TextField": {
      const long = component.variant === "longText";
      const node: WidgetNode = {
        type: long ? "Textarea" : "Input", id, name, label: spoken, placeholder: uiString(component.placeholder, scope, data) || undefined,
        ...(component.variant === "number" ? { inputType: "number" } : {}),
      };
      return wrap(
        <WidgetFormProvider value={form(uid, locked, { [name]: text }, (_, value) => enter(String(value)), { [name]: spoken })}>
          <WidgetFieldView node={node} where={COLUMN} />
        </WidgetFormProvider>,
        "min-w-0",
      );
    }
    case "CheckBox":
      return wrap(
        <WidgetFormProvider value={form(uid, locked, { [name]: current === true }, (_, value) => enter(value === true), { [name]: spoken })}>
          <WidgetCheckbox node={{ type: "Checkbox", id, name, label: spoken }} />
        </WidgetFormProvider>,
        "min-w-0",
      );
    case "ChoicePicker": {
      const many = component.variant === "multipleSelection";
      const options = (Array.isArray(component.options) ? component.options : []).flatMap((option) =>
        option && typeof option === "object" && !Array.isArray(option) && typeof option.value === "string"
          ? [{ value: option.value, label: uiString(option.label, scope, data) || option.value }] : []);
      const picked = Array.isArray(current) ? current.filter((one): one is string => typeof one === "string") : [];
      const pick = (value: string, on: boolean) => enter(many ? options.map((option) => option.value).filter((one) => (one === value ? on : picked.includes(one))) : on ? [value] : []);
      if (component.displayStyle === "chips") {
        return wrap(
          <fieldset disabled={locked} className={cn("m-0 min-w-0 border-0 p-0", locked && "opacity-60")}>
            <legend dir="auto" className={cn(WIDGET_CAPTION, "mb-1.5 p-0")}>{spoken}</legend>
            <div className="flex flex-wrap gap-1.5">
              {options.map((option) => {
                const on = picked.includes(option.value);
                const optionId = `${uid}-${option.value}`;
                return (
                  <span key={option.value} className="relative inline-flex">
                    <input
                      id={optionId}
                      type={many ? "checkbox" : "radio"}
                      name={uid}
                      value={option.value}
                      checked={on}
                      onChange={(event) => pick(option.value, event.target.checked)}
                      className="peer sr-only"
                    />
                    <label htmlFor={optionId} dir="auto" className={cn(CHIP, on ? CHIP_ON : locked ? "bg-ink/[0.07] text-ink-secondary" : CHIP_OFF)}>{option.label}</label>
                  </span>
                );
              })}
            </div>
          </fieldset>,
          "min-w-0",
        );
      }
      if (!many) {
        return wrap(
          <WidgetFormProvider value={form(uid, locked, { [name]: picked[0] ?? "" }, (_, value) => pick(String(value), true), { [name]: spoken })}>
            <WidgetFieldView node={{ type: "Select", id, name, label: spoken, options }} where={COLUMN} />
          </WidgetFormProvider>,
          "min-w-0",
        );
      }
      const values = Object.fromEntries(options.map((option) => [option.value, picked.includes(option.value)]));
      return wrap(
        <div role="group" aria-labelledby={`${uid}-label`} className="flex min-w-0 flex-col">
          <Caption id={`${uid}-label`}>{spoken}</Caption>
          <WidgetFormProvider value={form(uid, locked, values, (value, on) => pick(value, on === true), Object.fromEntries(options.map((option) => [option.value, option.label])))}>
            {options.map((option) => <WidgetCheckbox key={option.value} node={{ type: "Checkbox", id: option.value, name: option.value, label: option.label }} />)}
          </WidgetFormProvider>
        </div>,
        "min-w-0",
      );
    }
    case "Slider": {
      const min = typeof component.min === "number" ? component.min : 0;
      const max = typeof component.max === "number" ? component.max : min + 1;
      const value = typeof current === "number" ? current : min;
      const steps = typeof component.steps === "number" ? component.steps : 100;
      return wrap(
        <>
          <div className="flex min-w-0 items-baseline gap-2">
            <Caption htmlFor={uid}>{spoken}</Caption>
            <output htmlFor={uid} className="ms-auto text-[13px] leading-[18px] tabular-nums text-ink-secondary">{value.toLocaleString(undefined, { maximumFractionDigits: 2 })}</output>
          </div>
          <input
            id={uid}
            type="range"
            min={min}
            max={max}
            step={(max - min) / steps}
            value={value}
            disabled={locked}
            onChange={(event) => enter(Number(event.target.value))}
            className="h-5 w-full cursor-pointer rounded-full pointer-coarse:h-11 accent-(--color-ink) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-45"
          />
        </>,
        "flex min-w-0 flex-col gap-1",
      );
    }
    case "NumberStepper": {
      const min = typeof component.min === "number" ? component.min : undefined;
      const value = typeof current === "number" ? current : min ?? 0;
      return wrap(
        <>
          <span dir="auto" className="min-w-0 text-[14px] leading-5 text-ink-secondary" aria-hidden="true">{spoken}</span>
          <span className="flex-1" />
          <NumberStepper id={uid} label={spoken} value={value} min={min} max={typeof component.max === "number" ? component.max : undefined}
            step={typeof component.step === "number" ? component.step : 1} disabled={locked} set={enter} />
        </>,
        "flex min-w-0 items-center gap-2",
      );
    }
    case "DateTimeInput": {
      const parts = dateTimeParts(text);
      const join = (date: string, time: string) => enter(date && time ? `${date}T${time}` : date || time);
      const bound = (field: "min" | "max") => uiString(component[field], scope, data);
      const both = component.enableDate === true && component.enableTime === true;
      const values = { [`${name}-date`]: parts.date, [`${name}-time`]: parts.time };
      const set = (field: string, value: string | boolean) => (field.endsWith("-date") ? join(String(value), parts.time) : join(parts.date, String(value)));
      const date = component.enableDate === true && (
        <div className="flex min-w-0 flex-col" style={{ flex: WIDGET_FIELD_SHARE }}>
          <WidgetDatePicker node={{ type: "DatePicker", id, name: `${name}-date`, min: DATE.exec(bound("min"))?.[0], max: DATE.exec(bound("max"))?.[0] }} bare={false} />
        </div>
      );
      const time = component.enableTime === true && (
        <div className="flex min-w-0 flex-col" style={{ flex: WIDGET_FIELD_SHARE }}>
          <WidgetTimePicker node={{ type: "TimePicker", id, name: `${name}-time`, min: /^\d{2}:\d{2}$/.test(bound("min")) ? bound("min") : undefined, max: /^\d{2}:\d{2}$/.test(bound("max")) ? bound("max") : undefined }} bare={false} />
        </div>
      );
      const labels = both ? { [`${name}-date`]: t("uiCard.date", { label: spoken }), [`${name}-time`]: t("uiCard.time", { label: spoken }) } : { [`${name}-date`]: spoken, [`${name}-time`]: spoken };
      const fields = form(uid, locked, values, set, labels);
      return wrap(
        <WidgetFormProvider value={fields}>
          <Caption id={`${uid}-label`} htmlFor={both ? undefined : widgetFieldId(fields, component.enableDate === true ? `${name}-date` : `${name}-time`)}>{spoken}</Caption>
          <div role={both ? "group" : undefined} aria-labelledby={both ? `${uid}-label` : undefined} className="flex min-w-0 flex-wrap gap-2">{date}{time}</div>
        </WidgetFormProvider>,
      );
    }
    default:
      return null;
  }
}
