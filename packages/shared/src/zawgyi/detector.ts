/* Adapted from google/myanmar-tools v1.2.0 src/zawgyi_detector.ts.
 * Copyright 2017 Google LLC. Licensed under the Apache License, Version 2.0
 * (see LICENSE-myanmar-tools.md). Changes: one build for Node and browsers,
 * model embedded from model-data.ts, convenience isZawgyi().
 * The published npm package (1.2.0) is missing its compiled files, so it is vendored here.
 */
import { MODEL_BASE64 } from './model-data';

const STD_CP0 = 0x1000, STD_CP1 = 0x103f; // Myanmar, before digits
const AFT_CP0 = 0x104a, AFT_CP1 = 0x109f; // Myanmar, after digits
const EXA_CP0 = 0xaa60, EXA_CP1 = 0xaa7f; // Myanmar Extended-A
const EXB_CP0 = 0xa9e0, EXB_CP1 = 0xa9ff; // Myanmar Extended-B
const SPC_CP0 = 0x2000, SPC_CP1 = 0x200b; // Unicode spaces

const STD_OFFSET = 1;
const AFT_OFFSET = STD_OFFSET + STD_CP1 - STD_CP0 + 1;
const EXA_OFFSET = AFT_OFFSET + AFT_CP1 - AFT_CP0 + 1;
const EXB_OFFSET = EXA_OFFSET + EXA_CP1 - EXA_CP0 + 1;
const SPC_OFFSET = EXB_OFFSET + EXB_CP1 - EXB_CP0 + 1;

function stateFor(cp: number, includeSpaces: boolean): number {
  if (cp >= STD_CP0 && cp <= STD_CP1) return cp - STD_CP0 + STD_OFFSET;
  if (cp >= AFT_CP0 && cp <= AFT_CP1) return cp - AFT_CP0 + AFT_OFFSET;
  if (cp >= EXA_CP0 && cp <= EXA_CP1) return cp - EXA_CP0 + EXA_OFFSET;
  if (cp >= EXB_CP0 && cp <= EXB_CP1) return cp - EXB_CP0 + EXB_OFFSET;
  if (includeSpaces && cp >= SPC_CP0 && cp <= SPC_CP1) return cp - SPC_CP0 + SPC_OFFSET;
  return 0;
}

function expectTag(view: DataView, offset: number, lead: number, trail: number): number {
  if (view.getUint32(offset) !== lead || view.getUint32(offset + 4) !== trail) {
    throw new Error('Zawgyi model: unexpected magic number');
  }
  return offset + 8;
}

function loadModel(): { includeSpaces: boolean; table: number[][] } {
  const bin = atob(MODEL_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);

  let offset = expectTag(view, 0, 0x555a4d4f, 0x44454c20); // "UZMODEL "
  const version = view.getUint32(offset);
  offset += 4;
  let ssv = 0;
  if (version === 2) {
    ssv = view.getUint32(offset);
    offset += 4;
  } else if (version !== 1) {
    throw new Error(`Zawgyi model: unsupported version ${version}`);
  }

  offset = expectTag(view, offset, 0x424d4152, 0x4b4f5620); // "BMARKOV "
  if (view.getUint32(offset) !== 0) throw new Error('Zawgyi model: unsupported Markov version');
  offset += 4;

  const size = view.getInt16(offset);
  offset += 2;
  const table: number[][] = [];
  for (let i1 = 0; i1 < size; i1++) {
    const row: number[] = [];
    let entries = view.getInt16(offset);
    offset += 2;
    let fallback = 0;
    if (entries !== 0) {
      fallback = view.getFloat32(offset);
      offset += 4;
    }
    let next = -1;
    for (let i2 = 0; i2 < size; i2++) {
      if (entries > 0 && next < i2) {
        next = view.getInt16(offset);
        offset += 2;
        entries--;
      }
      if (next === i2) {
        row[i2] = view.getFloat32(offset);
        offset += 4;
      } else {
        row[i2] = fallback;
      }
    }
    table.push(row);
  }
  return { includeSpaces: ssv === 0, table };
}

let model: ReturnType<typeof loadModel> | undefined;

/**
 * Probability (0–1) that the text is Zawgyi rather than Unicode.
 * Returns -Infinity when the text has no Myanmar characters.
 */
export function zawgyiProbability(input: string): number {
  model ??= loadModel();
  let prev = 0;
  let total = 0;
  let seen = false;
  for (let i = 0; i <= input.length; i++) {
    const curr = i === input.length ? 0 : stateFor(input.charCodeAt(i), model.includeSpaces);
    if (prev !== 0 || curr !== 0) {
      total += model.table[prev][curr];
      seen = true;
    }
    prev = curr;
  }
  return seen ? 1 / (1 + Math.exp(total)) : Number.NEGATIVE_INFINITY;
}

/** Threshold recommended by myanmar-tools for confident Zawgyi detection. */
export function isZawgyi(input: string): boolean {
  return zawgyiProbability(input) > 0.95;
}
