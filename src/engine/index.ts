// The one place the registry picks its AWML engine.
import { wasmEngine } from "./wasm";
import type { Engine } from "./types";

export type { Converted, Diff, DiffField, DiffItem, DiffLine, Engine, Files, FitReport, FitResult, ListedCheck, Named, PartsReport, Summary } from "./types";

export const engine: Engine = wasmEngine;
