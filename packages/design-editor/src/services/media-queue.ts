/** The one queue image sizes and video probes wait in, however many drops and pastes are under way. */

import { createTaskQueue } from '../lib/task-queue.ts';

export const inMediaQueue = createTaskQueue(6, 20_000);
