// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { Plugin, UserConfig } from 'vite';
import config from '../vite.config';
import { FILE_DRAFT_BUILD_SUFFIX } from './app/client-build';

const configOf = (command: 'build' | 'serve') => (config as unknown as (env: { command: string; mode: string }) => UserConfig)({ command, mode: 'test' });
const nameFile = ({ plugins }: UserConfig) => (plugins as Plugin[]).find((plugin) => plugin?.name === 'gusta-build-name');

it('puts one name into the bundle and into the file the server reads, and none outside a build', () => {
  const built = configOf('build');
  const name = JSON.parse(built.define!.__GUSTA_BUILD__ as string);
  expect(name.endsWith(FILE_DRAFT_BUILD_SUFFIX)).toBe(true);
  expect(name.slice(0, -FILE_DRAFT_BUILD_SUFFIX.length)).toMatch(/^gusta \d+\.\d+\.\d+\S* [\da-f]{12}$/);
  const emitFile = vi.fn();
  (nameFile(built)!.generateBundle as () => void).call({ emitFile } as never);
  expect(emitFile).toHaveBeenCalledWith({ type: 'asset', fileName: 'build.json', source: JSON.stringify({ build: name }) });

  expect(configOf('serve').define!.__GUSTA_BUILD__).toBe('null');
  expect(nameFile(configOf('serve'))).toBeUndefined();
  expect(__GUSTA_BUILD__).toBeNull();
});
