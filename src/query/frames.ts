import {
  FieldColorModeId,
  FieldType,
  createTheme,
  getDisplayProcessor,
  getFieldDisplayName,
  type DataFrame,
  type DisplayProcessor,
  type DisplayValue,
  type Field,
  type GrafanaTheme2,
} from '@grafana/data';
import type { QuerySnapshot } from './snapshot';

export type HistoryModel =
  /** a row that cannot draw its series (mixed units, a binding problem): the card shows the message */
  | { state: 'unsupported'; message: string }
  | Exclude<QuerySnapshot, { state: 'ready' }>
  | {
      state: 'ready';
      field: Field<number | null>;
      timeField: Field<number>;
      /** The arrays of the result (the boundary copy of the panel frames), shared by every model: nobody writes to them. */
      timestamps: readonly number[];
      values: ReadonlyArray<number | null>;
      latestValue?: number;
      latestDisplayValue?: DisplayValue;
      sampleAt?: number;
    };

const defaultTheme = createTheme();
const processors = new WeakMap<Field, WeakMap<GrafanaTheme2, Map<string | undefined, DisplayProcessor>>>();

/**
 * The one display processor of a field: the cell text, the row text and the chart tooltip all use it. Grafana attaches
 * `field.display` (the effective config with the overrides) to panel data. A field without it (a field with a changed
 * unit or decimals, see shownField; the shared capacity field) gets a processor that is built once for each field
 * object, theme and time zone. This holds only because a field is never changed after it is made (Grafana makes new
 * field objects for each data event): a changed field would keep a stale format.
 */
export function fieldDisplay(field: Field, theme = defaultTheme, timeZone?: string): DisplayProcessor {
  if (field.display) {
    return field.display;
  }
  let byTheme = processors.get(field);
  if (!byTheme) {
    byTheme = new WeakMap();
    processors.set(field, byTheme);
  }
  let byZone = byTheme.get(theme);
  if (!byZone) {
    byZone = new Map();
    byTheme.set(theme, byZone);
  }
  let processor = byZone.get(timeZone);
  if (!processor) {
    processor = getDisplayProcessor({ field, theme, timeZone });
    byZone.set(timeZone, processor);
  }
  return processor;
}

/** One numeric field of a result, with what the matchers and the model read from it, checked once. */
interface Candidate {
  field: Field;
  fieldIndex: number;
  frame: DataFrame;
  /** the place of the frame in the result */
  frameIndex: number;
  /** the one time field of the frame; undefined when the frame has none or several */
  timeField?: Field<number>;
  /**
   * the times of the frame rise with no repeat: a series can use the arrays of the frame as they are. The checks let
   * a repeat pass, and a repeat must go through the merge of the samples
   */
  strictTimes: boolean;
  /** why the field cannot be a history, from the checks that run once per field */
  unsupported?: string;
}
/** The index of a result: each numeric field of each frame once, in frame order and then in field order. */
interface FrameIndex {
  candidates: Candidate[];
}

const indexes = new WeakMap<DataFrame[], FrameIndex>();

/** The time column of a frame: `valid` for finite times in rising order, `strict` when no time repeats. */
interface TimeCheck {
  valid: boolean;
  strict: boolean;
}

/** The check of the time column, once per frame: the numeric fields of a frame share the column. */
function checkTimes(timestamps: readonly unknown[]): TimeCheck {
  let strict = true;
  // An indexed loop with no local for the time before: such a local costs one heap number for each sample until
  // the engine has optimised the loop.
  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    if (typeof t !== 'number' || !Number.isFinite(t) || (i > 0 && t < (timestamps[i - 1] as number))) {
      return { valid: false, strict: false };
    }
    if (strict && i > 0 && t === timestamps[i - 1]) {
      strict = false;
    }
  }
  return { valid: true, strict };
}

/**
 * The checks of a field, once per result: equal lengths, finite ordered timestamps, finite or null values. A fault
 * of the values is a fault of this field only: the other numeric fields of the frame keep their own result.
 */
function check(
  frame: DataFrame,
  field: Field,
  timeField: Field<number> | undefined,
  times: TimeCheck | undefined
): string | undefined {
  if (!timeField || !times) {
    return 'The data must have one time column.';
  }
  const values = field.values;
  if (timeField.values.length !== values.length || frame.length !== values.length) {
    return 'The time column and the value column have different lengths.';
  }
  if (!times.valid) {
    return 'The time values must be valid milliseconds in rising order.';
  }
  for (const v of values) {
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) {
      return 'The values must be valid numbers or empty.';
    }
  }
  return undefined;
}

/** The index of a result, built once per frames array. */
export function indexFrames(frames: DataFrame[]): FrameIndex {
  let index = indexes.get(frames);
  if (index) {
    return index;
  }
  const candidates: Candidate[] = [];
  for (const [frameIndex, frame] of frames.entries()) {
    const timeFields = frame.fields.filter((f) => f.type === FieldType.time);
    const timeField = timeFields.length === 1 ? (timeFields[0] as Field<number>) : undefined;
    // read at the first numeric field: a frame with no numeric field has no check
    let times: TimeCheck | undefined;
    for (const [fieldIndex, field] of frame.fields.entries()) {
      if (field.type !== FieldType.number) {
        continue;
      }
      if (field.config.color?.mode === FieldColorModeId.PaletteClassicByName) {
        // The only reader of `field.state.displayName` here is the colour by series name of Grafana. The call fills it,
        // and it costs O(frames) per field when all series share one label key, so it runs for this mode only.
        getFieldDisplayName(field, frame, frames);
      }
      if (timeField && !times) {
        times = checkTimes(timeField.values);
      }
      candidates.push({
        field,
        fieldIndex,
        frame,
        frameIndex,
        timeField,
        strictTimes: !!times && times.strict,
        unsupported: check(frame, field, timeField, times),
      });
    }
  }
  index = {
    candidates,
  };
  indexes.set(frames, index);
  return index;
}

/** The largest time in ms that a Date can hold. A time field in ns or µs gives larger values. */
const MAX_DATE_MS = 8.64e15;

/**
 * The newest time of all time fields of all frames: the time of the last data of the panel. Undefined: no time.
 * A value that is not a time in ms (not finite, or out of the Date range) does not count.
 */
export function lastSampleTime(frames: DataFrame[]): number | undefined {
  let last: number | undefined;
  for (const frame of frames) {
    for (const field of frame.fields) {
      if (field.type !== FieldType.time) {
        continue;
      }
      for (const time of field.values) {
        if (typeof time === 'number' && Math.abs(time) <= MAX_DATE_MS && (last === undefined || time > last)) {
          last = time;
        }
      }
    }
  }
  return last;
}
