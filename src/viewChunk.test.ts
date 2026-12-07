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

/** The import chain of each edit-only file that the main chunk holds. */
function editOnlyChains(chunk: Map<string, string[]>, editOnly: readonly string[] = EDIT_ONLY): string[] {
  return editOnly.flatMap((file) => chunk.get(file)?.join(' > ') ?? []);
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
    expect(editOnlyChains(chunk)).toEqual([]);
  });
  it('rejects new editor and option modules and edit-only files reached by static value imports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'view-chunk-'));
    try {
      mkdirSync(join(dir, 'editor'));
      mkdirSync(join(dir, 'options'));
      mkdirSync(join(dir, 'problems'));
      writeFileSync(
        join(dir, 'module.ts'),
        [
          "import './editor/foo';",
          "import './view';",
          "import type { Foo } from './editor/types';",
          "import type { Kind } from './problems/kinds';",
          "export const load = () => import('./options/lazy');",
          "export const setup = () => import('./problems/setup');",
          '',
        ].join('\n')
      );
      writeFileSync(join(dir, 'editor', 'foo.ts'), 'export const foo = 1;\n');
      writeFileSync(join(dir, 'editor', 'types.ts'), 'export type Foo = number;\n');
      writeFileSync(
        join(dir, 'view.ts'),
        "export { bar } from './options/bar';\nimport { text } from './problems/text';\nexport const shown = text;\n"
      );
      writeFileSync(join(dir, 'options', 'bar.ts'), 'export const bar = 1;\n');
      writeFileSync(join(dir, 'options', 'lazy.ts'), 'export const lazy = 1;\n');
      // edit-only files: one behind a static value import, one behind `import type`, two behind an import()
      writeFileSync(join(dir, 'problems', 'text.ts'), "export const text = 'setup';\n");
      writeFileSync(join(dir, 'problems', 'kinds.ts'), 'export type Kind = string;\n');
      writeFileSync(join(dir, 'problems', 'setup.ts'), "export { lazyText } from './lazyText';\n");
      writeFileSync(join(dir, 'problems', 'lazyText.ts'), "export const lazyText = 'lazy';\n");
      const synthetic = mainChunk(dir);
      expect(editorImportChains(synthetic)).toEqual([
        'module.ts > editor/foo.ts',
        'module.ts > view.ts > options/bar.ts',
      ]);
      const editOnly = ['problems/kinds.ts', 'problems/lazyText.ts', 'problems/setup.ts', 'problems/text.ts'];
      expect(editOnlyChains(synthetic, editOnly)).toEqual(['module.ts > view.ts > problems/text.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
