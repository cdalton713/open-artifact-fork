/** The part of Mermaid the code blocks draw with; its own declarations bring all of d3's in. */
declare module 'mermaid/dist/mermaid.core.mjs' {
  interface MermaidConfig {
    startOnLoad: boolean;
    securityLevel: 'strict';
    theme: 'base';
    themeVariables: Record<string, unknown>;
    themeCSS: string;
    fontFamily: string;
    deterministicIds: boolean;
    dompurifyConfig: { FORBID_TAGS: string[] };
  }
  interface MermaidApi {
    initialize(config: MermaidConfig): void;
    /** Rejects with the place of the mistake, for the kinds of diagram whose grammar tells it. */
    parse(source: string): Promise<unknown>;
    render(id: string, source: string): Promise<{ svg: string }>;
  }
  const mermaid: MermaidApi;
  export default mermaid;
}
