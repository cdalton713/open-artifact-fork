/**
 * plan-limits: live sharing for the accounts in `paid`, and what everyone else's Share panel says about it.
 *
 * `paid` lists the e-mail addresses and `@domains` of the accounts that have live sharing (comma-separated):
 *   "ann@example.com, @example.org"
 * `upgradePath` is the page, on this site, where someone asks for it (default `/upgrade`; this plugin does not serve it:
 * your site's proxy or another plugin route does).
 *
 * Two hooks work together, and only the second one enforces anything:
 * - `capabilities` is what a linked computer's Share panel shows. For an account not in `paid` it says "no live
 *   sharing here; an upgrade would give commenters, editors and named people, at <the page>". The panel then offers an
 *   upgrade instead of a Share button. An account in `paid` gets nothing from it: the site's own offer stands.
 * - `guard` refuses the publish itself (`link.publish`), so a computer that ignores the panel (an older client, a
 *   script) is stopped too, with the same sentence.
 *
 * `freeArtifacts` (default 0: no limit) caps how many artifacts an account not in `paid` keeps outside the trash:
 * `guard` refuses a new one on the site (`artifact.create`, `artifact.import`) once the account has that many, counted
 * by the site (`ctx.host.usage`). A site too old to count is not limited.
 *
 * Only verified addresses count. Imports nothing.
 */

/** The signed-in person's verified address (an agent's person's), or null. */
function emailOf(principal) {
  const user = principal.kind === 'user' ? principal : principal.kind === 'agent' ? principal.user : null;
  return user?.email && user.emailVerified ? user.email.toLowerCase() : null;
}

/** Whether an address is in the list of addresses and `@domains`. */
function listed(email, paid) {
  if (!email) return false;
  const domain = email.slice(email.lastIndexOf('@'));
  return paid.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean).some((item) => item === email || item === domain);
}

const upgradeUrl = (ctx) => new URL(ctx.config.upgradePath, ctx.host.appOrigin).href;

export default {
  id: 'plan-limits',
  apiVersion: 1,
  name: 'Plan limits',
  version: '1.0.0',
  config: {
    paid: { type: 'string', default: '', description: 'E-mail addresses and @domains with live sharing, comma-separated.' },
    upgradePath: { type: 'string', default: '/upgrade', description: 'The path on this site where an account asks for live sharing.' },
    freeArtifacts: { type: 'number', default: 0, description: 'How many artifacts an account not in paid may keep (0: no limit).' },
  },
  validate(c) {
    if (!c.upgradePath.startsWith('/') || c.upgradePath.startsWith('//')) return 'upgradePath is a path on this site, starting with a single "/".';
    if (!Number.isInteger(c.freeArtifacts) || c.freeArtifacts < 0) return 'freeArtifacts is a whole number, 0 or more.';
    return undefined;
  },
  capabilities({ principal }, ctx) {
    if (listed(emailOf(principal), ctx.config.paid)) return undefined;
    return { live: null, upgrade: { live: true, roles: ['commenter', 'editor'], people: true, url: upgradeUrl(ctx) } };
  },
  async guard({ action, principal }, ctx) {
    if (listed(emailOf(principal), ctx.config.paid)) return undefined;
    if (action === 'link.publish') return { deny: `Live sharing is not part of your plan. Ask for it at ${upgradeUrl(ctx)}.` };
    const limit = ctx.config.freeArtifacts;
    if ((action === 'artifact.create' || action === 'artifact.import') && limit > 0 && ctx.host.supports('ctx.host.usage')) {
      const userId = principal.kind === 'user' ? principal.id : principal.kind === 'agent' ? principal.user.id : null;
      if (userId && (await ctx.host.usage(userId)).artifacts >= limit) {
        return { deny: `Your plan keeps ${limit} artifact${limit === 1 ? '' : 's'}: move one to the trash, or ask for more at ${upgradeUrl(ctx)}.` };
      }
    }
    return undefined;
  },
};
