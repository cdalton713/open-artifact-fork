/**
 * The OMP extension `omp-open-artifacts` loads (`package.json` → `omp.extensions`). See `extension.ts`.
 */
import { openArtifacts } from './extension.ts';

export { openArtifacts, type OpenArtifactsOmpOptions } from './extension.ts';

export default openArtifacts();
