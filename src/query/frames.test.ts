import {
  FieldColorModeId,
  FieldType,
  createTheme,
  getFieldColorModeForField,
  getFieldDisplayName,
  type DataFrame,
  type Field,
} from '@grafana/data';
import { describe, expect, it } from 'vitest';
import { indexFrames, lastSampleTime } from './frames';

const frame = (): DataFrame => ({
  length: 3,
  fields: [
    { name: 'Time', type: FieldType.time, config: {}, values: [1000, 2000, 3000] },
    {
      name: 'CPU',
      type: FieldType.number,
      config: { unit: 'percent' },
      labels: { instance: 'node-rtr-a' },
      values: [1, null, 3],
    },
  ],
});

it('treats a fieldless empty backend frame as an empty result rather than an unsupported one', () => {
  expect(indexFrames([{ length: 0, fields: [] }])).toMatchObject({ candidates: [] });
  expect(indexFrames([])).toMatchObject({ candidates: [] });
});

it('gives one checked candidate for a numeric field, with its time field and its field index', () => {
  const f = frame();
  const index = indexFrames([f]);
  expect(index.candidates).toHaveLength(1);
  const [candidate] = index.candidates;
  expect(candidate.field).toBe(f.fields[1]);
  expect(candidate.fieldIndex).toBe(1);
  expect(candidate.frame).toBe(f);
  expect(candidate.timeField).toBe(f.fields[0]);
  expect(candidate.unsupported).toBeUndefined();
});

it('accepts a frame with a single sample', () => {
  const f = frame();
  f.length = 1;
  f.fields[0].values = [1000];
  f.fields[1].values = [7];
  expect(indexFrames([f]).candidates[0]).toMatchObject({ unsupported: undefined });
});

it('gives no candidate for a result with no numeric field', () => {
  const f = frame();
  f.fields.splice(1, 1);
  expect(indexFrames([f])).toMatchObject({ candidates: [] });
});

it('gives one candidate for each numeric field of each frame, in frame order and then in field order', () => {
  const f = frame();
  f.fields.push({ ...f.fields[1], name: 'Other' });
  expect(indexFrames([f, frame()]).candidates.map((c) => [c.field.name, c.frameIndex, c.fieldIndex])).toEqual([
    ['CPU', 0, 1],
    ['Other', 0, 2],
    ['CPU', 1, 1],
  ]);
});

it('ignores a column that is not a number: a text column gives no candidate and no fault', () => {
  const f = frame();
  f.fields.push({ name: 'Note', type: FieldType.string, config: {}, values: ['a', 'b', 'c'] });
  f.fields.push({ name: 'Flag', type: FieldType.boolean, config: {}, values: [true, false, true] });
  expect(indexFrames([f]).candidates).toMatchObject([{ fieldIndex: 1, unsupported: undefined }]);
});

it('keeps a fault of the values in its field: the other numeric fields of the frame stay valid', () => {
  const f = frame();
  f.fields.push({ ...f.fields[1], name: 'Bad', values: [1, NaN, 3] });
  f.fields.push({ ...f.fields[1], name: 'Short', values: [1, 2] });
  f.fields.push({ ...f.fields[1], name: 'Good', values: [null, 5, 6] });
  expect(indexFrames([f]).candidates.map((c) => [c.field.name, c.unsupported])).toEqual([
    ['CPU', undefined],
    ['Bad', expect.stringContaining('valid numbers or empty')],
    ['Short', expect.stringContaining('different lengths')],
    ['Good', undefined],
  ]);
});

it('gives a fault of the time column to each numeric field of the frame', () => {
  const f = frame();
  f.fields.push({ ...f.fields[1], name: 'Other' });
  f.fields[0].values = [3000, 1000, 2000];
  expect(indexFrames([f, frame()]).candidates.map((c) => c.unsupported)).toEqual([
    expect.stringContaining('rising order'),
    expect.stringContaining('rising order'),
    undefined,
  ]);
});

it('reads the time column of a frame one time for all its numeric fields', () => {
  const f = frame();
  for (let i = 0; i < 20; i++) {
    f.fields.push({ ...f.fields[1], name: `Field ${i}` });
  }
  let reads = 0;
  f.fields[0].values = new Proxy(f.fields[0].values, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        reads++;
      }
      return Reflect.get(target, key, receiver);
    },
  });
  expect(indexFrames([f]).candidates).toHaveLength(21);
  // one pass over the times, which reads a time and the time before it: no more reads with more fields
  expect(reads).toBeLessThanOrEqual(3 * f.length);
});

it.each([
  ['rising times', [1000, 2000, 3000], true],
  ['a repeated time', [1000, 2000, 2000], false],
  ['an unordered time', [2000, 1000, 3000], false],
  ['no sample', [], true],
])('says when the times rise with no repeat: %s', (_, times, strict) => {
  const f = frame();
  f.length = times.length;
  f.fields[0].values = times;
  f.fields[1].values = times.map(() => 1);
  expect(indexFrames([f]).candidates[0].strictTimes).toBe(strict);
});

it('has no strict times for a frame with no time column', () => {
  const f = frame();
  f.fields.splice(0, 1);
  expect(indexFrames([f]).candidates[0]).toMatchObject({ strictTimes: false, timeField: undefined });
});

