import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Result } from "vega-embed";
import { Inbox } from "../../icons";
import { useColorScheme } from "@/lib/color-scheme";
import { friendlyError } from "@/lib/plain-error";
import { t } from "@/lib/i18n";
import type { JsonValue } from "../../../shared/json";
import { vegaConfig } from "../../../shared/vega-config";
import { uiString, uiValue, type UiComponent, type UiScope } from "../../../shared/ui-card";
import { RichTable, type TableAlign } from "../RichTable";
import { WidgetChart } from "../widget/WidgetChart";

const PIE_HEIGHT = 184;

type Row = Record<string, JsonValue>;
type Field = { field: string; label?: string };

function rowsAt(value: JsonValue | undefined, scope: UiScope, data: JsonValue | undefined): Row[] {
  const rows = uiValue(value, scope, data);
  return Array.isArray(rows) ? rows.filter((row): row is Row => Boolean(row) && typeof row === "object" && !Array.isArray(row)) : [];
}

const fields = (value: JsonValue | undefined) => (Array.isArray(value) ? value : []) as Field[];

export function UiTable({ component, scope, data, name, style }: { component: UiComponent; scope: UiScope; data: JsonValue | undefined; name?: string; style?: CSSProperties }) {
  const columns = fields(component.columns) as Array<Field & { header: string; align?: TableAlign }>;
  const rows = rowsAt(component.rows, scope, data);
  const title = name || t("table.title");
  if (!rows.length) {
    const emptyTitle = uiString(component.emptyTitle, scope, data);
    const emptyText = uiString(component.emptyText, scope, data);
    return (
      <div data-ui-component={component.id} style={style} role="region" aria-label={title} className="overflow-hidden rounded-2xl bg-(--chat-card) text-ink">
        <table aria-label={title} className="w-full border-separate border-spacing-0 text-[14px] leading-5">
          <thead><tr>{columns.map((column, index) => (
            <th key={index} scope="col" className="bg-(--table-head) px-3.5 py-2 text-start text-[13px] font-medium text-ink-secondary">{column.header}</th>
          ))}</tr></thead>
          <tbody><tr><td colSpan={columns.length} className="border-t border-(--table-line) px-4 py-7 text-center">
            <span className="mx-auto flex size-10 items-center justify-center rounded-[10px] bg-inset text-ink-secondary"><Inbox aria-hidden="true" size={20} /></span>
            <span dir="auto" className="mt-2 block font-medium">{emptyTitle || t("table.empty")}</span>
            {emptyText && <span dir="auto" className="block text-[13px] leading-[18px] text-ink-secondary">{emptyText}</span>}
          </td></tr></tbody>
        </table>
      </div>
    );
  }
  return (
    <div data-ui-component={component.id} style={style} className="min-w-0">
      <RichTable
        name={title}
        columns={columns.map((column) => ({ text: column.header, align: column.align }))}
        rows={rows.map((row) => columns.map((column) => ({ text: uiString(row[column.field], scope, data) })))}
      />
    </div>
  );
}

export function UiChart({ component, scope, data, style }: { component: UiComponent; scope: UiScope; data: JsonValue | undefined; style?: CSSProperties }) {
  const rows = rowsAt(component.data, scope, data);
  const series = fields(component.series);
  const xField = String(component.xField);
  const title = uiString(component.title, scope, data);
  return (
    <figure data-ui-component={component.id} style={style} className="m-0 flex min-w-0 flex-col gap-2 not-first:mt-1 not-last:mb-1">
      {title && <figcaption dir="auto" className="text-[13px] leading-[18px] text-ink-secondary">{title}</figcaption>}
      {component.type === "pie"
        ? <PieChart rows={rows} xField={xField} series={series[0]!} />
        : <WidgetChart node={{
            type: "Chart",
            id: component.id,
            data: rows,
            xAxis: { dataKey: xField },
            series: series.map((item) => ({ type: component.type, dataKey: item.field, ...(item.label ? { label: item.label } : {}) })),
            showYAxis: true,
          }} />}
    </figure>
  );
}

function pieSpec(rows: Row[], xField: string, series: Field): Record<string, unknown> {
  const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 2 });
  const label = series.label ?? series.field;
  const names = rows.map((row) => (typeof row[xField] === "string" || typeof row[xField] === "number" ? String(row[xField]) : ""));
  const values = rows.flatMap((row, at) => {
    const value = row[series.field];
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? [{ slice: at, value, tip: `${names[at]} · ${label}: ${compact.format(value)}` }] : [];
  });
  return {
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: "container",
    height: PIE_HEIGHT,
    autosize: { type: "fit", contains: "padding" },
    padding: { top: 4, right: 0, bottom: 0, left: 0 },
    params: [{ name: "sliceNames", value: names }],
    data: { values },
    mark: { type: "arc", stroke: null },
    encoding: {
      theta: { field: "value", type: "quantitative", stack: true },
      color: {
        field: "slice",
        type: "nominal",
        sort: null,
        legend: { title: null, orient: "bottom", direction: "horizontal", symbolOpacity: 1, labelExpr: "sliceNames[datum.value]" },
      },
      tooltip: { field: "tip", type: "nominal" },
      description: { field: "tip", type: "nominal" },
    },
  };
}

function PieChart({ rows, xField, series }: { rows: Row[]; xField: string; series: Field }) {
  const theme = useColorScheme();
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const specText = useMemo(() => JSON.stringify(pieSpec(rows, xField, series)), [rows, xField, series]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let alive = true;
    let drawn: Result | undefined;
    setFailed(null);
    void (async () => {
      const { default: embed } = await import("vega-embed");
      if (!alive) return;
      const target = document.createElement("div");
      element.replaceChildren(target);
      drawn = await embed(target, JSON.parse(specText) as Parameters<typeof embed>[1], { actions: false, ast: true, config: vegaConfig(theme) });
      if (!alive) drawn.finalize();
    })().catch((cause) => {
      if (alive) setFailed(friendlyError(cause));
    });
    return () => {
      alive = false;
      drawn?.finalize();
      element.replaceChildren();
    };
  }, [specText, theme]);

  return (
    <div className="min-w-0">
      <div ref={host} role="img" aria-label={t("widget.chart.label", { series: series.label ?? series.field, count: rows.length })} style={{ height: PIE_HEIGHT }} />
      {failed && <p role="alert" className="mt-1 text-[12px] text-danger">{t("data.chart.failed", { reason: failed })}</p>}
    </div>
  );
}
