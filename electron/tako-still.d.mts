export declare const TAKO_VIEWBOX: string;
export declare const TAKO_BODY: string;
export declare function takoStillSvg(options: { ink: string; eyes?: string; size: number; className?: string; eyesClass?: string }): string;
export declare function paintTako(g: CanvasRenderingContext2D, body: string, ink: string, eyes: string, pose: "idle" | "working" | "happy" | "thinking" | null): void;
