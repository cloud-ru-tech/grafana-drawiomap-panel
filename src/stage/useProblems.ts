import { useEffect, useMemo, useState } from 'react';
import type { ScopedVars } from '@grafana/data';
import type { DataSourceRef } from '@grafana/schema';
import { buildDataProblems } from '../problems/dataProblems';
import { describeQueries } from '../problems/queryFailures';
import type * as SetupProblems from '../problems/setupProblems';
import type { BuildProblemsInput, ProblemItem } from '../problems/types';

export interface UseProblemsInput extends Omit<BuildProblemsInput, 'queryInfo'> {
  /** Applies the dashboard variables to a query expression. */
  replaceVariables: (text: string, scopedVars?: ScopedVars) => string;
  /** The display name of a datasource reference; undefined when Grafana does not know it. */
  datasourceName: (ref: DataSourceRef | string) => string | undefined;
}

type SetupModule = typeof SetupProblems;

// The setup chunk loads once, at the first panel edit, and stays for the page: a later edit render is synchronous.
let setupModule: SetupModule | undefined;
let setupLoad: Promise<SetupModule> | undefined;

/** Loads the setup chunk (one time for the page). A test awaits it to render panel edit with no wait. */
export function loadSetupProblems(): Promise<SetupModule> {
  setupLoad ??= import(/* webpackChunkName: "setup-problems" */ '../problems/setupProblems').then(
    (loaded) => (setupModule = loaded),
    (error: unknown) => {
      // the next panel edit tries again
      setupLoad = undefined;
      // the list keeps the data problems: the console tells the author why the setup problems are missing
      console.warn('Failed to load setup problems chunk', error);
      throw error;
    }
  );
  return setupLoad;
}

/**
 * The problems of the problem icon. View mode builds only the data problems and loads no setup code. Panel edit loads
 * the setup chunk one time (`setup-problems`) and adds the setup problems; until the chunk is there, or when it does not
 * load (a warning in the console), the list has the data problems.
 */
export function useProblems(input: UseProblemsInput): ProblemItem[] {
  const { bound, config, index, data, replaceVariables, editing, showData, datasourceName } = input;
  const [setup, setSetup] = useState(() => setupModule);
  useEffect(() => {
    if (!editing || setup) {
      return;
    }
    let cancelled = false;
    loadSetupProblems().then(
      (loaded) => {
        if (!cancelled) {
          setSetup(loaded);
        }
      },
      // a chunk that does not load keeps the data problems; the panel stays up
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [editing, setup]);
  return useMemo(() => {
    const built: BuildProblemsInput = {
      bound,
      config,
      index,
      data,
      queryInfo: describeQueries(data.request, datasourceName, replaceVariables),
      editing,
      showData,
    };
    return editing && setup ? setup.buildProblems(built) : buildDataProblems(built);
  }, [bound, config, index, data, replaceVariables, datasourceName, editing, showData, setup]);
}
