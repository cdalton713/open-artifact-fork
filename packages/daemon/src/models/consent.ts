/**
 * The person's consent to a page's `sample` calls on this computer: the model gateway's {@link ConsentHost} (shared with
 * a site's Shell, which runs the same one in the browser), over `grants.json` ({@link GrantStore}). What it does is
 * said there: recorded permissions in three tiers, one question at a time per artifact, "Don't allow" held per view,
 * a closed dialog's cooldown, and the `grant/ask` / `grant/answered` events on the Library event stream.
 */

import { ConsentHost as SharedConsentHost, type ConsentCallContext, type ConsentHostOptions as SharedOptions } from '@openartifactsai/model-gateway';
import type { GrantStore } from './grants.ts';

/** Who calls, as the daemon hands it to the gateway: the gateway passes the same object back to its host. */
export interface DaemonCallContext extends ConsentCallContext {
  /** The wider tiers do not cover this artifact, and the dialog does not offer them (`SampleArtifact.ownOnly`). */
  ownOnly?: boolean;
}

/** What {@link ConsentHost} needs from the daemon. */
export interface ConsentHostOptions extends Omit<SharedOptions, 'grants'> {
  grants: GrantStore;
}

export { harnessChoices } from '@openartifactsai/model-gateway';

/** The consent host of this computer's daemon. */
export class ConsentHost extends SharedConsentHost {
  constructor(options: ConsentHostOptions) {
    super(options);
  }
}
