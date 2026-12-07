import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localImports, SRC } from './importGraph';

// View mode must not load editor code. Webpack puts every static import of module.ts in the main chunk;
// an import() starts a lazy chunk. This walk follows the static value imports the same way.
// Panel edit only (ADR 0006): the setup problems and the text of the report kinds, which `useProblems` loads lazily,
// and the YAML text of the config with its read (`configText.ts`), which only the editors use: they pull in the `yaml`
// parser.
const EDIT_ONLY = [
  'config/yamlConfig.ts',
  'problems/catalogue.ts',
  'problems/configText.ts',
  'problems/reportView.ts',
  'problems/setupProblems.ts',
];

const VIEW_SAFE_SHIMS = new Set([
  'editor/dialogSize.ts',
  'editor/lazyChunk.tsx',
  'editor/popup/popupBus.ts',
  'options/lazyEditors.tsx',
]);

/** Each file of the main chunk, with the import chain from module.ts that reaches it. */
function mainChunk(dir = SRC): Map<string, string[]> {
  const entry = join(dir, 'module.ts');
  const chains = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    for (const next of localImports(file, { types: false, dynamic: false })) {
      if (!chains.has(next)) {
        chains.set(next, [...chains.get(file)!, next]);
        queue.push(next);
      }
    }
  }
  const path = (file: string) => relative(dir, file).split(sep).join('/');
  return new Map([...chains].map(([file, chain]) => [path(file), chain.map(path)]));
}

function editorImportChains(chunk: Map<string, string[]>): string[] {
  return [...chunk]
    .filter(([file]) => /^(editor|options)\//.test(file) && !VIEW_SAFE_SHIMS.has(file))
    .map(([, chain]) => chain.join(' > '));
}

describe('view chunk', () => {
  const chunk = mainChunk();
  it('reaches the components from module.ts', () => {
    expect(chunk.has('components/DrawioMapPanel.tsx')).toBe(true);
  });
  it('keeps only shims that exist and are reached', () => {
    // The import walker only adds existing files, so a deleted or unreachable shim is absent.
    expect([...VIEW_SAFE_SHIMS].filter((file) => !chunk.has(file))).toEqual([]);
  });
  it('holds no editor or option module outside the shims', () => {
    expect(editorImportChains(chunk)).toEqual([]);
  });
  it('holds no setup problem formatting and no YAML text code', () => {
    expect(EDIT_ONLY.filter((file) => !existsSync(join(SRC, file)))).toEqual([]);
    expect(EDIT_ONLY.flatMap((file) => chunk.get(file)?.join(' > ') ?? [])).toEqual([]);
  });
  it('rejects new editor and option modules reached by static value imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-chunk-'));
    try {
      mkdirSync(join(dir, 'editor'));
      mkdirSync(join(dir, 'options'));
      writeFileSync(
        join(dir, 'module.ts'),
        "import './editor/foo';\nimport './view';\nimport type { Foo } from './editor/types';\nexport const load = () => import('./options/lazy');\n"
      );
      writeFileSync(join(dir, 'editor', 'foo.ts'), 'export const foo = 1;\n');
      writeFileSync(join(dir, 'editor', 'types.ts'), 'export type Foo = number;\n');
      writeFileSync(join(dir, 'view.ts'), "export { bar } from './options/bar';\n");
      writeFileSync(join(dir, 'options', 'bar.ts'), 'export const bar = 1;\n');
      writeFileSync(join(dir, 'options', 'lazy.ts'), 'export const lazy = 1;\n');
      expect(editorImportChains(mainChunk(dir))).toEqual([
        'module.ts > editor/foo.ts',
        'module.ts > view.ts > options/bar.ts',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
