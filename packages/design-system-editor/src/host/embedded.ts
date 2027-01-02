/** The system is shown view-only inside another artifact: the frame around it has its own title and Open button. */
export function shownInArtifact(framed: boolean, search: string): boolean {
  return framed && new URLSearchParams(search).get('open_artifacts_card') === 'read';
}

export const inArtifact = (): boolean => shownInArtifact(window.parent !== window, location.search);
