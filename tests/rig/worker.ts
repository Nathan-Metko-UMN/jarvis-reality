/** Entry for scripts/gestures.mjs: everything it needs, in one file. */
import { BUTTONS } from './buttons';
import { carried, directions, type Way } from './directions';
import { MUSIC } from './music';
import type { ViewName } from '../../src/core/types';
import { compare, compass, table as print, type Result } from './report';
import { openWorkspace } from './app';
import { follow, runJob, type Job, type Scenario } from './score';
import { CONDITIONS } from './sensor';
import { SWIPES } from './swipes';
import { WORKSPACE } from './workspace';

const ALL: Scenario[] = [...WORKSPACE, ...SWIPES, ...BUTTONS, ...MUSIC];
export const catalogue = () => ALL;
export const run = (job: Job) => runJob(ALL.find((s) => s.id === job.id)!, job);
export const table = (r: Result, by: boolean) => print(r, ALL, by);
export const trace = (id: string, view: ViewName, cond: number, k: number, every: number) => follow(ALL.find((s) => s.id === id)!, view, cond, k, every);
/** Every axis in both views. Quick, so it is part of every run. */
export async function ways(): Promise<Way[]> { await openWorkspace(); return [...(await directions()), ...(await carried())]; }
export { compare, compass, CONDITIONS };
export { smooth, smoothTable } from './smooth';
export { headTable } from './head';
import { HEAD_CONDITIONS, headScore } from './head';
export const heads = () => HEAD_CONDITIONS.map(([rate, delay]) => headScore(rate, delay));
