export interface Dot {
  col: number;
  row: number;
  x: number;
  y: number;
  v: number;
  t: number;
  d: number;
}

export interface DotMap {
  cols: number;
  rows: number;
  aspect: number;
  dots: Dot[];
  cells: number;
  maskMode: "alpha" | "luma";
}

export type MaskMode = "auto" | "alpha" | "luma";

export interface BakeOptions {
  grid?: number;
  threshold?: number;
  gamma?: number;
  maskMode?: MaskMode;
  invert?: boolean;
  dilate?: number;
  trim?: boolean;
  workingSize?: number;
}

export type ResolvedBakeOptions = Required<Omit<BakeOptions, "workingSize">> & {
  workingSize: number;
};

export interface DotContext {
  i: number;
  n: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
  r: number;
  angle: number;
  v: number;
  t: number;
  d: number;
  rand: number;
  cols: number;
  rows: number;
}

export interface DotFrame {
  s: number;
  a: number;
  dx: number;
  dy: number;
}

export type Preset = (c: DotContext, t: number, out: DotFrame) => void;

export type PresetName =
  | "shimmer"
  | "ripple"
  | "contour"
  | "scatter"
  | "flicker"
  | "breathe"
  | "swirl"
  | "scan"
  | "cascade"
  | "orbit"
  | "comet"
  | "radar"
  | "pinwheel"
  | "wave"
  | "equalizer"
  | "weave"
  | "beacon"
  | "glitch"
  | "rain"
  | "magnetic"
  | "resolve";

export type BendayState = "idle" | "thinking" | "done";

export type DotShape = "circle" | "square" | "diamond";

export type Fit = "square" | "natural";

export interface RendererOptions {
  dotMap?: DotMap | null;
  preset?: PresetName | Preset;
  state?: BendayState;
  size?: number;
  fit?: Fit;
  speed?: number;
  color?: string;
  dotScale?: number;
  shape?: DotShape;
  glow?: number;
  padding?: number;
  weight?: number;
  paused?: boolean;
  reducedMotion?: boolean | "auto";
}

export type ResolvedRendererOptions = Required<
  Omit<RendererOptions, "dotMap">
> & {
  dotMap: DotMap | null;
};

export interface Renderer {
  update: (next: RendererOptions) => void;
  readonly options: Readonly<ResolvedRendererOptions>;
  readonly height: number;
  destroy: () => void;
}
