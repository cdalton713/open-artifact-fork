/** Whether the server went out of reach a moment ago: what a request asks that just failed. */
import { isCutOff, useConnection } from '../offline/connection.ts';

/** `isCutOff()` follows a few seconds later, so a short break says nothing. */
export const serverGone = (): boolean => isCutOff() || useConnection.getState().link.downSince !== null;
