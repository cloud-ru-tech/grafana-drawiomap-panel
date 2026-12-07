import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localImports, sourceFiles, SRC } from './importGraph';

// ADR 0006, low to high. Imports within a directory are allowed, but all cross-directory imports
// must go strictly down, even between directories on the same rank. Shared root types sit below
// the directories, and the plugin entry point sits above them.
const LAYERS = [
  ['types.ts'],
  ['util'],
  ['adapter', 'config'],
  ['query'],
  ['binding'],
  ['rows', 'problems', 'legend', 'render'],
  ['visuals', 'interact', 'stage'],
  ['components'],
  ['options', 'editor'],
  ['module.ts'],
];

// Existing violations only. Delete each exception when its import is removed or moved down.
const KNOWN_UPWARD_EDGES = [
  'components/LazyBindingsPopup.tsx -> editor/lazyChunk.tsx',
  'components/LazyBindingsPopup.tsx -> editor/popup/index.ts',
  'editor/popup/SplitEditor.tsx -> options/StarterNotice.tsx',
  'editor/popup/SplitEditor.tsx -> options/useYamlMarkers.ts',
  'interact/Card.tsx -> visuals/ChartHover.tsx',
  'interact/Card.tsx -> visuals/MirrorSparkline.tsx',
  'interact/Card.tsx -> visuals/SparklineView.tsx',
  'interact/Card.tsx -> visuals/tooltipPlace.ts',
  'interact/cardModel.ts -> visuals/SparklineView.tsx',
  'interact/cardModel.ts -> visuals/domain.ts',
  'interact/useCardState.ts -> visuals/ChartHover.tsx',
  'options/DiagramEditor.tsx -> editor/DrawioModal.tsx',
  'options/LazyConfigYamlEditor.tsx -> editor/lazyChunk.tsx',
  'options/lazyEditors.tsx -> editor/lazyChunk.tsx',
  'visuals/ChartLayer.tsx -> interact/cardModel.ts',
];

function layer(file: string) {
  const directory = file.split('/')[0];
  const rank = LAYERS.findIndex((directories) => directories.includes(directory));
  if (rank < 0) {
    throw new Error(`No layer rank for ${file}`);
  }
  return { directory, rank };
}

function isProductionPath(file: string): boolean {
  return (
    !/(^|\/)fixtures\//.test(file) &&
    !/\.(test|spec)\./.test(file) &&
    !/(^|\/)(harness|importGraph|[^/]*testKit)\.tsx?$/i.test(file)
  );
}

function layerViolations(dir: string, known: readonly string[]) {
  const layers = new Map(
    sourceFiles(dir)
      .map((absolute) => ({ absolute, file: relative(dir, absolute).split(sep).join('/') }))
      .filter(({ file }) => isProductionPath(file))
      .map(({ absolute, file }) => [absolute, { file, ...layer(file) }])
  );
  const upward = new Set<string>();
  for (const [file, from] of layers) {
    for (const imported of localImports(file, { types: true, dynamic: true })) {
      const to = layers.get(imported);
      if (to && from.directory !== to.directory && to.rank >= from.rank) {
        upward.add(`${from.file} -> ${to.file}`);
      }
    }
  }
  const allowed = new Set(known);
  return {
    newEdges: [...upward].filter((edge) => !allowed.has(edge)).sort(),
    staleEdges: known.filter((edge) => !upward.has(edge)),
  };
}

describe('directory layer order', () => {
  it('finds no new upward edge or stale exception in src', () => {
    expect(layerViolations(SRC, KNOWN_UPWARD_EDGES)).toEqual({ newEdges: [], staleEdges: [] });
  });
  it('rejects unlisted upward edges and reports stale exceptions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'layer-order-'));
    try {
      mkdirSync(join(dir, 'config'));
      mkdirSync(join(dir, 'binding'));
      mkdirSync(join(dir, 'stage'));
      mkdirSync(join(dir, 'interact'));
      writeFileSync(join(dir, 'types.ts'), "import type { Model } from './config/schema';\n");
      writeFileSync(join(dir, 'config', 'schema.ts'), 'export type Model = number;\n');
      writeFileSync(join(dir, 'binding', 'bind.ts'), "import type { Model } from '../config/schema';\n");
      writeFileSync(join(dir, 'stage', 'stage.ts'), "export const load = () => import('../interact/card');\n");
      writeFileSync(join(dir, 'interact', 'card.ts'), 'export const card = 1;\n');
      expect(layerViolations(dir, ['config/schema.ts -> binding/bind.ts'])).toEqual({
        newEdges: ['stage/stage.ts -> interact/card.ts', 'types.ts -> config/schema.ts'],
        staleEdges: ['config/schema.ts -> binding/bind.ts'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
