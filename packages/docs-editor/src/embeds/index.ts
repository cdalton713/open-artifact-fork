/** Artifacts shown in the page: a paragraph with one link to an artifact, whose address asks for it. */
import { guardFrameFocus } from '@openartifactsai/editor-kit';
import { addEditorExtension } from '../editor/DocEditor.tsx';
import { liveArtifactsPlugins } from './plugin.ts';
import './embeds.css';

addEditorExtension({ plugins: liveArtifactsPlugins });
// An artifact starting up may take the keyboard; it stays with the text until the person goes there.
guardFrameFocus({ mayFocus: frame => (frame.matches('[data-open-artifacts-card]') ? 'visited' : 'always') });
