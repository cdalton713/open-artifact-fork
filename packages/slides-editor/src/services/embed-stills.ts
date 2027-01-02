/** When no still of an embed is begun that nothing waits for. */
import { useView } from '../state/view.ts';
import { exportBusy } from './exports.ts';

/** The page is out of sight, or a show or an export runs. */
export const stillsHeld = (): boolean => document.visibilityState === 'hidden' || useView.getState().presenting !== null || exportBusy();