it.each([
  [
    'missing time field',
    (f: DataFrame) => {
      f.fields.splice(0, 1);
    },
    'one time column',
  ],
  [
    'multiple time fields',
    (f: DataFrame) => {
      f.fields.push({ ...f.fields[0] });
    },
    'one time column',
  ],
  [
    'invalid timestamp',
    (f: DataFrame) => {
      f.fields[0].values[1] = NaN;
    },
    'valid milliseconds',
  ],
  [
    'string timestamp',
    (f: DataFrame) => {
      f.fields[0].values[1] = '2000';
    },
    'valid milliseconds',
  ],
  [
    'unordered time',
    (f: DataFrame) => {
      f.fields[0].values = [3000, 1000, 2000];
    },
    'rising order',
  ],
  [
    'mismatched lengths',
    (f: DataFrame) => {
      f.fields[1].values.pop();
    },
    'different lengths',
  ],
  [
    'mismatched frame length',
    (f: DataFrame) => {
      f.length = 4;
    },
    'different lengths',
  ],
  [
    'non-finite number',
    (f: DataFrame) => {
      f.fields[1].values[0] = Infinity;
    },
    'valid numbers or empty',
  ],
])('explains unsupported %s', (_, change, message) => {
  const f = frame();
  change(f);
  const [candidate] = indexFrames([f]).candidates;
  expect(candidate.unsupported).toEqual(expect.stringContaining(message));
});

describe('the index cache', () => {
  it('gives the same index object for the same frames array', () => {
    const frames = [frame()];
    expect(indexFrames(frames)).toBe(indexFrames(frames));
  });
  it('a new frames array gives a new index', () => {
    const frames = [frame()];
    expect(indexFrames([...frames])).not.toBe(indexFrames(frames));
  });
  it('keeps the check of a field once per index: a bad field stays bad on every read', () => {
    const f = frame();
    f.fields[1].values[0] = Infinity;
    const frames = [f];
    expect(indexFrames(frames).candidates[0].unsupported).toEqual(expect.stringContaining('valid numbers'));
    expect(indexFrames(frames).candidates[0].unsupported).toEqual(expect.stringContaining('valid numbers'));
  });
});

describe('lastSampleTime', () => {
  const timed = (times: unknown[]): DataFrame => ({
    length: times.length,
    fields: [{ name: 'Time', type: FieldType.time, config: {}, values: times }],
  });

  it('gives the newest time of all time fields of all frames', () => {
    expect(lastSampleTime([frame(), timed([500, 4500, 2500]), timed([])])).toBe(4500);
  });

  it('skips values that are not finite times', () => {
    expect(lastSampleTime([timed([1000, null, NaN, Infinity, '9000'])])).toBe(1000);
  });

  it('skips values outside the range of a Date: a time field in ns or µs', () => {
    expect(lastSampleTime([timed([1000, 1.7e18, -1.7e18, 8.64e15])])).toBe(8.64e15);
  });

  it('gives undefined when no frame has a time', () => {
    expect(lastSampleTime([])).toBeUndefined();
    expect(lastSampleTime([timed([])])).toBeUndefined();
    expect(
      lastSampleTime([{ length: 1, fields: [{ name: 'v', type: FieldType.number, config: {}, values: [1] }] }])
    ).toBeUndefined();
  });
});

describe('the series name for the colour by name', () => {
  const named = (mode: string, job = 'ap-1'): DataFrame => {
    const f = frame();
    f.fields[1].config = { ...f.fields[1].config, color: { mode } };
    f.fields[1].labels = { job };
    return f;
  };
  const colourOf = (field: Field) =>
    getFieldColorModeForField(field).getCalculator(field, createTheme())(1, 0, { value: 0, color: 'red' });

  it('is set for palette-classic-by-name, as getFieldDisplayName sets it', () => {
    const mode = FieldColorModeId.PaletteClassicByName;
    const frames = [named(mode), named(mode, 'ap-2')];
    const oracle = [named(mode), named(mode, 'ap-2')];
    indexFrames(frames);
    expect(frames[0].fields[1].state?.displayName).toBe(getFieldDisplayName(oracle[0].fields[1], oracle[0], oracle));
    expect(frames[1].fields[1].state?.displayName).toBe(getFieldDisplayName(oracle[1].fields[1], oracle[1], oracle));
    expect(frames[0].fields[1].state?.displayName).not.toBe(frames[1].fields[1].state?.displayName);
  });

  it('gives the colour of the series name, not of the field name', () => {
    const mode = FieldColorModeId.PaletteClassicByName;
    const f = named(mode);
    const oracle = named(mode);
    getFieldDisplayName(oracle.fields[1], oracle, [oracle]);
    const unprimed = named(mode);
    const field = indexFrames([f]).candidates[0].field;
    expect(colourOf({ ...field })).toBe(colourOf({ ...oracle.fields[1] }));
    expect(colourOf({ ...field })).not.toBe(colourOf({ ...unprimed.fields[1] }));
  });

  it('is not computed for other colour modes: the call is O(frames) per field', () => {
    const f = named(FieldColorModeId.Thresholds);
    indexFrames([f]);
    expect(f.fields[1].state?.displayName).toBeUndefined();
  });
});
