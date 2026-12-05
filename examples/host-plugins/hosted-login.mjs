/**
 * hosted-login: a "Sign in with your company account" button that sends people to your own login page and back, with
 * the site binding the round trip to the browser and your page able to refuse someone in its own words.
 *
 * The round trip:
 * 1. The button opens `loginUrl?return=<the site's callback>&state=<state>`. `state` is the site's: a random value
 *    tied to this browser (`auth.signIn.state: true`), so this plugin keeps no cookie of its own.
 * 2. Once the person signed in, your login page sends the browser to `<the callback>?state=<the same state>&token=<JWT>`,
 *    an HS256 JWT signed with `key`, with `iss` = `issuer`, `sub`, `email`, `name`, a short `exp`, the same `state`
 *    (so a token made for another sign-in is refused), and `status` (`active` or `closed`).
 * 3. The site calls `finish` only when the callback's `state` is the one this browser started with. A closed account is
 *    refused with a sentence the person sees; any other problem shows the site's general sign-in error (and is logged).
 *
 * With `OA_AUTH=[]` this button is the only way in, and the site's sign-in page goes straight to it.
 */
import { verifyJwt } from '@openartifactsai/host-plugin';

export default {
  id: 'hosted-login',
  apiVersion: 1,
  name: 'Hosted login',
  version: '1.0.0',
  config: {
    loginUrl: { type: 'string', required: true, description: 'Your login page (https).' },
    key: { type: 'secret', required: true, description: 'The HS256 key your login page signs its tokens with.' },
    issuer: { type: 'string', required: true, description: 'The `iss` every token must carry.' },
  },
  validate(c) {
    if (!/^https:\/\//.test(c.loginUrl)) return 'loginUrl must be an https: address.';
    return undefined;
  },
  auth: {
    signIn: {
      label: 'Sign in with your company account',
      state: true,
      start({ callbackUrl, state }, ctx) {
        const url = new URL(ctx.config.loginUrl);
        url.searchParams.set('return', callbackUrl);
        url.searchParams.set('state', state);
        return Response.redirect(url.href, 303);
      },
      async finish({ request, state }, ctx) {
        const token = new URL(request.url).searchParams.get('token');
        if (!token) throw new Error('the callback carried no token');
        const result = await verifyJwt({ token, key: ctx.config.key, issuer: ctx.config.issuer, algorithms: ['HS256'], now: ctx.now() }, ctx.fetch);
        if (!result.valid) throw new Error(`token refused: ${result.reason}`);
        const { sub, email, name, status } = result.claims;
        // The site already checked `state` against the browser; the token must have been made for this very sign-in.
        if (result.claims.state !== state) throw new Error('the token was made for another sign-in');
        if (typeof sub !== 'string' || !sub) throw new Error('the token has no sub');
        if (status === 'closed') return { reject: 'Your company account is closed. Ask your administrator if you need it back.' };
        return {
          identity: {
            subject: sub,
            ...(typeof email === 'string' ? { email, emailVerified: true } : {}),
            ...(typeof name === 'string' ? { name } : {}),
          },
        };
      },
    },
  },
};
