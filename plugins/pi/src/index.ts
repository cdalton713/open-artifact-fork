/**
 * The Pi extension `pi-open-artifacts` loads (`package.json` → `pi.extensions`). See `extension.ts`.
 */
import { openArtifacts } from './extension.ts';

export { openArtifacts, type OpenArtifactsPiOptions } from './extension.ts';

export default openArtifacts();
